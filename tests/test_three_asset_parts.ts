#!/usr/bin/env node
'use strict';

/**
 * tests/test_three_asset_parts.ts
 *
 * Merged Yamanaka 3D Asset Parts, Storage, Profiles & Single-Image Suite:
 * 1. Storage manager lifecycle, staging promotion, atomic snapshots, and traversal guard.
 * 2. Production Realistic PBR style profiles, boundary normalizer, and 11-row scoreSpec.
 * 3. Production PBR templates across all 16 archetypes and physical materials.
 * 4. Spec richness lifting and multi-mesh vehicle preservation (enrichSynthesizedSpec).
 * 5. Single-image -> 3D conversion across SVG, PNG, JPEG, and WEBP.
 */

require('./helpers/isolate_db.ts');

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const crypto: typeof import('node:crypto') = require('node:crypto');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const zlib: typeof import('node:zlib') = require('node:zlib');
const { ensureChromiumOrSkip, handleChromiumLaunchFailure } = require('./helpers/playwright_preflight.ts');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const { getConnection, setupSchema } = require('../dist/src/db');
const { createJobRecord } = require('../dist/src/mcp/three_asset/db_3d_schema');
const {
  getOutputRoot,
  initJobDirectories,
  writeJobSnapshot,
  verifyFileIntegrity,
  promoteStagingToAsset,
  resolveSafeAssetDownloadPath
} = require('../dist/src/mcp/three_asset/storage_manager');
const {
  GENERATION_PROFILES,
  applyGenerationProfile,
  applyStylizedProfile,
  scoreSpec,
  getNodeBounds
} = require('../dist/src/mcp/three_asset/style_profile');
const { PRODUCTION_TEMPLATES, PRODUCTION_MATERIALS } = require('../dist/src/mcp/three_asset/part_library');
const { createDefaultSceneSpec, validateSceneSpec } = require('../dist/src/mcp/three_asset/spec_schema');
const { enrichSynthesizedSpec } = require(path.join(ROOT, 'dist/src/mcp/three_asset/vision_spec.js'));
const { buildSceneFromSpec } = require(path.join(ROOT, 'dist/src/mcp/three_asset/scene_builder.js'));
const { generate3DAsset } = require('../dist/src/mcp/three_asset/index');

