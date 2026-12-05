#!/usr/bin/env node
/**
 * Unit & component contract tests for separated Yamanaka 2D Studio and 3D Studio:
 *  - Sidebar navigation ("Yamanaka Studio" Beta -> "2D Studio" /yamanaka & "3D Studio" /3d/maker)
 *  - Dedicated 2D-only /yamanaka route (Storyboard + 2D Anime tabs, zero 3D generator/setup mixing)
 *  - Dedicated 3D-only /3d/maker & /3d/setup routes with mutual navigation and zero 2D storyboard/anime mixing
 *  - Client CPU / iGPU / Discrete GPU capability classification & graceful fallback logic
 *  - StorySpecV4 storyboard panel derivation & anti-slop UI hygiene (<=700 lines, Svelte 5 runes, zero em dashes)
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
  DUB_LANGUAGE_OPTIONS,
  VOICE_PRESET_OPTIONS,
  YAMANAKA_PRESET_FALLBACKS,
  buildPresetQuickPayload,
  derivePanelsFromSpec,
  normalizeCompiledPanels,
  normalizeSimpleQuality,
  parseAudioSseProgress,
  resolveAudioPayloadFields
} from '../src/lib/features/yamanaka/yamanakaTypes.ts';
import {
  CUSTOM_MODEL_SENTINEL,
  resolveCustomInputTransition,
  resolveSubmittedModel,
  syncCatalogSelection
} from '../src/lib/features/studio3d/modelSelectionGuard.ts';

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
  'lib/features/yamanaka/yamanakaClient.ts',
  'lib/features/yamanaka/yamanakaTypes.ts',
  'lib/features/studio3d/Studio3DNav.svelte',
  'lib/features/studio3d/Model3DDesign.svelte',
  'lib/features/studio3d/Tools3DSetup.svelte',
  'lib/features/studio3d/ThreeViewport.svelte',
  'lib/features/studio3d/SynthesisModal.svelte',
  'lib/features/studio3d/renderCapabilities.ts',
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
const deckSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/yamanaka/YamanakaPresetDeck.svelte'), 'utf8');
assert.ok(deckSrc.includes('data-testid="yamanaka-preset-grid"'), 'Preset deck must expose 5-preset grid');
assert.ok(deckSrc.includes('data-testid="yamanaka-scenes-toggle"'), 'Preset deck must expose multi-scene count selector');
assert.ok(deckSrc.includes('data-testid="yamanaka-quality-toggle"'), 'Preset deck must expose Auto / High Quality toggle');
assert.ok(deckSrc.includes('data-testid="yamanaka-quick-generate-btn"'), 'Preset deck must expose one-click Generate action');
assert.equal(deckSrc.includes('StorySpecV4') || deckSrc.includes('target_polycount'), false, 'Preset deck cards must avoid technical jargon');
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

console.log('✅ yamanaka_studio: separated 2D (/yamanaka) and 3D (/3d/maker + /3d/setup) routes, preset-first studio, CPU/iGPU fallback profiles, storyboard derivation, and anti-slop UI checks passed');
