#!/usr/bin/env node
/**
 * Unit & component contract tests for separated Yamanaka 2D Studio and 3D Studio:
 *  - Sidebar navigation ("Yamanaka Studio" Beta -> "2D Studio" /yamanaka & "3D Studio" /3d/maker)
 *  - Dedicated 2D-only /yamanaka route (Storyboard + 2D Anime tabs, zero 3D generator/setup mixing)
 *  - Dedicated 3D-only /3d/maker & /3d/setup routes with mutual navigation and zero 2D storyboard/anime mixing
 *  - Client CPU / iGPU / Discrete GPU capability classification & graceful fallback logic
 *  - AnimeStorySpec storyboard panel derivation & anti-slop UI hygiene (<=700 lines, Svelte 5 runes, zero em dashes)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getNavSections } from '../src/lib/shared/ui/navConfig.ts';
import {
  classifyRendererString,
  normalizeClientRenderMode,
  resolveEffectiveClientProfile,
  type ClientRenderCapabilities
} from '../src/lib/features/studio3d/renderCapabilities.ts';
import {
  AUDIO_ENGINE_OPTIONS,
  AUDIO_LANGUAGE_OPTIONS,
  BIOME_OPTIONS,
  DUB_LANGUAGE_OPTIONS,
  LIGHTING_OPTIONS,
  SCENE_TYPE_OPTIONS,
  VFX_THEME_OPTIONS,
  VOICE_PRESET_OPTIONS,
  YAMANAKA_MAX_SHOT_COUNT,
  YAMANAKA_MAX_SOURCE_IMAGES,
  YAMANAKA_MAX_SOURCE_IMAGE_BYTES,
  YAMANAKA_MAX_STUDIO_DURATION_SECONDS,
  YAMANAKA_PRESET_FALLBACKS,
  buildPresetQuickPayload,
  derivePanelsFromSpec,
  isAutoStyleValue,
  normalizeCompiledPanels,
  normalizeSimpleQuality,
  normalizeSourceImageDataUrl,
  parseAudioSseProgress,
  resolveAudioPayloadFields,
  resolveOptionalStyleOverrides,
  resolveSourceImageMimeType,
  validateSourceImageFile
} from '../src/lib/features/yamanaka/yamanakaTypes.ts';
import {
  CUSTOM_MODEL_SENTINEL,
  resolveCustomInputTransition,
  resolveSubmittedModel,
  syncCatalogSelection
} from '../src/lib/features/studio3d/modelSelectionGuard.ts';
import {
  analyzePromptVisuals,
  resolveShotFraming,
  shouldUseNinjaSpriteStage
} from '../src/lib/features/studio3d/promptArtAnalyzer.ts';
import {
  renderAnimeCharacterScene,
  resolvePromptAnimeCast
} from '../src/lib/features/studio3d/animeCharacterArtRenderer.ts';
import { drawCelShadedAnimalActor, isAnimalSpeciesOrActor } from '../src/lib/features/studio3d/animeAnimalArtRenderer.ts';
import { buildStandaloneFrameState, isLowDetailPrimitiveSvg } from '../src/lib/features/studio3d/animeLayeredMotion.ts';
import { resolveBackdropKind } from '../src/lib/features/studio3d/animeSceneBackdrops.ts';
import { evaluateEpisodeFrame, normalizeEpisodeSpec } from '../src/lib/features/studio3d/threlteEpisodeDirector.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');
const SRC_ROOT = path.join(WEB_ROOT, 'src');

// Unified Yamanaka Studio main menu section with Beta badge and 2D Studio + 3D Studio submenus
const defaultSections = getNavSections();
const yamanakaSection = defaultSections.find((section) => section.title === 'Yamanaka Studio');
assert.ok(yamanakaSection, 'Unified Yamanaka Studio main menu section must exist in sidebar navigation');
assert.equal(yamanakaSection.badge, 'Beta', 'Yamanaka Studio section must include Beta badge');
assert.equal(yamanakaSection.badgeTone, 'beta', 'Yamanaka Studio section must mark Beta badge tone');
assert.equal(yamanakaSection.items.length, 2, 'Yamanaka Studio must contain exactly 2 submenus (2D Studio and 3D Studio)');

const studio2dNav = yamanakaSection.items.find((item) => item.id === 'yamanaka');
assert.ok(studio2dNav, '2D Studio submenu item must preserve id "yamanaka"');
assert.equal(studio2dNav.label, '2D Studio', '2D Studio submenu label must be 2D Studio');
assert.equal(studio2dNav.path, '/yamanaka', '2D Studio submenu path must be /yamanaka');
assert.equal(studio2dNav.badge, 'Beta', '2D Studio submenu must include Beta badge');
assert.equal(studio2dNav.badgeTone, 'beta', '2D Studio submenu must mark Beta badge tone');

const studio3dNav = yamanakaSection.items.find((item) => item.id === 'yamanaka-3d');
assert.ok(studio3dNav, '3D Studio submenu item must exist under Yamanaka Studio');
assert.equal(studio3dNav.label, '3D Studio', '3D Studio submenu label must be 3D Studio');
assert.equal(studio3dNav.path, '/3d/maker', '3D Studio submenu path must be /3d/maker');
assert.equal(studio3dNav.badge, 'Beta', '3D Studio submenu must include Beta badge');
assert.equal(studio3dNav.badgeTone, 'beta', '3D Studio submenu must mark Beta badge tone');

// Legacy separate Creative Studio / Yamanaka 3D Studio / 3D Model Maker entries are superseded
const allItems = defaultSections.flatMap((section) => section.items);
assert.equal(
  defaultSections.some((section) => section.title === 'Creative Studio' || section.title.includes('Yamanaka 3D Studio')),
  false,
  'Legacy Creative Studio / Yamanaka 3D Studio section titles must be replaced by Yamanaka Studio'
);
assert.equal(
  allItems.some((item) => item.label === '3D Model Maker'),
  false,
  'Legacy 3D Model Maker entry must be replaced by 3D Studio'
);

// Thin route and modular components exist and obey <= 700 line ceiling + Svelte 5 runes + zero raw WebGLRenderer
const yamanakaFiles = [
  'routes/yamanaka/+page.svelte',
  'routes/3d/maker/+page.svelte',
  'routes/3d/setup/+page.svelte',
  'lib/features/yamanaka/YamanakaStudio.svelte',
  'lib/features/yamanaka/YamanakaPresetDeck.svelte',
  'lib/features/yamanaka/StoryboardGenerator.svelte',
  'lib/features/yamanaka/AnimeGenerator.svelte',
  'lib/features/yamanaka/SourceImageDropzone.svelte',
  'lib/features/yamanaka/yamanakaClient.ts',
  'lib/features/yamanaka/yamanakaTypes.ts',
  'lib/features/studio3d/Studio3DNav.svelte',
  'lib/features/studio3d/Model3DDesign.svelte',
  'lib/features/studio3d/Tools3DSetup.svelte',
  'lib/features/studio3d/ThreeViewport.svelte',
  'lib/features/studio3d/SynthesisModal.svelte',
  'lib/features/studio3d/renderCapabilities.ts',
  'lib/features/studio3d/animeSceneBackdrops.ts',
  'lib/features/studio3d/animeCharacterArtRenderer.ts',
  'lib/features/studio3d/animeAnimalArtRenderer.ts',
  'lib/features/studio3d/animeLayeredMotion.ts',
  'lib/features/studio3d/AnimeCanvasFallbackStage.svelte'
];

for (const rel of yamanakaFiles) {
  const abs = path.join(SRC_ROOT, rel);
  assert.ok(fs.existsSync(abs), `Missing required Yamanaka file: ${rel}`);
  const src = fs.readFileSync(abs, 'utf8');
  const lines = src.split('\n').length;
  assert.ok(lines <= 700, `${rel} exceeds 700-line ceiling (${lines} lines)`);
  assert.equal(
    /new\s+THREE\.WebGLRenderer\s*\(/.test(src),
    false,
    `${rel} must not instantiate raw THREE.WebGLRenderer`
  );
  if (rel.endsWith('.svelte')) {
    assert.equal(/^\s*\$:/m.test(src), false, `${rel} must use Svelte 5 runes only (no legacy $:)`);
    assert.equal(src.includes('—'), false, `${rel} must not contain em dash characters in UI copy`);
  }
}

// Routes stay thin (<= 20 lines)
for (const routeRel of ['routes/yamanaka/+page.svelte', 'routes/3d/maker/+page.svelte', 'routes/3d/setup/+page.svelte']) {
  const routeLines = fs.readFileSync(path.join(SRC_ROOT, routeRel), 'utf8').split('\n').length;
  assert.ok(routeLines <= 20, `${routeRel} must stay thin (<=20 lines, got ${routeLines})`);
}

// /yamanaka Studio view is strictly 2D-only: Beta badge, accessible 2D tablist, compute selector, and zero 3D studio components
const studioSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/yamanaka/YamanakaStudio.svelte'), 'utf8');
assert.ok(studioSrc.includes('data-testid="yamanaka-beta-badge"'), 'Studio header must expose Beta badge');
assert.ok(studioSrc.includes('role="tablist"') && studioSrc.includes('role="tab"') && studioSrc.includes('role="tabpanel"'), 'Studio tabs must implement ARIA tablist semantics');
assert.ok(studioSrc.includes('Yamanaka 2D Studio'), 'Studio hero title must identify 2D Studio');
assert.ok(studioSrc.includes('Storyboard Generator'), 'Studio must include Storyboard Generator tab');
assert.ok(studioSrc.includes('2D Anime Generator'), 'Studio must include 2D Anime Generator tab');
assert.ok(studioSrc.includes('Integrated GPU (iGPU)') && studioSrc.includes('CPU Software'), 'Studio must expose iGPU and CPU rendering modes');
assert.ok(studioSrc.includes("goto('/3d/maker'") && studioSrc.includes("goto('/3d/setup'"), 'Legacy ?tab=model|setup links on /yamanaka must redirect to 3D Studio routes');

for (const forbidden3dToken of ['Model3DDesign', 'Tools3DSetup', 'ThreeViewport', '2D / 3D', 'Toolchain & Hardware', "id: 'model'", "id: 'setup'"]) {
  assert.equal(studioSrc.includes(forbidden3dToken), false, `YamanakaStudio.svelte (/yamanaka) must not embed 3D studio token: ${forbidden3dToken}`);
}
for (const rel2d of ['lib/features/yamanaka/StoryboardGenerator.svelte', 'lib/features/yamanaka/AnimeGenerator.svelte']) {
  const src2d = fs.readFileSync(path.join(SRC_ROOT, rel2d), 'utf8');
  assert.equal(src2d.includes('Model3DDesign') || src2d.includes('Tools3DSetup') || src2d.includes('ThreeViewport'), false, `${rel2d} must not import or mount 3D studio generator/setup components`);
}

// /3d/maker and /3d/setup are strictly 3D-only with bidirectional navigation and zero 2D storyboard/anime mixing
const nav3dSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/studio3d/Studio3DNav.svelte'), 'utf8');
assert.ok(nav3dSrc.includes('href={item.href}') && nav3dSrc.includes('/3d/maker') && nav3dSrc.includes('/3d/setup'), 'Studio3DNav must link cleanly between /3d/maker and /3d/setup');
const makerSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/studio3d/Model3DDesign.svelte'), 'utf8');
const setupSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/studio3d/Tools3DSetup.svelte'), 'utf8');
const viewportSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/studio3d/ThreeViewport.svelte'), 'utf8');
const modalSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/studio3d/SynthesisModal.svelte'), 'utf8');
assert.ok(makerSrc.includes('<Studio3DNav active="maker"'), '/3d/maker (Model3DDesign) must render 3D navigation to /3d/setup');
assert.ok(setupSrc.includes('<Studio3DNav active="setup"'), '/3d/setup (Tools3DSetup) must render 3D navigation back to /3d/maker');

for (const [label, src3d] of [
  ['Model3DDesign.svelte', makerSrc],
  ['Tools3DSetup.svelte', setupSrc],
  ['ThreeViewport.svelte', viewportSrc],
  ['SynthesisModal.svelte', modalSrc],
  ['Studio3DNav.svelte', nav3dSrc]
] as const) {
  for (const forbidden2dToken of ['StoryboardGenerator', 'AnimeGenerator', 'AnimeEpisodeStage', 'AnimeCanvasFallbackStage', 'ThrelteNinja2DStage', '2D / 3D', 'Split 2D + 3D', '2D Anime']) {
    assert.equal(src3d.includes(forbidden2dToken), false, `${label} (/3d/*) must not import or mount 2D storyboard/anime token: ${forbidden2dToken}`);
  }
}

// Renderer classification across discrete GPU, integrated GPU (iGPU), software WebGL, and CPU
assert.equal(classifyRendererString('ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11)'), 'discrete-gpu');
assert.equal(classifyRendererString('Mesa Intel(R) Iris(R) Xe Graphics (ADL GT2)'), 'igpu');
assert.equal(classifyRendererString('AMD Radeon(TM) Graphics (Renoir, LLVM 15)'), 'igpu');
assert.equal(classifyRendererString('Apple M2'), 'igpu');
assert.equal(classifyRendererString('Google SwiftShader'), 'software-webgl');
assert.equal(classifyRendererString('llvmpipe (LLVM 15.0.7, 256 bits)'), 'software-webgl');
assert.equal(classifyRendererString(''), 'cpu-2d');

// Negative / invalid compute mode normalization
assert.equal(normalizeClientRenderMode('invalid-mode'), 'auto');
assert.equal(normalizeClientRenderMode(null), 'auto');
assert.equal(normalizeClientRenderMode('IGPU'), 'igpu');
assert.equal(normalizeClientRenderMode('cpu'), 'cpu');

// Effective client profile resolution (happy paths + fallback/error paths)
const noWebglCaps: ClientRenderCapabilities = {
  webgl2: false,
  webgl1: false,
  tier: 'cpu-2d',
  rendererName: 'Software 2D Canvas (CPU)',
  vendorName: 'CPU',
  recommendedMode: 'cpu',
  dprCap: 1
};
const forcedGpuWithoutWebgl = resolveEffectiveClientProfile('gpu', noWebglCaps);
assert.equal(forcedGpuWithoutWebgl.effectiveEngine, 'canvas-2d-cpu', 'Missing WebGL must fall back to CPU 2D Canvas');
assert.equal(forcedGpuWithoutWebgl.effectiveComputeMode, 'cpu');
assert.equal(forcedGpuWithoutWebgl.fallbackApplied, true);
assert.ok(forcedGpuWithoutWebgl.reason.length > 10);

const igpuCaps: ClientRenderCapabilities = {
  webgl2: true,
  webgl1: true,
  tier: 'igpu',
  rendererName: 'Mesa Intel(R) UHD Graphics 630',
  vendorName: 'Intel',
  recommendedMode: 'igpu',
  dprCap: 1
};
const autoOnIgpu = resolveEffectiveClientProfile('auto', igpuCaps);
assert.equal(autoOnIgpu.effectiveEngine, 'threlte-igpu', 'Auto on iGPU must select lightweight iGPU profile');
assert.equal(autoOnIgpu.dpr, 1, 'iGPU profile must cap DPR to 1');
assert.equal(autoOnIgpu.enablePostProcessing, false, 'iGPU profile must disable heavy post-processing passes');

const discreteCaps: ClientRenderCapabilities = {
  webgl2: true,
  webgl1: true,
  tier: 'discrete-gpu',
  rendererName: 'NVIDIA GeForce RTX 4090',
  vendorName: 'NVIDIA',
  recommendedMode: 'gpu',
  dprCap: 2
};
const autoOnDiscrete = resolveEffectiveClientProfile('auto', discreteCaps);
assert.equal(autoOnDiscrete.effectiveEngine, 'threlte-full');
assert.equal(autoOnDiscrete.enablePostProcessing, true);

const explicitCpuOnDiscrete = resolveEffectiveClientProfile('cpu', discreteCaps);
assert.equal(explicitCpuOnDiscrete.effectiveEngine, 'canvas-2d-cpu', 'Explicit CPU mode must bypass WebGL even on discrete GPUs');
assert.equal(explicitCpuOnDiscrete.fallbackApplied, false);

// Storyboard panel derivation (happy path + negative empty spec path)
const samplePanels = derivePanelsFromSpec({
  title: 'Bridge Test',
  fps: 24,
  sceneType: 'dialogue',
  vfxTheme: 'petals',
  characters: [{ id: 'c1', name: 'Aoi' }],
  shots: [
    { id: '1', name: 'Opening Wide', a: 0, b: 48, light: 'sunset' },
    { id: '2', name: 'Close Reaction', a: 48, b: 96, light: 'anime-cel' }
  ],
  cues: [
    { id: 'cue_1', speaker: 'Aoi', start: 0.5, end: 1.8, text: 'The lanterns are already lit.' }
  ]
});
assert.equal(samplePanels.length, 2);
assert.equal(samplePanels[0].startSec, 0);
assert.equal(samplePanels[0].endSec, 2);
assert.equal(samplePanels[0].subtitleText, 'The lanterns are already lit.');
assert.equal(samplePanels[0].speaker, 'Aoi');
assert.equal(samplePanels[1].light, 'anime-cel');

const emptyPanels = derivePanelsFromSpec({});
assert.deepEqual(emptyPanels, [], 'Empty spec must safely return an empty storyboard panel array');

// Preset-first Yamanaka Studio redesign & collapsed Advanced Settings contracts
assert.equal(YAMANAKA_PRESET_FALLBACKS.length, 5, 'Must define all 5 visual presets');
assert.deepEqual(
  YAMANAKA_PRESET_FALLBACKS.map((p) => p.id),
  ['product_shot', 'character', 'room', 'logo_3d', 'cinematic'],
  'Fallback presets must match canonical Yamanaka preset IDs'
);
assert.equal(normalizeSimpleQuality('high'), 'high');
assert.equal(normalizeSimpleQuality('unexpected'), 'auto');

const autoPayload = buildPresetQuickPayload(YAMANAKA_PRESET_FALLBACKS[0], 'White mug', 'auto', 'auto');
assert.equal(autoPayload.preset, 'product_shot');
assert.equal(autoPayload.shotCount, 4, 'Quick preset payload must request 4 shots by default instead of 2');
assert.equal(autoPayload.width, 640);
assert.equal(autoPayload.height, 360);

const highPayload = buildPresetQuickPayload(YAMANAKA_PRESET_FALLBACKS[4], 'Night train', 'high', 'igpu', {
  shotCount: 6,
  stage: 'art'
});
assert.equal(highPayload.preset, 'cinematic');
assert.equal(highPayload.computeMode, 'igpu');
assert.equal(highPayload.shotCount, 6);
assert.equal(highPayload.stage, 'art');
assert.equal(highPayload.width, 1920);
assert.equal(highPayload.height, 1080);
assert.equal(highPayload.fps, 30);

assert.ok(studioSrc.includes('<YamanakaPresetDeck'), 'YamanakaStudio must render top-level preset deck');
assert.ok(studioSrc.includes('let advancedOpen = $state(false)'), 'Advanced Settings drawer must be collapsed by default');
assert.ok(studioSrc.includes('data-testid="yamanaka-advanced-toggle"'), 'Must expose accessible Advanced Settings toggle');
assert.ok(studioSrc.includes('function isValidPresetEntry(') && studioSrc.includes('res.presets.filter(isValidPresetEntry)'), 'YamanakaStudio must validate live preset items and retain fallbacks otherwise');
assert.ok(studioSrc.includes('function setAdvancedOpen(next: boolean)') && !studioSrc.includes('void loadCapabilities();\n  });'), 'YamanakaStudio must defer capability probe until Advanced Settings opens');
const deckSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/yamanaka/YamanakaPresetDeck.svelte'), 'utf8');
assert.ok(deckSrc.includes('data-testid="yamanaka-preset-grid"'), 'Preset deck must expose 5-preset grid');
assert.ok(deckSrc.includes('data-testid="yamanaka-scenes-toggle"'), 'Preset deck must expose multi-scene count selector');
assert.ok(deckSrc.includes('data-testid="yamanaka-quality-toggle"'), 'Preset deck must expose Auto / High Quality toggle');
assert.ok(deckSrc.includes('data-testid="yamanaka-quick-generate-btn"'), 'Preset deck must expose one-click Generate action');
assert.equal(deckSrc.includes('AnimeStorySpec') || deckSrc.includes('target_polycount'), false, 'Preset deck cards must avoid technical jargon');
assert.ok(deckSrc.includes('syncCatalogSelection') && deckSrc.includes('resolveSubmittedModel'), 'YamanakaPresetDeck must filter catalog models and guard submitted model IDs');
assert.equal(deckSrc.includes('llmScenes[0]?.svg'), false, 'YamanakaPresetDeck must not duplicate scene 0 SVG across missing shots');

const storyboardSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/yamanaka/StoryboardGenerator.svelte'), 'utf8');
assert.ok(storyboardSrc.includes('svgMarkup=') && storyboardSrc.includes('svgLayers='), 'StoryboardGenerator must pass synthesized SVG artwork and layers to Canvas2DArtStage');

const animeGenSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/yamanaka/AnimeGenerator.svelte'), 'utf8');
assert.ok(animeGenSrc.includes('shotCount:') && animeGenSrc.includes('anime-shots'), 'AnimeGenerator must pass shotCount in both live preview and MP4 render dispatch');

const fallbackStageSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/studio3d/AnimeCanvasFallbackStage.svelte'), 'utf8');
assert.ok(fallbackStageSrc.includes('drawAnimeFilmOverlays') && fallbackStageSrc.includes('extractSvgDepthLayers'), 'AnimeCanvasFallbackStage must apply multi-layer SVG parallax and anime film overlays');

// 2D Studio model selector filtering when nine_router status is absent (empty groups.nine_router) or offline
const synced2dOffline = syncCatalogSelection(
  {
    models: [
      { id: '9router/ag/gemini-3.8-flash-high', group: 'client_agent', source: 'client:omp', bridge: '9router', owned_by: '9router' },
      { id: 'flux-dev', group: 'bridge', source: 'bridge:sqlite' },
      { id: 'claude-sonnet-4-6', group: 'client_agent', source: 'client:claudecode', bridge: 'claude', owned_by: 'anthropic' }
    ],
    groups: { nine_router: [] }
  },
  { currentSelected: '9router/ag/gemini-3.8-flash-high' }
);
assert.deepEqual(synced2dOffline.models.map((m) => m.id), ['claude-sonnet-4-6']);
assert.equal(synced2dOffline.selectedModel, '', 'Unconfigured 9router selection must clear to Inherited Priority');
assert.equal(resolveSubmittedModel(CUSTOM_MODEL_SENTINEL, synced2dOffline.nineRouterStatus, synced2dOffline.models, synced2dOffline.nineRouterGroup), null);
const custom2dRejectImg = resolveCustomInputTransition('imagen-4', null, synced2dOffline.models, synced2dOffline.nineRouterGroup, { closeOnValid: true });
assert.equal(custom2dRejectImg.selectedModel, '');
assert.equal(custom2dRejectImg.isCustom, true);

// Generic 02_companion IDs & stock filler suppression for multilingual prompts
const kakakPanels = derivePanelsFromSpec({
  title: 'Kakak Beradik',
  prompt: 'Kakak Beradik',
  fps: 24,
  characters: [{ id: '01_lead' }, { id: '02_companion' }],
  shots: [
    { id: '1', name: 'Opening Sunlit Meadow', a: 0, b: 24, description: 'Two siblings stand beside the village field.' },
    { id: '2', name: 'Sibling Exchange', a: 24, b: 48, description: 'Adik looks up while Kakak smiles.' }
  ],
  cues: [
    { id: 'c1', speaker: '02_companion', startSec: 1.0, endSec: 2.0, text: 'Take a moment before we begin.' }
  ],
  llmArtwork: {
    scenes: [
      { shotId: '1', caption: 'Warm morning sunlight across the meadow.' },
      { shotId: '2', speaker: '02_companion', dialogue: 'Kita berangkat bersama pagi ini!', caption: 'Siblings share a hopeful glance.' }
    ]
  }
});
assert.deepEqual(kakakPanels[0].actors, ['Kakak', 'Adik']);
assert.equal(kakakPanels[1].speaker, 'Adik', 'Raw 02_companion ID must resolve to expressive prompt cast name');
assert.equal(kakakPanels[1].subtitleText, 'Kita berangkat bersama pagi ini!', 'Stock filler text must be replaced by real scene dialogue');
assert.equal(kakakPanels[1].caption, 'Adik looks up while Kakak smiles.');
const cleanedPanels = normalizeCompiledPanels(
  [{ shotId: '1', name: 'Shot 1', startFrame: 0, endFrame: 24, startSec: 0, endSec: 1, light: 'anime-cel', sceneType: 'dialogue', vfxTheme: 'petals', subtitleText: 'Take a moment before we begin.', speaker: '02_companion', cameraHint: 'f0-24', actors: ['02_companion'] }],
  { prompt: 'Kakak Beradik', fps: 24, shots: [{ id: '1', name: 'Shot 1', a: 0, b: 24 }], llmArtwork: { scenes: [{ dialogue: 'Ayo pulang sebelum senja.' }] } }
);
assert.equal(cleanedPanels[0].speaker, 'Adik');
assert.equal(cleanedPanels[0].subtitleText, 'Ayo pulang sebelum senja.');

// Selectable Audio Language, Translate Audio / Dub, Speaker Voice Map & SSE audio status
assert.deepEqual(AUDIO_LANGUAGE_OPTIONS.map((o) => o.id), ['en', 'id', 'ja']);
assert.deepEqual(DUB_LANGUAGE_OPTIONS.map((o) => o.id), ['none', 'id', 'en', 'ja']);
assert.deepEqual(AUDIO_ENGINE_OPTIONS.map((o) => o.id), ['edge-tts', 'piper']);
assert.ok(VOICE_PRESET_OPTIONS.some((v) => v.engine === 'piper' && v.language === 'id'));

const audioNonePayload = resolveAudioPayloadFields({ audioLanguage: 'ja', dubLanguage: 'none', audioEngine: 'piper' });
assert.equal(audioNonePayload.audioLanguage, 'ja');
assert.equal(audioNonePayload.dubLanguage, 'none');
assert.equal(audioNonePayload.translateTo, undefined, 'dubLanguage none must not set translateTo');
assert.equal(audioNonePayload.audioEngine, 'piper');

const dubPayload = buildPresetQuickPayload(YAMANAKA_PRESET_FALLBACKS[1], 'Kakak Beradik', 'auto', 'cpu', {
  audioLanguage: 'id',
  dubLanguage: 'en',
  audioEngine: 'edge-tts',
  voiceMap: { Kakak: 'id-ID-ArdiNeural', Adik: 'id-ID-GadisNeural', Empty: '   ' }
});
assert.equal(dubPayload.audioLanguage, 'id');
assert.equal(dubPayload.dubLanguage, 'en');
assert.equal(dubPayload.translateTo, 'en');
assert.equal(dubPayload.audioEngine, 'edge-tts');
assert.deepEqual(dubPayload.voiceMap, { Kakak: 'id-ID-ArdiNeural', Adik: 'id-ID-GadisNeural' });

let sseAudio = parseAudioSseProgress({ event: 'audio_cue_synthesized', speaker: 'Kakak' }, null);
assert.equal(sseAudio?.cuesSynthesized, 1);
sseAudio = parseAudioSseProgress({ event: 'audio_mix_ready', mix_url: '/api/v1/yamanaka/anime/j1/mix.wav' }, sseAudio);
assert.equal(sseAudio?.mixReady, true);
assert.equal(sseAudio?.mixUrl, '/api/v1/yamanaka/anime/j1/mix.wav');
sseAudio = parseAudioSseProgress({ event: 'audio_dub_ready', dub_audio_url: '/api/v1/yamanaka/anime/j1/dub_en.wav', dubLanguage: 'en' }, sseAudio);
assert.equal(sseAudio?.dubReady, true);
assert.equal(sseAudio?.dubUrl, '/api/v1/yamanaka/anime/j1/dub_en.wav');

const audioControlsSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/yamanaka/YamanakaAudioControls.svelte'), 'utf8');
const audioPlayerSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/yamanaka/YamanakaAudioStatusPlayer.svelte'), 'utf8');
assert.ok(audioControlsSrc.includes('AUDIO_LANGUAGE_OPTIONS') && audioControlsSrc.includes('DUB_LANGUAGE_OPTIONS') && audioControlsSrc.includes('characters.length > 1'));
assert.ok(audioPlayerSrc.includes('<audio') && audioPlayerSrc.includes('controls') && audioPlayerSrc.includes('mixUrl'));
assert.ok(deckSrc.includes('<YamanakaAudioControls') && deckSrc.includes('<YamanakaAudioStatusPlayer') && deckSrc.includes('parseAudioSseProgress'));
assert.ok(animeGenSrc.includes('<YamanakaAudioControls') && animeGenSrc.includes('<YamanakaAudioStatusPlayer') && animeGenSrc.includes('parseAudioSseProgress'));
assert.ok(storyboardSrc.includes('<YamanakaAudioControls'));

// Strict 5 MB source-image upload validation + empty MIME fallback + unified 40-scene / 180s caps
assert.equal(YAMANAKA_MAX_SOURCE_IMAGES, 40);
assert.equal(YAMANAKA_MAX_SOURCE_IMAGE_BYTES, 5 * 1024 * 1024);
assert.equal(YAMANAKA_MAX_SHOT_COUNT, 40);
assert.equal(YAMANAKA_MAX_STUDIO_DURATION_SECONDS, 180);

const FOUR_NINE_MB = Math.floor(4.9 * 1024 * 1024);
const FIVE_MB = 5 * 1024 * 1024;
assert.deepEqual(validateSourceImageFile({ name: 'product_5mb.png', type: 'image/png', size: FIVE_MB }), { ok: true, mimeType: 'image/png' });
assert.deepEqual(validateSourceImageFile({ name: 'hero.webp', type: '', size: FOUR_NINE_MB }), { ok: true, mimeType: 'image/webp' });
assert.deepEqual(validateSourceImageFile({ name: 'shot.JPG', type: 'application/octet-stream', size: FIVE_MB }), { ok: true, mimeType: 'image/jpeg' });
assert.equal(resolveSourceImageMimeType({ name: 'clip.jpg', type: 'image/jpg' }), 'image/jpeg');
assert.equal(
  normalizeSourceImageDataUrl('data:application/octet-stream;base64,UklGRg==', 'image/webp'),
  'data:image/webp;base64,UklGRg=='
);
assert.equal(validateSourceImageFile({ name: 'anim.gif', type: 'image/gif', size: 2048 }).ok, false);
assert.equal(validateSourceImageFile({ name: 'empty.png', type: 'image/png', size: 0 }).ok, false);
const overFiveCheck = validateSourceImageFile({ name: 'huge.webp', type: 'image/webp', size: FIVE_MB + 1 });
assert.equal(overFiveCheck.ok, false);
assert.match(overFiveCheck.error, /5 MB per-image limit/);

const fortyShotPayload = buildPresetQuickPayload(YAMANAKA_PRESET_FALLBACKS[4], 'Long sequence', 'auto', 'cpu', { shotCount: 40 });
assert.equal(fortyShotPayload.shotCount, 40);
assert.equal(fortyShotPayload.durationSeconds, 80);

const fakeFortyImages = Array.from({ length: 40 }, (_, i) => ({
  id: `img_${i}.png`,
  filename: `img_${i}.png`,
  label: `Image ${i}`,
  format: 'png' as const,
  size_bytes: FIVE_MB,
  url: `/api/v1/yamanaka/source-images/img_${i}.png`
}));
const fortyImagePayload = buildPresetQuickPayload(YAMANAKA_PRESET_FALLBACKS[0], 'Catalog', 'auto', 'cpu', {
  sourceImages: fakeFortyImages
});
assert.equal(fortyImagePayload.shotCount, 40);
assert.equal(fortyImagePayload.durationSeconds, 80);

const clampedImages = Array.from({ length: 46 }, (_, i) => ({
  id: `img_${i}.webp`,
  filename: `img_${i}.webp`,
  label: `Image ${i}`,
  format: 'webp' as const,
  size_bytes: FIVE_MB,
  url: `/api/v1/yamanaka/source-images/img_${i}.webp`
}));
const clampedPayload = buildPresetQuickPayload(YAMANAKA_PRESET_FALLBACKS[0], 'Clamped', 'auto', 'cpu', {
  sourceImages: clampedImages
});
assert.equal(clampedPayload.shotCount, 40);
assert.equal(clampedPayload.durationSeconds, 80);

const longPresetPayload = buildPresetQuickPayload(
  { ...YAMANAKA_PRESET_FALLBACKS[4], durationSec: 180 },
  'Extended feature clip',
  'auto',
  'cpu',
  { shotCount: 40 }
);
assert.equal(longPresetPayload.durationSeconds, 180, 'Unified 180s max must apply consistently across quick preset and studio');

const dropzoneSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/yamanaka/SourceImageDropzone.svelte'), 'utf8');
assert.ok(
  dropzoneSrc.includes('YAMANAKA_MAX_SOURCE_IMAGES') &&
  dropzoneSrc.includes('YAMANAKA_MAX_SOURCE_IMAGE_BYTES') &&
  dropzoneSrc.includes('validateSourceImageFile') &&
  dropzoneSrc.includes('normalizeSourceImageDataUrl') &&
  dropzoneSrc.includes('uploadYamanakaSourceImages([{ filename: file.name, data_base64 }])') &&
  dropzoneSrc.includes('Supports multi-select (uploaded sequentially, 1 image per request; max 5 MB per image, up to {maxImages} images)') &&
  !dropzoneSrc.includes('10 MB')
);
assert.ok(deckSrc.includes('YAMANAKA_MAX_SOURCE_IMAGES') && deckSrc.includes('40'));
assert.ok(animeGenSrc.includes('YAMANAKA_MAX_SHOT_COUNT') && animeGenSrc.includes('YAMANAKA_MAX_STUDIO_DURATION_SECONDS'));
assert.ok(storyboardSrc.includes('YAMANAKA_MAX_SHOT_COUNT') && storyboardSrc.includes('YAMANAKA_MAX_STUDIO_DURATION_SECONDS'));

// Non-combat / non-ninja storyboards default to stage: 'art', reject accidental sprite/combat fallback, and preserve per-shot visuals
assert.equal(
  shouldUseNinjaSpriteStage('Family dinner at home', 'cinematic', 'sprite', { sceneType: 'family', characters: [{ species: 'civilian' }] }),
  false,
  'Non-ninja family storyboards must never fall back to ninja sprite stage even if stage=sprite was requested'
);
assert.equal(
  shouldUseNinjaSpriteStage('Teacher explains math in Konoha classroom', 'character', null, { sceneType: 'educational' }),
  false,
  'Educational classroom stories mentioning Konoha must not trigger ninja combat sprites'
);
assert.equal(analyzePromptVisuals('Teacher and student in a classroom').category, 'character');

const customCinematicPayload = buildPresetQuickPayload(YAMANAKA_PRESET_FALLBACKS[4], 'Family picnic in the sunny park', 'auto', 'cpu');
assert.equal(customCinematicPayload.sceneType, undefined, 'Custom prompt on cinematic preset must not force sceneType=action');

const eduStorySpec = normalizeEpisodeSpec({
  title: 'Classroom Science Lesson',
  prompt: 'Teacher and student explore solar eclipses in a sunny classroom',
  sceneType: 'educational',
  stage: 'sprite',
  biome: 'study_room',
  fps: 24,
  totalFrames: 96,
  characters: [
    { id: 'teacher', name: 'Ibu Sari', species: 'scholar', role: 'teacher' },
    { id: 'student', name: 'Budi', species: 'human_apprentice', role: 'student' }
  ],
  shots: [
    { id: 1, name: 'Opening Lesson', a: 0, b: 48, light: 'studio', sceneType: 'educational', cameraAngle: 'wide establishing shot', actionBeat: 'Ibu Sari explains the diagram on the chalkboard' },
    { id: 2, name: 'Happy Discovery', a: 48, b: 96, light: 'sunset', sceneType: 'slice_of_life', cameraAngle: 'over-the-shoulder reverse shot', actionBeat: 'Budi smiles happily and asks a question' }
  ]
});
assert.equal(eduStorySpec.stage, 'art', 'Educational storyboard with scholar/human characters must override sprite to art');

const eduFrame1 = evaluateEpisodeFrame(eduStorySpec, 12, 96, 24);
assert.equal(eduFrame1.sceneType, 'educational');
assert.equal(eduFrame1.lightingPreset, 'studio');
assert.equal(eduFrame1.cameraAngle, 'wide establishing shot');
assert.equal(eduFrame1.activeMotion, 'explain');

const eduFrame2 = evaluateEpisodeFrame(eduStorySpec, 60, 96, 24);
assert.equal(eduFrame2.sceneType, 'slice_of_life');
assert.equal(eduFrame2.lightingPreset, 'sunset');
assert.equal(eduFrame2.cameraAngle, 'over-the-shoulder reverse shot');
assert.ok(eduFrame2.actionBeat?.includes('smiles happily'));

const eduCast1 = resolvePromptAnimeCast(eduStorySpec.prompt || '', eduStorySpec.characters, 0, eduFrame1.activeMotion, eduFrame1.sceneType, {
  cameraAngle: eduFrame1.cameraAngle,
  actionBeat: eduFrame1.actionBeat
});
assert.equal(eduCast1[0].pose, 'explain');
assert.equal(eduCast1[1].pose, 'sit');
assert.equal(eduCast1[0].spikyHair, false);
assert.equal(eduCast1[0].hasScarf, false);

const eduCast2 = resolvePromptAnimeCast(eduStorySpec.prompt || '', eduStorySpec.characters, 1, eduFrame2.activeMotion, eduFrame2.sceneType, {
  cameraAngle: eduFrame2.cameraAngle,
  actionBeat: eduFrame2.actionBeat
});
assert.equal(eduCast2[0].expression, 'happy');
assert.equal(eduCast2[0].xRatio, 0.24, 'Over-the-shoulder angle must re-stage foreground actor framing');
assert.notEqual(eduCast2[0].pose, 'combat');

const wideFraming = resolveShotFraming(0, 'shot', 'character', 'wide establishing shot');
const otsFraming = resolveShotFraming(1, 'shot', 'character', 'over-the-shoulder reverse shot');
assert.ok(otsFraming.zoom > wideFraming.zoom && otsFraming.panX > wideFraming.panX);

const standaloneCalm = buildStandaloneFrameState(analyzePromptVisuals('Quiet family walk at sunset', 'cinematic'), 1.0, 0);
assert.notEqual(standaloneCalm.sceneType, 'action', 'Non-action prompt on cinematic preset must not default to action');

const rigSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/studio3d/AnimeCharacterRig.svelte'), 'utf8');
assert.ok(rigSrc.includes('COMBAT_POSE_KEYS') && rigSrc.includes('sceneType'), 'AnimeCharacterRig must guard against combat poses in non-combat scenes');
assert.ok(fallbackStageSrc.includes('allowCombat') && fallbackStageSrc.includes('cameraAngle'), 'AnimeCanvasFallbackStage must guard combat sprites and pass per-shot cameraAngle/actionBeat');

const eduPanels = derivePanelsFromSpec(eduStorySpec as Record<string, unknown>);
assert.equal(eduPanels[0].cameraAngle, 'wide establishing shot');
assert.equal(eduPanels[1].actionBeat, 'Budi smiles happily and asks a question');

// Auto (Prompt-Driven) default & Optional Style Overrides across StoryboardGenerator, AnimeGenerator, and YamanakaTypes
assert.deepEqual(BIOME_OPTIONS[0], { id: '', label: 'Auto (Prompt-Driven)' });
assert.deepEqual(SCENE_TYPE_OPTIONS[0], { id: '', label: 'Auto (Prompt-Driven)' });
assert.deepEqual(LIGHTING_OPTIONS[0], { id: '', label: 'Auto (Prompt-Driven)' });
assert.deepEqual(VFX_THEME_OPTIONS[0], { id: '', label: 'Auto (Prompt-Driven)' });

assert.equal(isAutoStyleValue(''), true);
assert.equal(isAutoStyleValue('auto'), true);
assert.equal(isAutoStyleValue('AUTO'), true);
assert.equal(isAutoStyleValue('sunset'), false);

assert.deepEqual(
  resolveOptionalStyleOverrides({ biome: '', sceneType: 'auto', lightingPreset: '', vfxTheme: 'AUTO' }),
  {},
  'Auto style selections must omit hardcoded overrides from API payloads'
);
assert.deepEqual(
  resolveOptionalStyleOverrides({ biome: 'forest_glade', sceneType: '', lightingPreset: 'sunset', vfxTheme: 'auto' }),
  { biome: 'forest_glade', lightingPreset: 'sunset' },
  'Explicit user overrides must be preserved while leaving Auto fields omitted'
);

const customRoomPayload = buildPresetQuickPayload(YAMANAKA_PRESET_FALLBACKS[2], 'Underwater coral sanctuary', 'auto', 'cpu');
assert.equal(customRoomPayload.biome, undefined, 'Custom prompt on room preset must not force study_room biome');

const styleOverridesSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/yamanaka/YamanakaStyleOverrides.svelte'), 'utf8');
assert.ok(styleOverridesSrc.split('\n').length <= 700 && !styleOverridesSrc.includes('—') && !/^\s*\$:/m.test(styleOverridesSrc));
assert.ok(styleOverridesSrc.includes('Optional Style Overrides') && styleOverridesSrc.includes('Auto (Prompt-Driven)'));
assert.ok(storyboardSrc.includes("let biome = $state('')") && storyboardSrc.includes("let sceneType = $state('')") && storyboardSrc.includes('resolveOptionalStyleOverrides'));
assert.ok(animeGenSrc.includes("let biome = $state('')") && animeGenSrc.includes("let sceneType = $state('')") && animeGenSrc.includes('resolveOptionalStyleOverrides'));
assert.ok(storyboardSrc.includes('<YamanakaStyleOverrides') && animeGenSrc.includes('<YamanakaStyleOverrides'));

// Animal duck river fidelity: cast, backdrops (no bookshelf on "go home"), and stick-figure guard
const duckPrompt = 'Duck with her mother go home in afternoon throuhg the river';
const duckCast = resolvePromptAnimeCast(duckPrompt, undefined, 0, 'walk', 'slice_of_life');
assert.equal(duckCast.length, 2);
assert.equal(duckCast[0].name, 'Duck');
assert.equal(duckCast[0].species, 'duckling');
assert.equal(duckCast[1].name, 'Mother Duck');
assert.equal(duckCast[1].species, 'mother_duck');
assert.equal(isAnimalSpeciesOrActor(duckCast[0]), true);

const stickWireframeSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">
  <path d="M50 50 L200 50 L200 220 L50 220 Z" fill="none" stroke="#1a1a2e"/>
  <circle cx="120" cy="90" r="18" fill="#fde047"/>
  <line x1="120" y1="110" x2="120" y2="170" stroke="#1a1a2e"/>
  <line x1="120" y1="130" x2="90" y2="150" stroke="#1a1a2e"/>
  <line x1="120" y1="170" x2="105" y2="210" stroke="#1a1a2e"/>
</svg>`;
assert.equal(isLowDetailPrimitiveSvg(stickWireframeSvg, 'character'), true, 'Stick figure inside wireframe <path> box must be rejected');

// Verify renderAnimeCharacterScene routes ducks to animal painter & river backdrop without indoor bookshelf fill (#854d27)
const recordedFills: string[] = [];
const noopFn = (): void => {};
const mockState = { fillStyle: '#000000' as unknown };
const mockCtx = {
  save: noopFn,
  restore: noopFn,
  translate: noopFn,
  scale: noopFn,
  rotate: noopFn,
  beginPath: noopFn,
  closePath: noopFn,
  moveTo: noopFn,
  lineTo: noopFn,
  quadraticCurveTo: noopFn,
  bezierCurveTo: noopFn,
  arc: noopFn,
  ellipse: noopFn,
  rect: noopFn,
  roundRect: noopFn,
  fillRect() {
    if (typeof mockState.fillStyle === 'string') recordedFills.push(mockState.fillStyle.toLowerCase());
  },
  strokeRect: noopFn,
  clip: noopFn,
  stroke: noopFn,
  fill() {
    if (typeof mockState.fillStyle === 'string') recordedFills.push(mockState.fillStyle.toLowerCase());
  },
  createLinearGradient: () => ({ addColorStop: noopFn }),
  createRadialGradient: () => ({ addColorStop: noopFn }),
  get fillStyle() {
    return mockState.fillStyle;
  },
  set fillStyle(val: unknown) {
    mockState.fillStyle = val;
  },
  strokeStyle: '#000000',
  lineWidth: 1,
  lineCap: 'butt',
  lineJoin: 'miter',
  globalAlpha: 1
} as unknown as CanvasRenderingContext2D;

const duckPlan = analyzePromptVisuals(duckPrompt, 'character', duckCast as unknown as ReadonlyArray<Record<string, unknown>>);
assert.equal(duckPlan.category, 'character');
const duckFrameState = {
  ...buildStandaloneFrameState(duckPlan, 1.2, 0),
  biome: 'river_meadow',
  sceneType: 'slice_of_life',
  lightingPreset: 'sunset' as const
};
assert.equal(resolveBackdropKind(duckPlan, duckFrameState), 'meadow_river');
assert.equal(resolveBackdropKind(duckPlan, { ...duckFrameState, biome: 'prompt_world' }), 'meadow_river', 'Outdoor "go home ... through the river" must resolve meadow_river, never indoor');
renderAnimeCharacterScene(mockCtx, 640, 360, duckPlan, duckFrameState);
assert.ok(recordedFills.includes('#fb923c'), 'River ducks must be painted with curved orange duck bills');
assert.equal(recordedFills.includes('#854d27'), false, 'Outdoor afternoon river duck scene must never draw indoor bookshelf (#854d27)');
drawCelShadedAnimalActor(mockCtx, 200, 300, 180, duckCast[0], 0.5);

console.log('✅ yamanaka_studio: separated 2D (/yamanaka) and 3D (/3d/maker + /3d/setup) routes, preset-first studio, CPU/iGPU fallback profiles, storyboard derivation, and anti-slop UI checks passed');