function runStorageManagerTests(): void {
  const qaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-qa-storage-'));
  const prevDbPath = process.env.KONOHA_DB_PATH;
  const prevOutDir = process.env.KONOHA_3D_OUTPUT_DIR;
  const testDbPath = path.join(qaRoot, 'test_storage.db');
  const testOutputDir = path.join(qaRoot, '3d-output');
  process.env.KONOHA_DB_PATH = testDbPath;
  process.env.KONOHA_3D_OUTPUT_DIR = testOutputDir;

  const conn = getConnection(testDbPath);
  try {
    setupSchema(conn);
    assert.strictEqual(getOutputRoot(), path.resolve(testOutputDir));

    const jobId = `job_stor_${Date.now()}`;
    const nonce = `nonce_stor_${Date.now()}`;
    const jobDirs = initJobDirectories(jobId, nonce);
    assert.strictEqual(fs.existsSync(jobDirs.inputDir), true);
    assert.strictEqual(fs.existsSync(jobDirs.logsDir), true);
    assert.strictEqual(fs.existsSync(jobDirs.intermediateDir), true);

    const snapPath = writeJobSnapshot(jobId, { status: 'building_base_mesh', step: 2 });
    assert.strictEqual(fs.existsSync(snapPath), true);
    assert.strictEqual(JSON.parse(fs.readFileSync(snapPath, 'utf8')).step, 2);

    const testFile = path.join(jobDirs.inputDir, 'test.bin');
    fs.writeFileSync(testFile, Buffer.from('hello world 3d'));
    const meta = verifyFileIntegrity(testFile);
    assert.strictEqual(meta.byte_size, 14);
    assert.strictEqual(meta.sha256, crypto.createHash('sha256').update('hello world 3d').digest('hex'));

    createJobRecord(conn, {
      job_id: jobId,
      nonce,
      source_mode: 'text_to_3d',
      status: 'pending',
      prompt: 'Space exploration rover',
      profile: 'production_pbr',
      quality_preset: 'high',
      requested_compute_mode: 'auto',
      effective_compute_mode: 'cpu',
      dsl_version: '1.0.0',
      dsl_payload_json: '{}',
      domain_archetype: 'vehicle',
      staging_rel_dir: jobDirs.stagingRel
    });

    fs.writeFileSync(path.join(jobDirs.stagingDir, 'model.glb'), Buffer.from('glTF binary mock data'));
    fs.writeFileSync(path.join(jobDirs.stagingDir, 'preview.png'), Buffer.from('PNG mock image data'));

    assert.throws(
      () => promoteStagingToAsset({
        jobId,
        nonce,
        assetId: `ast_${Date.now()}`,
        validationSummary: { refinementOk: false, postValidation: { passed: true } },
        conn
      }),
      /Condition 1 failed/,
      'Must fail if refinement did not succeed'
    );
    assert.throws(
      () => promoteStagingToAsset({
        jobId,
        nonce,
        assetId: `ast_${Date.now()}`,
        validationSummary: { refinementOk: true, postValidation: { passed: false } },
        conn
      }),
      /Condition 2 failed/,
      'Must fail if postValidation did not pass'
    );

    const assetId = `ast_success_${Date.now()}`;
    const promotionRes = promoteStagingToAsset({
      jobId,
      nonce,
      assetId,
      metadata: { prompt: 'Space exploration rover', vertex_count: 500, triangle_count: 1000 },
      validationSummary: { refinementOk: true, postValidation: { passed: true, overall_score: 96.5 } },
      conn
    });
    assert.strictEqual(promotionRes.promoted, true);
    assert.strictEqual(fs.existsSync(promotionRes.primaryGlbPath), true);
    assert.strictEqual(fs.existsSync(promotionRes.previewPngPath), true);
    assert.strictEqual(fs.existsSync(jobDirs.stagingDir), false, 'Staging directory must be removed after promotion');

    const resolved = resolveSafeAssetDownloadPath(assetId, 'primary_glb', conn);
    assert.ok(resolved);
    assert.strictEqual(resolved.absPath, promotionRes.primaryGlbPath);
    assert.strictEqual(resolved.mimeType, 'model/gltf-binary');

    assert.throws(
      () => {
        conn.prepare(`
          INSERT INTO asset_files (file_id, asset_id, file_role, rel_path, mime_type, byte_size, sha256, created_at)
          VALUES ('hack_file', ?, 'export_gltf', '../../../../etc/passwd', 'text/plain', 10, 'fake', datetime('now'))
        `).run(assetId);
        resolveSafeAssetDownloadPath(assetId, 'export_gltf', conn);
      },
      /Directory traversal attempted/,
      'Must reject traversal attempts outside storage root'
    );
    console.log('✓ storage_manager checks passed');
  } finally {
    try {
      conn.close();
    } catch (err) {
      console.warn('storage_manager db close warning:', err);
    }
    if (prevDbPath === undefined) delete process.env.KONOHA_DB_PATH;
    else process.env.KONOHA_DB_PATH = prevDbPath;
    if (prevOutDir === undefined) delete process.env.KONOHA_3D_OUTPUT_DIR;
    else process.env.KONOHA_3D_OUTPUT_DIR = prevOutDir;
    rmSyncWithRetry(qaRoot, { recursive: true, force: true });
  }
}

