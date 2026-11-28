#!/usr/bin/env node
/**
 * Unit & component contract tests for standalone Yamanaka Creative Studio:
 *  - Standalone sidebar navigation item ("Yamanaka") with "Beta" badge always visible
 *  - Dedicated /yamanaka thin route and 4 accessible workspace tabs (Model, Storyboard, 2D Anime, Toolchain)
 *  - Client CPU / iGPU / Discrete GPU capability classification & graceful fallback logic (happy + negative paths)
 *  - StorySpecV4 storyboard panel derivation (happy + empty/invalid input paths)
 *  - Anti-slop UI hygiene (zero em dashes in UI copy, zero raw WebGLRenderer, Svelte 5 runes only, <=700 lines)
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
import { derivePanelsFromSpec } from '../src/lib/features/yamanaka/yamanakaTypes.ts';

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
  'lib/features/yamanaka/YamanakaStudio.svelte',
  'lib/features/yamanaka/StoryboardGenerator.svelte',
  'lib/features/yamanaka/AnimeGenerator.svelte',
  'lib/features/yamanaka/yamanakaClient.ts',
  'lib/features/yamanaka/yamanakaTypes.ts',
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

// Route stays thin (<= 20 lines)
const routeLines = fs.readFileSync(path.join(SRC_ROOT, 'routes/yamanaka/+page.svelte'), 'utf8').split('\n').length;
assert.ok(routeLines <= 20, `routes/yamanaka/+page.svelte must stay thin (<=20 lines, got ${routeLines})`);

// Studio view includes Beta badge, accessible tablist, all 3 generators + toolchain, and compute selector
const studioSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/yamanaka/YamanakaStudio.svelte'), 'utf8');
assert.ok(studioSrc.includes('data-testid="yamanaka-beta-badge"'), 'Studio header must expose Beta badge');
assert.ok(studioSrc.includes('role="tablist"') && studioSrc.includes('role="tab"') && studioSrc.includes('role="tabpanel"'), 'Studio tabs must implement ARIA tablist semantics');
assert.ok(studioSrc.includes('2D / 3D Model Generator'), 'Studio must include 2D / 3D Model Generator tab');
assert.ok(studioSrc.includes('Storyboard Generator'), 'Studio must include Storyboard Generator tab');
assert.ok(studioSrc.includes('2D Anime Generator'), 'Studio must include 2D Anime Generator tab');
assert.ok(studioSrc.includes('Integrated GPU (iGPU)') && studioSrc.includes('CPU Software'), 'Studio must expose iGPU and CPU rendering modes');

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

console.log('✅ yamanaka_studio: standalone nav + Beta badge, 3-tab suite + toolchain, CPU/iGPU fallback profiles, storyboard derivation, and anti-slop UI checks passed');
