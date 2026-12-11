#!/usr/bin/env node
/**
 * Unit & contract tests for the 2-stage Headless Forma 3D (forma-3d / forma-mcp)
 * frontend UI logic in apps/web/src/lib/features/studio3d/.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createInitialPipelineState,
  formatEngineBadge,
  formatFinisherBadge,
  reducePipelineEvent
} from '../src/lib/features/studio3d/pipelineState.ts';
import {
  buildRefineExamplePrompts,
  extractPartNamesFromSpec,
  humanizePartName
} from '../src/lib/features/studio3d/refineSuggestions.ts';
import {
  CUSTOM_MODEL_SENTINEL,
  STUDIO_3D_MODEL_STORAGE_KEY,
  filterSelectableTextModels,
  isImageGenerationModel,
  isNineRouterModelEntry,
  resolveCustomInputTransition,
  resolveModelSelectTransition,
  resolveSubmittedModel,
  syncCatalogSelection,
  type StudioModelEntry
} from '../src/lib/features/studio3d/modelSelectionGuard.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO3D_ROOT = path.resolve(__dirname, '../src/lib/features/studio3d');

// Initial state defaults to Forma Stage-1 -> Headless Forma Stage-2
const initial = createInitialPipelineState();
assert.equal(initial.stage1Engine, 'forma_3d');
assert.equal(initial.stage1Status, 'pending');
assert.equal(initial.stage2Finisher, 'forma_3d_headless');
assert.equal(initial.stage2Status, 'pending');
assert.equal(formatEngineBadge('forma_3d'), 'Forma (forma-3d)');
assert.equal(formatEngineBadge('three_manifold_fallback'), 'Three.js + Manifold Fallback');
assert.equal(formatFinisherBadge('forma_3d_headless'), 'Headless Forma 3D (forma-3d)');
assert.equal(formatFinisherBadge('forma_3d_three_fallback'), 'Three.js + Manifold Fallback');

// Happy path: synthesis -> Stage 1 Forma base_mesh_ready -> Stage 2 Forma steps -> completed
let state = reducePipelineEvent(initial, { event: 'llm_synthesis_complete', nodes: 6 });
assert.equal(state.activeStage, 'stage1_forma');
assert.equal(state.stage1Status, 'running');

state = reducePipelineEvent(state, { event: 'base_mesh_ready', geometry_engine: 'forma_3d' });
assert.equal(state.activeStage, 'stage2_forma');
assert.equal(state.stage1Engine, 'forma_3d');
assert.equal(state.stage1Status, 'done');
assert.equal(state.stage2Status, 'running');

state = reducePipelineEvent(state, {
  event: 'forma_refine_action',
  step_number: 3,
  step_name: 'Studio PBR & Silhouette Polish',
  elapsed_ms: 420
});
assert.equal(state.refineStep, 3);
assert.ok(state.narrative.includes('Stage 2 (Forma Finisher 3/6)'));

state = reducePipelineEvent(state, { event: 'inspect' });
assert.equal(state.activeStage, 'inspect');
assert.equal(state.stage2Status, 'done');

state = reducePipelineEvent(state, {
  event: 'job_completed',
  geometry_engine: 'forma_3d',
  refinement_backend: 'forma_3d_headless'
});
assert.equal(state.activeStage, 'completed');
assert.equal(state.stage1Status, 'done');
assert.equal(state.stage2Status, 'done');
assert.ok(state.narrative.includes('Forma (forma-3d) -> Headless Forma 3D (forma-3d)'));

// Explicit fallback path: forma_stage_fallback surfaces reason and switches badge
let fb = reducePipelineEvent(initial, {
  event: 'forma_stage_fallback',
  reason: 'Disabled via KONOHA_FORMA_DISABLE'
});
assert.equal(fb.stage1Engine, 'three_manifold_fallback');
assert.equal(fb.stage1Status, 'fallback');
assert.equal(fb.fallbackReason, 'Disabled via KONOHA_FORMA_DISABLE');
fb = reducePipelineEvent(fb, { event: 'base_mesh_ready', geometry_engine: 'three_manifold_fallback' });
assert.equal(fb.stage1Status, 'fallback');
assert.equal(fb.stage2Status, 'running');

// Failure path marks active stage failed
const failed = reducePipelineEvent(
  reducePipelineEvent(initial, { event: 'llm_synthesis_complete', nodes: 2 }),
  { event: 'job_failed', error: 'Strict manifold validation failed' }
);
assert.equal(failed.activeStage, 'failed');
assert.equal(failed.stage1Status, 'failed');
assert.equal(failed.narrative, 'Strict manifold validation failed');

// Component wiring & line-cap checks (<= 700 lines, zero em dashes)
const modalSrc = fs.readFileSync(path.join(STUDIO3D_ROOT, 'SynthesisModal.svelte'), 'utf8');
const designSrc = fs.readFileSync(path.join(STUDIO3D_ROOT, 'Model3DDesign.svelte'), 'utf8');
const setupSrc = fs.readFileSync(path.join(STUDIO3D_ROOT, 'Tools3DSetup.svelte'), 'utf8');

assert.ok(modalSrc.includes('Stage 1 Geometry') && modalSrc.includes('Stage 2 Finisher'), 'SynthesisModal must render Stage 1 and Stage 2 cards');
assert.ok(modalSrc.includes('formatEngineBadge') && modalSrc.includes('formatFinisherBadge'), 'SynthesisModal must render engine and finisher badges');
assert.ok(designSrc.includes('reducePipelineEvent') && designSrc.includes('forma_stage_fallback'), 'Model3DDesign must reduce SSE events including forma_stage_fallback');
assert.ok(setupSrc.includes('Forma (forma-3d)') && setupSrc.includes('forma_3d'), 'Tools3DSetup must display the Stage 1 Forma (forma-3d) component card');

// Dynamic refine suggestions target actual asset parts (zero hardcoded "reactor core")
const spoonParts = ['bowl_shell', 'bowl_rim', 'neck', 'terminal_plate', 'detail_stud_0'];
const spoonExamples = buildRefineExamplePrompts(spoonParts);
assert.equal(spoonExamples.length, 4);
assert.ok(spoonExamples.some((s) => s.includes('bowl shell')));
assert.ok(spoonExamples.some((s) => s.includes('bowl rim')));
assert.ok(spoonExamples.every((s) => !s.toLowerCase().includes('reactor core')));
assert.equal(humanizePartName('spoon_handle'), 'spoon handle');
assert.deepEqual(
  extractPartNamesFromSpec(JSON.stringify({ nodes: [{ name: 'spoon_bowl' }, { name: 'spoon_handle' }] })),
  ['spoon_bowl', 'spoon_handle']
);

const genericExamples = buildRefineExamplePrompts([]);
assert.ok(genericExamples.every((s) => !s.toLowerCase().includes('reactor core') && !s.toLowerCase().includes('hull plate')));

const refineSrc = fs.readFileSync(path.join(STUDIO3D_ROOT, 'RefinePanel.svelte'), 'utf8');
assert.equal(refineSrc.includes('reactor core'), false, 'RefinePanel must never hardcode "reactor core"');
assert.ok(refineSrc.includes('buildRefineExamplePrompts'), 'RefinePanel must build dynamic part-aware examples');

const viewportSrc = fs.readFileSync(path.join(STUDIO3D_ROOT, 'ThreeViewport.svelte'), 'utf8');
const viewportSceneSrc = fs.readFileSync(path.join(STUDIO3D_ROOT, 'ThreeViewportScene.svelte'), 'utf8');
assert.ok(viewportSrc.includes('displayTriangles') && viewportSrc.includes('onStatsChange'), 'ThreeViewport must display parsed GLTF mesh stats');
assert.ok(viewportSceneSrc.includes('onStatsChange'), 'ThreeViewportScene must emit parsed GLTF triangle and vertex counts');

const paramsSrc = fs.readFileSync(path.join(STUDIO3D_ROOT, 'GenerateParamsCard.svelte'), 'utf8');
assert.ok(designSrc.includes('syncCatalogSelection') && designSrc.includes('resolveSubmittedModel'), 'Model3DDesign must guard catalog sync and submitted model');
assert.ok(paramsSrc.includes('resolveModelSelectTransition') && paramsSrc.includes('resolveCustomInputTransition'), 'GenerateParamsCard must use shared model selection guards');
assert.equal(paramsSrc.includes('{#each modelsCatalog as m}'), false, 'GenerateParamsCard must not render unfiltered modelsCatalog fallback');

// Model selection guards: sentinel rejection, text-only filtering, and 9router status enforcement
const rawMixedCatalog: StudioModelEntry[] = [
  { id: '9router-ag/gemini-3.8-flash-high', group: '9router', source: '9router', bridge: '9router', owned_by: '9router' },
  { id: '9router-gpt-image-1', group: '9router', source: '9router', imageOutput: true },
  { id: 'ag/gemini-2.5-flash-image-preview', group: 'client_agent', source: 'client:omp', bridge: 'antigravity' },
  { id: 'dall-e-3', group: 'bridge', source: 'bridge:sqlite', bridge: 'openai' },
  { id: 'imagen-3.0-generate-002', group: 'client_agent', source: 'client:gemini' },
  { id: 'gpt-image-1', group: 'bridge', source: 'bridge:sqlite' },
  { id: 'flux-1.1-pro', group: 'bridge', source: 'bridge:sqlite' },
  { id: 'sdxl-turbo', group: 'bridge', source: 'bridge:sqlite' },
  { id: 'midjourney-v6', group: 'bridge', source: 'bridge:sqlite' },
  { id: 'comfyui-local-2d', group: 'bridge', source: 'bridge:sqlite' },
  { id: 'ag/gemini-stalled', group: 'client_agent', source: 'client:omp', bridge: '9router', owned_by: '9router' },
  { id: 'anthropic/claude-sonnet-4-6', group: 'client_agent', source: 'client:claudecode', bridge: 'claude', owned_by: 'anthropic' }
];

for (const imgId of ['9router-gpt-image-1', 'ag/gemini-2.5-flash-image-preview', 'dall-e-3', 'imagen-3.0-generate-002', 'gpt-image-1', 'flux-1.1-pro', 'sdxl-turbo', 'midjourney-v6', 'comfyui-local-2d']) {
  const entry = rawMixedCatalog.find((m) => m.id === imgId)!;
  assert.equal(isImageGenerationModel(entry), true, `${imgId} must be classified as an image-generation model`);
}
assert.equal(isNineRouterModelEntry({ id: 'ag/gemini-stalled', bridge: '9router' }), true);
assert.equal(isNineRouterModelEntry({ id: '9router/custom-model' }), true);

// When 9router is offline/unconfigured, all 9router and image models are excluded and saved '__custom__' / 9router IDs reset to ''
const offlineFiltered = filterSelectableTextModels(rawMixedCatalog, { installed: true, running: false });
assert.deepEqual(offlineFiltered.map((m) => m.id), ['anthropic/claude-sonnet-4-6']);

const store = new Map<string, string>([[STUDIO_3D_MODEL_STORAGE_KEY, CUSTOM_MODEL_SENTINEL]]);
const storageStub = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  removeItem: (k: string) => { store.delete(k); }
};
const syncedSentinel = syncCatalogSelection(
  { models: rawMixedCatalog, nine_router: { installed: false, running: false } },
  { currentSelected: CUSTOM_MODEL_SENTINEL, storage: storageStub, storageKey: STUDIO_3D_MODEL_STORAGE_KEY }
);
assert.equal(syncedSentinel.selectedModel, '', "Saved '__custom__' sentinel must reset to ''");
assert.equal(store.has(STUDIO_3D_MODEL_STORAGE_KEY), false, "Invalid saved '__custom__' must be cleared from storage");

store.set(STUDIO_3D_MODEL_STORAGE_KEY, '9router-ag/gemini-3.8-flash-high');
const syncedOfflineRouter = syncCatalogSelection(
  { models: rawMixedCatalog, nine_router: { installed: true, running: false } },
  { storage: storageStub, storageKey: STUDIO_3D_MODEL_STORAGE_KEY }
);
assert.equal(syncedOfflineRouter.selectedModel, '', 'Offline 9router model must clear to Inherited Priority');
assert.equal(store.has(STUDIO_3D_MODEL_STORAGE_KEY), false);

// When 9router is running, text 9router models remain selectable while image models stay excluded
const onlineFiltered = filterSelectableTextModels(rawMixedCatalog, { installed: true, running: true });
assert.deepEqual(
  onlineFiltered.map((m) => m.id),
  ['9router-ag/gemini-3.8-flash-high', 'ag/gemini-stalled', 'anthropic/claude-sonnet-4-6']
);

// Selecting '__custom__' keeps selectedModel clean and never requests persistence; invalid custom strings never persist
const openCustom = resolveModelSelectTransition(CUSTOM_MODEL_SENTINEL, 'anthropic/claude-sonnet-4-6', { running: false }, onlineFiltered);
assert.equal(openCustom.isCustom, true);
assert.equal(openCustom.shouldPersist, false);
assert.equal(openCustom.selectedModel, 'anthropic/claude-sonnet-4-6');

const emptyCustom = resolveCustomInputTransition('   ', { running: false }, offlineFiltered);
assert.equal(emptyCustom.selectedModel, '');
assert.equal(emptyCustom.shouldPersist, false);

const sentinelCustom = resolveCustomInputTransition(CUSTOM_MODEL_SENTINEL, { running: true }, onlineFiltered);
assert.equal(sentinelCustom.selectedModel, '');
assert.equal(sentinelCustom.shouldPersist, false);
assert.ok(sentinelCustom.error.length > 0);

const imageCustom = resolveCustomInputTransition('gpt-image-1', { running: true }, onlineFiltered);
assert.equal(imageCustom.selectedModel, '');
assert.equal(imageCustom.shouldPersist, false);
assert.ok(imageCustom.error.includes('Image-generation'));

const offline9RouterCustom = resolveCustomInputTransition('9router/ag/gemini-3.8-flash-high', { installed: false, running: false }, offlineFiltered);
assert.equal(offline9RouterCustom.selectedModel, '');
assert.equal(offline9RouterCustom.shouldPersist, false);
assert.ok(offline9RouterCustom.error.includes('9router'));

const validCustom = resolveCustomInputTransition('anthropic/claude-sonnet-4-6', { running: false }, offlineFiltered);
assert.equal(validCustom.selectedModel, 'anthropic/claude-sonnet-4-6');
assert.equal(validCustom.shouldPersist, true);
assert.equal(validCustom.error, '');

assert.equal(resolveSubmittedModel(CUSTOM_MODEL_SENTINEL, { running: true }, onlineFiltered), null);
assert.equal(resolveSubmittedModel('dall-e-3', { running: true }, onlineFiltered), null);
assert.equal(resolveSubmittedModel('9router-ag/gemini-3.8-flash-high', { running: false }, offlineFiltered), null);
assert.equal(resolveSubmittedModel('9router-ag/gemini-3.8-flash-high', { running: true }, onlineFiltered), '9router-ag/gemini-3.8-flash-high');

for (const file of ['modelSelectionGuard.ts', 'outputSizeHelpers.ts', 'pipelineState.ts', 'refineSuggestions.ts', 'SynthesisModal.svelte', 'Model3DDesign.svelte', 'GenerateParamsCard.svelte', 'Tools3DSetup.svelte', 'RefinePanel.svelte', 'ThreeViewport.svelte', 'ThreeViewportScene.svelte']) {
  const content = fs.readFileSync(path.join(STUDIO3D_ROOT, file), 'utf8');
  assert.ok(content.split('\n').length <= 700, `${file} exceeds 700-line ceiling`);
  assert.equal(content.includes('—'), false, `${file} must not contain em dashes`);
}

console.log('✓ forma_3d_pipeline_ui.test.ts passed');
