#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * Verifies Yamanaka 3D geometry validation, triangle-budget ladder clamping,
 * Blender worker texture-resolution forwarding, and canonical asset handoff
 * manifest emission (both standalone synthesis and SQLite promotion).
 * Runs 100% offline with zero GPU, zero network, and zero Blender required.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const { loadThree } = require('../dist/src/mcp/three_asset/dep_loader');
const {
  finalizeGeometry,
  inspectGeometry,
  validateGeometry,
  validateSceneGeometry,
  pruneDegenerateTriangles
} = require('../dist/src/mcp/three_asset/geometry_quality');
const {
  POLYCOUNT_FLOOR,
  POLYCOUNT_CEILING,
  QUALITY_LEVELS,
  expandLevelOptions,
  resolveQualityLevel
} = require('../dist/src/mcp/three_asset/quality_levels');
const { normalizePolycount } = require('../dist/src/mcp/three_asset/dsl_parser');
const { createDefaultSceneSpec } = require('../dist/src/mcp/three_asset/spec_schema');
const { buildSceneFromSpec } = require('../dist/src/mcp/three_asset/scene_builder');
const { buildImageReliefScene } = require('../dist/src/mcp/three_asset/image_relief');
const { buildSvg3DScene } = require('../dist/src/mcp/three_asset/svg_extruder');
const { exportScene } = require('../dist/src/mcp/three_asset/exporter');
const { buildWorkerConfig } = require('../dist/src/mcp/three_asset/blender_refiner');
const { getConnection, setupSchema } = require('../dist/src/db');
const { createJobRecord } = require('../dist/src/mcp/three_asset/db_3d_schema');
const {
  initJobDirectories,
  promoteStagingToAsset,
  resolveSafeAssetDownloadPath
} = require('../dist/src/mcp/three_asset/storage_manager');
const { generate3DAsset } = require('../dist/src/mcp/three_asset/index');

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-yamanaka-handoff-'));
const TEST_DB_PATH = path.join(TMP_ROOT, 'handoff.db');
const TEST_OUT_DIR = path.join(TMP_ROOT, '3d-output');
process.env.KONOHA_DB_PATH = TEST_DB_PATH;
process.env.KONOHA_3D_OUTPUT_DIR = TEST_OUT_DIR;

function assertRequiredManifestFields(manifest, assetDir, expectedAssetId) {
  assert.strictEqual(manifest.schema_version, '1.0.0');
  assert.strictEqual(manifest.asset_id, expectedAssetId);
  assert.strictEqual(typeof manifest.path, 'string');
  assert.ok(manifest.path.endsWith('.glb'), `manifest.path must point to .glb (got ${manifest.path})`);
  assert.ok(fs.existsSync(path.resolve(assetDir, manifest.path)), 'manifest.path must resolve on disk');
  assert.strictEqual(manifest.format, 'glb');
  assert.ok(manifest.formats && typeof manifest.formats.glb === 'string');
  assert.ok(Array.isArray(manifest.materials) && manifest.materials.length >= 1, 'manifest.materials must be non-empty');
  for (const mat of manifest.materials) {
    assert.strictEqual(typeof mat.name, 'string');
    assert.strictEqual(typeof mat.color, 'string');
    assert.strictEqual(typeof mat.roughness, 'number');
    assert.strictEqual(typeof mat.metalness, 'number');
  }
  assert.strictEqual(manifest.up_axis, 'Y');
  assert.strictEqual(manifest.handedness, 'right-handed');
  assert.strictEqual(manifest.units, 'meters');
  assert.ok(manifest.scale && manifest.scale.factor === 1);
  assert.ok(Array.isArray(manifest.scale.dimensions) && manifest.scale.dimensions.length === 3);
  assert.ok(manifest.scale.max_extent > 0, 'manifest.scale.max_extent must be > 0');
  assert.strictEqual(typeof manifest.preview_image, 'string');
  assert.ok(fs.existsSync(path.resolve(assetDir, manifest.preview_image)), 'manifest.preview_image must resolve on disk');
  assert.ok(manifest.geometry && manifest.geometry.triangle_count > 0);
  assert.ok(manifest.geometry.vertex_count > 0);
  assert.strictEqual(manifest.geometry.non_manifold_edges, 0);
}

