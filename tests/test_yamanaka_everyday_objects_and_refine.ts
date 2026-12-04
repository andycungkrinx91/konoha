#!/usr/bin/env node
'use strict';

/**
 * tests/test_yamanaka_everyday_objects_and_refine.ts
 *
 * Regression tests for:
 * - Multi-part Forma (forma-3d) synthesis of everyday objects (`spoon`, `house`, `tree`)
 *   and arbitrary curved-primitive objects (`lathe` -> `revolve`, `tube` -> `tube`, `capsule`)
 *   with non-zero vertices/triangles and watertight GLB + PNG outputs (never a plain box).
 * - Dynamic part-targeted refine intents (no hardcoded `"reactor core"` leakage).
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { synthesizeSceneFromPrompt } = require('../dist/src/mcp/three_asset/prompt_synthesizer');
const { compileSpecToFormaPipe, buildBaseMeshWithForma } = require('../dist/src/mcp/three_asset/forma_engine');
const { parseRefineIntent } = require('../dist/src/mcp/three_asset/refine_dsl');
const { specFromBriefComponents } = require('../dist/src/mcp/three_asset/vision_spec_helpers');

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-everyday-3d-'));

async function verifyObjectBuild(prompt: string, minParts: number): Promise<{
  partNames: string[];
  vertexCount: number;
  triangleCount: number;
}> {
  const spec = synthesizeSceneFromPrompt(prompt, `Test_${prompt}`, 12000);
  assert.ok(spec && Array.isArray(spec.nodes), `Prompt "${prompt}" must synthesize a multi-part spec`);
  assert.ok(spec.nodes.length >= minParts, `Prompt "${prompt}" must produce at least ${minParts} parts (got ${spec.nodes.length})`);

  const compiled = compileSpecToFormaPipe(spec);
  assert.ok(compiled.partNames.length >= minParts);
  assert.ok(
    !compiled.script.includes('box(1, 1, 1)'),
    `Prompt "${prompt}" must not collapse to a default 1x1x1 box`
  );

  const stageDir = path.join(TMP_ROOT, prompt.replace(/[^a-z0-9]+/gi, '_'));
  const res = await buildBaseMeshWithForma(spec, { stagingDir: stageDir, previewSize: 256 });
  assert.strictEqual(res.ok, true, `Forma build for "${prompt}" failed: ${res.error || 'unknown'}`);
  assert.strictEqual(res.watertight, true, `Forma output for "${prompt}" must be watertight`);
  assert.strictEqual(res.nonManifoldEdges, 0, `Forma output for "${prompt}" must have 0 non-manifold edges`);
  assert.ok(res.vertexCount > 50, `Prompt "${prompt}" must have non-zero vertices (got ${res.vertexCount})`);
  assert.ok(res.triangleCount > 50, `Prompt "${prompt}" must have non-zero triangles (got ${res.triangleCount})`);
  assert.ok(res.glbPath && fs.readFileSync(res.glbPath).subarray(0, 4).toString('ascii') === 'glTF');
  assert.ok(res.previewPngPath && fs.readFileSync(res.previewPngPath).subarray(0, 4).toString('hex') === '89504e47');

  return {
    partNames: spec.nodes.map((n: { name: string }) => n.name),
    vertexCount: res.vertexCount,
    triangleCount: res.triangleCount
  };
}

async function runTests(): Promise<void> {
  console.log('Running test_yamanaka_everyday_objects_and_refine.ts...');

  const spoon = await verifyObjectBuild('spoon', 6);
  console.log(`  ✓ spoon: ${spoon.partNames.length} parts, ${spoon.vertexCount} vtx, ${spoon.triangleCount} tris`);

  const house = await verifyObjectBuild('house', 8);
  console.log(`  ✓ house: ${house.partNames.length} parts, ${house.vertexCount} vtx, ${house.triangleCount} tris`);

  const tree = await verifyObjectBuild('tree', 8);
  console.log(`  ✓ tree: ${tree.partNames.length} parts, ${tree.vertexCount} vtx, ${tree.triangleCount} tris`);

  const backPack = await verifyObjectBuild('back pack', 10);
  assert.ok(backPack.partNames.includes('main_pack_body') && backPack.partNames.includes('shoulder_strap_left'));
  assert.ok(backPack.partNames.includes('front_zip_pocket') && backPack.partNames.includes('top_carry_handle'));
  console.log(`  ✓ back pack: ${backPack.partNames.length} parts, ${backPack.vertexCount} vtx, ${backPack.triangleCount} tris`);

  const silverBagPack = await verifyObjectBuild('Bag pack silver color for travelling', 10);
  assert.ok(silverBagPack.partNames.includes('main_pack_body'));
  console.log(`  ✓ Bag pack silver: ${silverBagPack.partNames.length} parts, ${silverBagPack.vertexCount} vtx, ${silverBagPack.triangleCount} tris`);

  // Rectangular brief main_body must stay roundedBox (never warp into a tapered cylinder pot)
  const rectBrief = {
    components: [
      { name: 'main_body', description: 'travel backpack main body', relative_bbox: { w: 0.72, h: 1.0, d: 0.45 }, color: '#c9ccd1' },
      { name: 'front_pocket', description: 'zippered front pouch', relative_bbox: { w: 0.58, h: 0.35, d: 0.12 }, color: '#94a3b8' }
    ]
  };
  const briefSpec = specFromBriefComponents(rectBrief, 'BriefPack', 'game-prop', 12000);
  assert.strictEqual(briefSpec.nodes[0].geometry.type, 'roundedBox', 'Rectangular main_body must not become a tapered cylinder pot');

  // LLM shorthand dimension keys (w, h, d) must compile accurately in Forma-Pipe
  const shorthandCompiled = compileSpecToFormaPipe({
    nodes: [
      {
        name: 'llm_pack_body',
        geometry: { type: 'roundedBox', params: { w: 1.12, h: 1.55, d: 0.7, radius: 0.1 } },
        transform: { position: [0, 0.8, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
      }
    ]
  });
  assert.ok(shorthandCompiled.script.includes('box(1.12, 0.7, 1.55)'), 'Shorthand w/h/d params must preserve exact dimensions');
  console.log('  ✓ Rectangular brief primitive guard & LLM shorthand w/h/d compiler verified');

  // Arbitrary curved-primitive object (lathe + tube + capsule + part.size) must compile to native Forma ops
  const arbitrarySpec = {
    name: 'ArtisanGoblet',
    archetype: 'game-prop',
    nodes: [
      {
        name: 'bowl_shell',
        geometry: {
          type: 'lathe',
          params: {
            profile: [
              [0.02, 0.0],
              [0.24, 0.04],
              [0.32, 0.24],
              [0.28, 0.48],
              [0.22, 0.5]
            ]
          }
        },
        material: { color: '#d97706', roughness: 0.25, metalness: 0.85 },
        transform: { position: [0, 0.45, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
      },
      {
        name: 'neck_stem',
        part: { primitive: 'capsule', size: [0.12, 0.42, 0.12] },
        geometry: { type: 'capsule', params: {} },
        material: { color: '#94a3b8', roughness: 0.2, metalness: 0.9 },
        transform: { position: [0, 0.25, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
      },
      {
        name: 'handle_arc',
        geometry: {
          type: 'tube',
          params: {
            radius: 0.035,
            points: [
              [0.26, 0.82, 0],
              [0.44, 0.72, 0],
              [0.42, 0.56, 0],
              [0.24, 0.52, 0]
            ]
          }
        },
        material: { color: '#f59e0b', roughness: 0.22, metalness: 0.9 },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
      }
    ]
  };

  const arbitraryCompiled = compileSpecToFormaPipe(arbitrarySpec);
  assert.ok(arbitraryCompiled.script.includes('revolve(['), 'lathe must compile to Forma revolve()');
  assert.ok(arbitraryCompiled.script.includes('tube(['), 'tube must compile to Forma tube()');
  assert.ok(arbitraryCompiled.script.includes('add(sphere('), 'capsule must compile to rounded Forma capsule');
  assert.ok(!arbitraryCompiled.script.includes('box(1, 1, 1)'), 'curved primitives must never fall back to box(1,1,1)');

  const arbBuild = await buildBaseMeshWithForma(arbitrarySpec, {
    stagingDir: path.join(TMP_ROOT, 'arbitrary_goblet'),
    previewSize: 256
  });
  assert.strictEqual(arbBuild.ok, true, `Arbitrary goblet build failed: ${arbBuild.error || 'unknown'}`);
  assert.ok(arbBuild.vertexCount > 100 && arbBuild.triangleCount > 100, 'Arbitrary goblet must have non-zero mesh stats');
  console.log(`  ✓ arbitrary goblet (lathe+tube+capsule): ${arbBuild.vertexCount} vtx, ${arbBuild.triangleCount} tris`);

  // Refine intent targeting actual spoon parts succeeds; unknown "reactor core" is rejected cleanly
  const spoonSpec = synthesizeSceneFromPrompt('spoon', 'RefineSpoon', 10000);
  const validRefine = parseRefineIntent('make the spoon bowl gold', spoonSpec);
  assert.ok(!('error_code' in validRefine), 'Refining an actual part on spoon must succeed');
  assert.deepStrictEqual(validRefine.targets, ['spoon_bowl']);

  const invalidRefine = parseRefineIntent('turn the reactor core red glossy', spoonSpec);
  assert.strictEqual(invalidRefine.error_code, 'REFINE_TARGET_NOT_FOUND');
  console.log('  ✓ Part-targeted refine intent verified (actual spoon_bowl accepted, bogus reactor core rejected)');
}

runTests()
  .then(() => {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    console.log('All test_yamanaka_everyday_objects_and_refine assertions passed cleanly!');
  })
  .catch((err) => {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    console.error(err);
    process.exit(1);
  });