function runStyleProfileTests(): void {
  const ep = GENERATION_PROFILES.production_pbr;
  assert.ok(ep, 'production_pbr profile must exist');
  assert.strictEqual(ep.metalness[0], 0.0);
  assert.strictEqual(ep.metalness[1], 1.0);
  assert.strictEqual(ep.roughness[0], 0.02);
  assert.strictEqual(ep.roughness[1], 0.96);
  assert.strictEqual(ep.clearcoatMax, 1.0);
  assert.strictEqual(ep.transmissionMax, 1.0);
  assert.strictEqual(ep.maxExtent, 3.0);

  const rawSpec = {
    name: 'TestDegenerate',
    archetype: 'game-character',
    nodes: [
      {
        name: 'part_tiny',
        geometry: { type: 'box', params: { width: 0.001, height: 0.001, depth: 0.001 } },
        material: { color: '#ffffff', metalness: 0.99, roughness: 0.1, clearcoat: 0.9 },
        transform: { position: [0, 0, 0] }
      },
      {
        name: 'part_valid',
        geometry: { type: 'box', params: { width: 1.0, height: 1.0, depth: 1.0 } },
        material: { color: '#3b82f6', metalness: 0.85, roughness: 0.25, clearcoat: 0.4 },
        transform: { position: [0, -0.5, 0] }
      }
    ]
  };

  const normalized = applyGenerationProfile(rawSpec, 'production_pbr');
  assert.ok(normalized.nodes.length >= 6, 'Nodes must be padded to at least minParts (6)');
  assert.ok(!normalized.nodes.some((n: { name: string }) => n.name === 'part_tiny'), 'Sub-threshold tiny part must be filtered out');

  let minY = Infinity;
  for (const n of normalized.nodes) {
    const b = getNodeBounds(n);
    if (b.min[1] < minY) minY = b.min[1];
  }
  assert.ok(minY >= -0.01, `Model must be grounded with min_y >= -0.01 (actual: ${minY})`);

  const scoreRes = scoreSpec(normalized, { profile: 'production_pbr' });
  assert.strictEqual(typeof scoreRes.ok, 'boolean');
  assert.strictEqual(typeof scoreRes.score, 'number');
  assert.ok(Array.isArray(scoreRes.rows) && scoreRes.rows.length === 11);

  const expectedRows = [
    'part_count',
    'metalness_range',
    'roughness_range',
    'clearcoat_transmission',
    'emissive_range',
    'color_palette_diversity',
    'micro_chamfer_bevel',
    'bounding_extent',
    'min_node_dimension',
    'grounding_min_y',
    'structural_hierarchy'
  ];
  for (let i = 0; i < 11; i += 1) {
    assert.strictEqual(scoreRes.rows[i].rowId, i + 1);
    assert.strictEqual(scoreRes.rows[i].metricName, expectedRows[i]);
    assert.strictEqual(typeof scoreRes.rows[i].passed, 'boolean');
  }

  const legacyNormalized = applyStylizedProfile(rawSpec);
  assert.ok(legacyNormalized.nodes.length >= 6);
  console.log('✓ style_profile checks passed');
}

function runProductionPbrTests(): void {
  const archetypes = [
    'game-character', 'game-prop', 'game-weapon', 'game-vehicle',
    'game-environment', 'game-tileset', 'game-creature', 'game-building',
    'logistics', 'vehicle', 'commerce', 'dashboard',
    'portfolio', 'saas', 'landing', 'application'
  ];
  for (const arch of archetypes) {
    assert.ok(PRODUCTION_TEMPLATES[arch], `Archetype '${arch}' must exist in PRODUCTION_TEMPLATES`);
    assert.ok(Array.isArray(PRODUCTION_TEMPLATES[arch]) && PRODUCTION_TEMPLATES[arch].length >= 5);
    const validated = validateSceneSpec(createDefaultSceneSpec(arch));
    assert.strictEqual(validated.archetype, arch);
    const scoreRes = scoreSpec(validated, { profile: 'production_pbr' });
    assert.strictEqual(scoreRes.rows.length, 11);
    assert.ok(scoreRes.score >= 80, `Archetype '${arch}' default score ${scoreRes.score} must be >= 80`);
  }
  const characterNodes = PRODUCTION_TEMPLATES['game-character'];
  const geomTypes = new Set(characterNodes.map((n: { geometry: { type: string } }) => n.geometry.type));
  assert.ok(geomTypes.has('capsule') || geomTypes.has('cylinder'));
  assert.ok(geomTypes.has('sphere'));
  assert.ok(PRODUCTION_MATERIALS.brushed_titanium.metalness >= 0.85);
  assert.ok(PRODUCTION_MATERIALS.polished_chrome.metalness >= 0.95);
  assert.ok(PRODUCTION_MATERIALS.optical_glass.transmission >= 0.90);
  assert.ok(PRODUCTION_MATERIALS.carbon_fiber.clearcoat >= 0.50);
  console.log('✓ production_pbr checks passed');
}