async function runTests() {
  console.log('Running test_yamanaka_asset_handoff.ts...');
  const THREE = loadThree();

  // Geometry validation: reject known-bad meshes and accept clean finalized meshes
  console.log('\n--- 1. Testing Geometry Quality & Validation ---');
  const rawCapsule = new THREE.CapsuleGeometry(0.2, 0.5, 8, 24);
  const rawCapsuleAudit = inspectGeometry(rawCapsule, { requireWatertight: true });
  assert.ok(rawCapsuleAudit.degenerateTriangles > 0, 'Raw CapsuleGeometry must exhibit pole degenerate triangles before cleanup');

  const cleanCapsule = await finalizeGeometry(THREE, rawCapsule, { smooth: true, weld: false });
  const cleanCapsuleVal = validateGeometry(cleanCapsule, { requireWatertight: true });
  assert.strictEqual(cleanCapsuleVal.passed, true, `Finalized CapsuleGeometry must pass: ${cleanCapsuleVal.issues.join('; ')}`);
  assert.strictEqual(cleanCapsuleVal.degenerateTriangles, 0);
  assert.strictEqual(cleanCapsuleVal.boundaryEdges, 0);
  assert.strictEqual(cleanCapsuleVal.nonManifoldEdges, 0);
  assert.strictEqual(cleanCapsuleVal.watertight, true);
  cleanCapsule.dispose();

  // Reject degenerate zero-area triangle mesh
  const degGeom = new THREE.BufferGeometry();
  degGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
    0, 0, 0,  1, 0, 0,  2, 0, 0,
    0, 0, 0,  0, 0, 0,  0, 1, 0
  ]), 3));
  degGeom.computeVertexNormals();
  const degVal = validateGeometry(degGeom, { requireWatertight: false });
  assert.strictEqual(degVal.passed, false, 'Zero-area collinear mesh must be rejected');
  assert.strictEqual(degVal.degenerateTriangles, 2);
  const pruned = pruneDegenerateTriangles(degGeom);
  assert.strictEqual(pruned.removedCount, 2);
  assert.strictEqual(pruned.remainingCount, 0);
  degGeom.dispose();

  // Reject non-manifold edge (3 triangles sharing edge 0-1)
  const nmGeom = new THREE.BufferGeometry();
  nmGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
    0, 0, 0,  1, 0, 0,  0, 1, 0,
    0, 0, 1,  0, -1, 0
  ]), 3));
  nmGeom.setIndex([0, 1, 2,  0, 1, 3,  0, 1, 4]);
  nmGeom.computeVertexNormals();
  const nmVal = validateGeometry(nmGeom, { requireWatertight: false });
  assert.strictEqual(nmVal.passed, false, 'Non-manifold edge shared by 3 triangles must be rejected');
  assert.strictEqual(nmVal.manifold, false);
  assert.ok(nmVal.nonManifoldEdges >= 1);

  const nmScene = new THREE.Scene();
  nmScene.add(new THREE.Mesh(nmGeom, new THREE.MeshStandardMaterial({ color: 0xffffff })));
  await assert.rejects(
    () => exportScene(nmScene, path.join(TMP_ROOT, 'bad_export.glb'), { strictGeometry: true }),
    /Geometry validation failed/
  );
  nmGeom.dispose();

  // Reject open boundary mesh under watertight gate and missing normals
  const openPlane = new THREE.PlaneGeometry(1, 1, 2, 2);
  const openVal = validateGeometry(openPlane, { requireWatertight: true });
  assert.strictEqual(openVal.passed, false, 'Open PlaneGeometry must fail watertight check');
  assert.ok(openVal.boundaryEdges > 0);
  openPlane.deleteAttribute('normal');
  const noNormVal = validateGeometry(openPlane, { requireWatertight: false, requireNormals: true });
  assert.strictEqual(noNormVal.passed, false, 'Mesh without normals must be rejected');
  assert.strictEqual(noNormVal.hasNormals, false);
  openPlane.dispose();

  // Verify watertight image_relief and positive-scale svg_extruder
  const rgba = new Uint8Array(16 * 16 * 4).fill(180);
  const reliefRes = buildImageReliefScene({ width: 16, height: 16, data: rgba });
  assert.strictEqual(reliefRes.geometryValidation.passed, true, 'Image relief scene must be watertight');
  assert.strictEqual(reliefRes.geometryValidation.totalBoundaryEdges, 0);
  assert.strictEqual(reliefRes.geometryValidation.totalNonManifoldEdges, 0);

  const cleanSvg = '<svg width="100" height="100" viewBox="0 0 100 100"><rect x="10" y="10" width="80" height="80" fill="#38bdf8"/></svg>';
  const svgRes = buildSvg3DScene(cleanSvg);
  assert.ok(svgRes.modelGroup.scale.y > 0, 'SVG modelGroup must preserve positive Y scale');
  assert.strictEqual(svgRes.geometryValidation.totalDegenerateTriangles, 0);
  assert.strictEqual(svgRes.geometryValidation.totalNonManifoldEdges, 0);
  console.log('  ✓ Geometry validation accepted clean/watertight meshes and rejected degenerate, non-manifold, open, and normal-less meshes.');

  // Triangle-budget ladder clamping
  console.log('\n--- 2. Testing Triangle-Budget Ladder & Scene Clamping ---');
  assert.strictEqual(QUALITY_LEVELS.low.targetPolycount, 3000);
  assert.strictEqual(QUALITY_LEVELS.normal.targetPolycount, 12000);
  assert.strictEqual(QUALITY_LEVELS.high.targetPolycount, 35000);
  assert.strictEqual(QUALITY_LEVELS.ultra.targetPolycount, 85000);
  assert.strictEqual(expandLevelOptions('low', { target_polycount: 10 }).target_polycount, POLYCOUNT_FLOOR);
  assert.strictEqual(expandLevelOptions('ultra', { target_polycount: 999999 }).target_polycount, POLYCOUNT_CEILING);
  assert.strictEqual(resolveQualityLevel('draft').id, 'low');
  assert.strictEqual(resolveQualityLevel('standard').id, 'normal');
  assert.strictEqual(resolveQualityLevel('max').id, 'ultra');
  assert.strictEqual(normalizePolycount(50), 1000);
  assert.strictEqual(normalizePolycount(500000), 200000);

  for (const [arch, budget] of [['commerce', 3000], ['commerce', 12000], ['game-character', 3000], ['game-character', 12000]] as const) {
    const built = await buildSceneFromSpec(createDefaultSceneSpec(arch, `Budget_${arch}`, budget));
    assert.ok(built.triangleCount > 100 && built.triangleCount <= budget, `${arch} triangleCount=${built.triangleCount} exceeded budget ${budget}`);
    assert.strictEqual(built.geometryValidation.totalDegenerateTriangles, 0);
    assert.strictEqual(built.geometryValidation.watertight, true);
  }
  console.log('  ✓ Quality ladder clamps [500, 200000] and built scenes obey target_polycount budgets.');

  // Blender worker texture resolution config forwarding
  const workerCfg = buildWorkerConfig({
    baseGlbPath: path.join(TMP_ROOT, 'base.glb'),
    intermediateDir: path.join(TMP_ROOT, 'inter'),
    stagingDir: path.join(TMP_ROOT, 'stage'),
    textureResolution: 1024
  });
  assert.strictEqual(workerCfg.texture_resolution, 1024);
  assert.strictEqual(buildWorkerConfig({
    baseGlbPath: path.join(TMP_ROOT, 'base.glb'),
    intermediateDir: path.join(TMP_ROOT, 'inter'),
    stagingDir: path.join(TMP_ROOT, 'stage'),
    textureResolution: 64
  }).texture_resolution, 256);

  // Handoff manifest emitted via generate3DAsset and promoteStagingToAsset
  console.log('\n--- 3. Testing Canonical Asset Handoff Manifest Emission ---');
  const synthRes = await generate3DAsset({
    name: 'HandoffCommerceHero',
    archetype: 'commerce',
    target_polycount: 12000,
    out_dir: TEST_OUT_DIR,
    offline: true,
    use_llm: false
  });
  assert.strictEqual(synthRes.success, true);
  assert.ok(typeof synthRes.manifest_path === 'string' && fs.existsSync(synthRes.manifest_path), 'generate3DAsset must write manifest.json');
  const synthManifest = JSON.parse(fs.readFileSync(synthRes.manifest_path, 'utf8'));
  assertRequiredManifestFields(synthManifest, path.dirname(synthRes.manifest_path), synthRes.asset_id);

  // Promotion path with real exported GLB + SQLite registration
  const conn = getConnection(TEST_DB_PATH);
  setupSchema(conn);
  const jobId = `job_handoff_${Date.now()}`;
  const nonce = `nonce_handoff_${Date.now()}`;
  const assetId = `ast_handoff_${Date.now()}`;
  const dirs = initJobDirectories(jobId, nonce, TEST_OUT_DIR);
  const promoSpec = createDefaultSceneSpec('commerce', 'PromotedCommerceHero', 12000);
  const promoBuilt = await buildSceneFromSpec(promoSpec);
  const stagingGlb = path.join(dirs.stagingDir, 'model.glb');
  const stagingPng = path.join(dirs.stagingDir, 'preview.png');
  await exportScene(promoBuilt.scene, stagingGlb, { binary: true, strictGeometry: true, requireWatertight: true });
  fs.writeFileSync(
    stagingPng,
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
  );
  createJobRecord(conn, {
    job_id: jobId,
    nonce,
    source_mode: 'text_to_3d',
    status: 'promoting_asset',
    prompt: 'Promoted commerce hero',
    profile: 'production_pbr',
    quality_preset: 'normal',
    domain_archetype: 'commerce',
    staging_rel_dir: dirs.stagingRel
  });
  const promoRes = promoteStagingToAsset({
    jobId,
    nonce,
    assetId,
    metadata: {
      display_name: 'PromotedCommerceHero',
      domain_archetype: 'commerce',
      quality_preset: 'normal',
      vertex_count: promoBuilt.vertexCount,
      triangle_count: promoBuilt.triangleCount,
      mesh_count: promoBuilt.meshCount,
      is_watertight_manifold: 1,
      spec: promoSpec
    },
    validationSummary: {
      refinementOk: true,
      postValidation: { passed: true, overall_score: 98.0 }
    },
    conn,
    overrideRoot: TEST_OUT_DIR
  });
  assert.strictEqual(promoRes.promoted, true);
  assert.ok(fs.existsSync(promoRes.manifestPath), 'promoteStagingToAsset must emit manifest.json');
  const promoManifest = JSON.parse(fs.readFileSync(promoRes.manifestPath, 'utf8'));
  assertRequiredManifestFields(promoManifest, promoRes.assetDir, assetId);
  assert.ok(promoManifest.materials.some((m) => m.metalness >= 0.8), 'GLB materials must preserve metallic PBR properties');
  assert.strictEqual(promoManifest.scale.grounded, true);

  const resolvedManifest = resolveSafeAssetDownloadPath(assetId, 'metadata_json', conn, TEST_OUT_DIR);
  assert.ok(resolvedManifest && resolvedManifest.absPath === promoRes.manifestPath);
  assert.strictEqual(resolvedManifest.mimeType, 'application/json');
  conn.close();

  console.log('\n✔ All test_yamanaka_asset_handoff assertions passed cleanly!\n');
}

runTests()
  .catch((err) => {
    console.error('Test failed:', err);
    process.exit(1);
  })
  .finally(() => {
    tryRmSyncWithRetry(TMP_ROOT, { label: 'yamanaka-handoff' });
  });
