#!/usr/bin/env node
/**
 * Unit & contract tests for the 2-stage Forma (forma-3d) -> Blender (dcc-mcp-blender)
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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO3D_ROOT = path.resolve(__dirname, '../src/lib/features/studio3d');

// Initial state defaults to Forma Stage-1 -> Blender Stage-2
const initial = createInitialPipelineState();
assert.equal(initial.stage1Engine, 'forma_3d');
assert.equal(initial.stage1Status, 'pending');
assert.equal(initial.stage2Finisher, 'dcc_mcp_blender');
assert.equal(initial.stage2Status, 'pending');
assert.equal(formatEngineBadge('forma_3d'), 'Forma (forma-3d)');
assert.equal(formatEngineBadge('three_manifold_fallback'), 'Three.js + Manifold Fallback');
assert.equal(formatFinisherBadge('dcc_mcp_blender'), 'Blender (dcc-mcp-blender)');
assert.equal(formatFinisherBadge('deterministic_only'), 'Stage-1 Output Only');

// Happy path: synthesis -> Stage 1 Forma base_mesh_ready -> Stage 2 Blender steps -> completed
let state = reducePipelineEvent(initial, { event: 'llm_synthesis_complete', nodes: 6 });
assert.equal(state.activeStage, 'stage1_forma');
assert.equal(state.stage1Status, 'running');

state = reducePipelineEvent(state, { event: 'base_mesh_ready', geometry_engine: 'forma_3d' });
assert.equal(state.activeStage, 'stage2_blender');
assert.equal(state.stage1Engine, 'forma_3d');
assert.equal(state.stage1Status, 'done');
assert.equal(state.stage2Status, 'running');

state = reducePipelineEvent(state, {
  event: 'blender_agent_action',
  step_number: 3,
  step_name: 'Smart UV Projection',
  elapsed_ms: 420
});
assert.equal(state.blenderStep, 3);
assert.ok(state.narrative.includes('Stage 2 (Blender Finisher 3/6)'));

state = reducePipelineEvent(state, { event: 'inspect' });
assert.equal(state.activeStage, 'inspect');
assert.equal(state.stage2Status, 'done');

state = reducePipelineEvent(state, {
  event: 'job_completed',
  geometry_engine: 'forma_3d',
  refinement_backend: 'dcc_mcp_blender'
});
assert.equal(state.activeStage, 'completed');
assert.equal(state.stage1Status, 'done');
assert.equal(state.stage2Status, 'done');
assert.ok(state.narrative.includes('Forma (forma-3d) -> Blender (dcc-mcp-blender)'));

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

for (const file of ['pipelineState.ts', 'refineSuggestions.ts', 'SynthesisModal.svelte', 'Model3DDesign.svelte', 'Tools3DSetup.svelte', 'RefinePanel.svelte', 'ThreeViewport.svelte', 'ThreeViewportScene.svelte']) {
  const content = fs.readFileSync(path.join(STUDIO3D_ROOT, file), 'utf8');
  assert.ok(content.split('\n').length <= 700, `${file} exceeds 700-line ceiling`);
  assert.equal(content.includes('—'), false, `${file} must not contain em dashes`);
}

console.log('✓ forma_3d_pipeline_ui.test.ts passed');