async function runSpecRichnessTests(): Promise<void> {
  const sparseTruckSpec = () => ({
    name: 'SajiraHauler3D',
    archetype: 'application',
    target_polycount: 12000,
    nodes: [
      { name: 'tractor', type: 'box', geometry: { width: 2.4, height: 2.1, depth: 6.4 }, transform: { position: [0, 1.2, 0] } },
      { name: 'trailer', type: 'box', geometry: { width: 2.4, height: 2.4, depth: 8.2 }, transform: { position: [0, 1.5, -7.4] } },
      { name: 'tube_517', type: 'cylinder', geometry: { radius: 0.5, height: 0.3 }, transform: { position: [1.1, 0.5, 2.2] } },
      { name: 'tube_574', type: 'cylinder', geometry: { radius: 0.5, height: 0.3 }, transform: { position: [-1.1, 0.5, 2.2] } }
    ]
  });

  const lifted = await enrichSynthesizedSpec('heavy electric semi truck for cargo logistics', sparseTruckSpec(), 'SajiraHauler3D', 12000, 'logistics');
  assert.strictEqual(lifted.archetype, 'logistics');
  assert.ok(lifted.nodes.length >= 12, `expected >= 12 nodes, got ${lifted.nodes.length}`);

  const built = await buildSceneFromSpec(lifted);
  assert.ok(built.meshCount >= 11, `expected >= 11 meshes, got ${built.meshCount}`);
  assert.ok(built.triangleCount > 200, `expected > 200 triangles, got ${built.triangleCount}`);

  const rich = sparseTruckSpec();
  rich.archetype = 'game-vehicle';
  rich.nodes = Array.from({ length: 20 }, (_, i) => ({
    name: `panel_${i}`, type: 'box', geometry: { width: 0.5, height: 0.2, depth: 0.5 }, transform: { position: [i * 0.1, 0.2, 0] }
  })) as typeof rich.nodes;
  const untouched = await enrichSynthesizedSpec('armoured dropship', rich, 'Dropship', 12000, 'game-vehicle');
  assert.strictEqual(untouched.nodes.length, 20, 'already-rich spec must not be padded');
  assert.strictEqual(untouched.archetype, 'game-vehicle');

  const appSpec = await enrichSynthesizedSpec('saas analytics dashboard shell', { ...sparseTruckSpec(), nodes: sparseTruckSpec().nodes.map((n) => ({ ...n })) }, 'Shell', 12000, 'application');
  assert.strictEqual(appSpec.archetype, 'application');
  console.log('✓ spec_richness checks passed');
}

function createTestPngBuffer(w = 16, h = 16): Buffer {
  const rawRow = Buffer.alloc(1 + w * 4);
  rawRow[0] = 0;
  for (let i = 1; i <= w * 4; i += 4) {
    rawRow[i] = 79;
    rawRow[i + 1] = 70;
    rawRow[i + 2] = 229;
    rawRow[i + 3] = 255;
  }
  const rows: Buffer[] = [];
  for (let r = 0; r < h; r += 1) rows.push(rawRow);
  const idatData = zlib.deflateSync(Buffer.concat(rows));
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    return Buffer.concat([len, Buffer.from(type, 'ascii'), data, Buffer.alloc(4)]);
  };
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idatData),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

async function runSingleImageTests(): Promise<void> {
  if (!(await ensureChromiumOrSkip(__filename))) return;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-img-'));
  const testSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><rect x="10" y="10" width="80" height="80" rx="10" fill="#3b82f6" /><circle cx="50" cy="50" r="25" fill="#facc15" /></svg>';

  const { chromium } = require('playwright');
  let browser: { close: () => Promise<void>; newPage: () => Promise<any> } | null = null;
  try {
    try {
      browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    } catch (err) {
      handleChromiumLaunchFailure(__filename, err);
      return;
    }
    const page = await browser!.newPage();
    const rasterDataUrls = await page.evaluate(async (svgStr: string) => {
      return new Promise<{ jpeg: string; webp: string }>((resolve) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          canvas.width = 64;
          canvas.height = 64;
          const ctx = canvas.getContext('2d');
          ctx!.fillStyle = '#ffffff';
          ctx!.fillRect(0, 0, 64, 64);
          ctx!.drawImage(img, 0, 0, 64, 64);
          resolve({
            jpeg: canvas.toDataURL('image/jpeg', 0.9),
            webp: canvas.toDataURL('image/webp', 0.9)
          });
        };
        img.src = 'data:image/svg+xml;utf8,' + encodeURIComponent(svgStr);
      });
    }, testSvg);

    await browser!.close();
    browser = null;

    const pngDataUrl = `data:image/png;base64,${createTestPngBuffer(16, 16).toString('base64')}`;
    const svgDataUrl = `data:image/svg+xml;utf8,${encodeURIComponent(testSvg)}`;
    const testCases = [
      { format: 'svg', ext: '.svg', data: svgDataUrl, expectedSource: 'svg_extrusion' },
      { format: 'png', ext: '.png', data: pngDataUrl, expectedSource: 'image_relief' },
      { format: 'jpeg', ext: '.jpg', data: rasterDataUrls.jpeg, expectedSource: 'image_relief' },
      { format: 'webp', ext: '.webp', data: rasterDataUrls.webp, expectedSource: 'image_relief' }
    ];

    const generatedGlbs = new Set<string>();
    for (const tc of testCases) {
      const res = await generate3DAsset({
        name: `SingleImg_${tc.format}_${Date.now()}`,
        image: { name: `test_artwork${tc.ext}`, ext: tc.ext, data: tc.data },
        out_dir: tmpDir,
        use_vision: false
      });
      assert.strictEqual(res.success, true, `Conversion for ${tc.format} must succeed`);
      assert.strictEqual(res.source, tc.expectedSource);
      assert.ok(res.glb_path && fs.existsSync(res.glb_path));
      const buf = fs.readFileSync(res.glb_path);
      assert.ok(buf.length > 1000 && buf.toString('utf8', 0, 4) === 'glTF' && buf.readUInt32LE(4) === 2);
      generatedGlbs.add(res.glb_path);
    }
    assert.strictEqual(generatedGlbs.size, 4, 'All 4 image conversions must produce distinct filenames');
    console.log('✓ single_image checks passed across SVG/PNG/JPEG/WEBP');
  } finally {
    if (browser) await browser.close().catch((err: unknown) => { console.warn('Browser close warn:', err); });
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  console.log('Running test_three_asset_parts.ts...');
  runStorageManagerTests();
  runStyleProfileTests();
  runProductionPbrTests();
  await runSpecRichnessTests();
  await runSingleImageTests();
  console.log('PASS test_three_asset_parts');
}

main().catch((err) => {
  console.error('\n✗ three_asset_parts failed:', err);
  process.exit(1);
});
