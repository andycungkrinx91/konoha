#!/usr/bin/env node
'use strict';

/**
 * tests/test_yamanaka_forma_pipeline.ts
 *
 * Automated unit & integration tests for the headless Forma 3D (forma-3d / forma-mcp)
 * geometry & refinement pipeline and Pure-Script 2D/3D Creative Studio in Yamanaka.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-forma-pipeline-'));
const TEST_DB_PATH = path.join(TMP_ROOT, 'forma_test.db');
process.env.KONOHA_DB_PATH = TEST_DB_PATH;
process.env.KONOHA_3D_OUTPUT_DIR = path.join(TMP_ROOT, '3d-output');

const { getConnection, setupSchema } = require('../dist/src/db');
const {
  getFormaStatus,
  getFormaMcpServerConfig,
  compileSpecToFormaPipe,
  buildBaseMeshWithForma,
  renderPreviewWithForma
} = require('../dist/src/mcp/three_asset/forma_engine');
const { ensureStagingPreview } = require('../dist/src/workflow/yamanaka/preview_stage');
const { get3DStatus, check3DToolchain } = require('../dist/src/doctor_3d');
const { runYamanaka3DGraph } = require('../dist/src/workflow/yamanaka/graph');

const SAMPLE_SPEC = {
  name: 'FormaBrassPedestal',
  archetype: 'game-prop',
  target_polycount: 12000,
  style: { bevel: 0.04, flatShading: false },
  nodes: [
    {
      name: 'box',
      geometry: { type: 'roundedBox', params: { width: 1.2, height: 0.4, depth: 1.0, radius: 0.05 } },
      material: { color: '#475569', roughness: 0.3, metalness: 0.8 },
      transform: { position: [0, 0.2, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
    },
    {
      name: 'pedestal_pillar',
      geometry: { type: 'cylinder', params: { radiusTop: 0.24, radiusBottom: 0.28, height: 0.8 } },
      material: { color: '#d97706', roughness: 0.25, metalness: 0.9 },
      transform: { position: [0, 0.8, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
    },
    {
      name: 'glass_orb',
      geometry: { type: 'sphere', params: { radius: 0.22 } },
      material: { color: '#38bdf8', roughness: 0.12, metalness: 0.05, transmission: 0.6 },
      transform: { position: [0, 1.35, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
    },
    {
      name: 'flange_csg',
      csg: {
        op: 'subtract',
        operands: [
          {
            name: 'flange_body',
            geometry: { type: 'box', params: { width: 0.9, height: 0.12, depth: 0.9 } },
            material: { color: '#94a3b8', roughness: 0.35, metalness: 0.75 },
            transform: { position: [0, 0.45, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
          },
          {
            name: 'flange_bore',
            geometry: { type: 'cylinder', params: { radius: 0.18, height: 0.3 } },
            transform: { position: [0, 0.45, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
          }
        ]
      }
    }
  ]
};

async function runTests(): Promise<void> {
  console.log('Running test_yamanaka_forma_pipeline.ts...');

  const conn = getConnection(TEST_DB_PATH);
  setupSchema(conn);

  // Toolchain discovery and MCP server descriptor
  const status = getFormaStatus();
  assert.strictEqual(status.available, true, 'forma-3d must be available via native binary or npx');
  const mcpCfg = getFormaMcpServerConfig();
  assert.strictEqual(mcpCfg.name, 'forma');
  assert.strictEqual(mcpCfg.transport, 'stdio');
  assert.deepStrictEqual([...mcpCfg.tools], ['eval', 'inspect', 'tx', 'export']);

  process.env.KONOHA_FORMA_DISABLE = '1';
  try {
    const disabled = getFormaStatus();
    assert.strictEqual(disabled.available, false);
    assert.strictEqual(disabled.mode, 'disabled');
  } finally {
    delete process.env.KONOHA_FORMA_DISABLE;
  }
  console.log('  ✓ Forma toolchain discovery, disable flag, and forma-mcp config verified');

  // Spec -> Forma-Pipe compiler (happy path + invalid input rejection)
  const compiled = compileSpecToFormaPipe(SAMPLE_SPEC);
  assert.strictEqual(compiled.partNames.length, 4);
  assert.ok(compiled.partNames[0].startsWith('p_box'), 'Reserved keyword "box" must be sanitized');
  assert.ok(compiled.script.includes('| cut('), 'CSG subtract must compile to Forma-Pipe cut()');
  assert.ok(compiled.script.includes('| bevel(vertical,'), 'Rounded box must compile with vertical bevel');
  assert.ok(compiled.script.includes('| mat('), 'Material attributes must compile to Forma-Pipe mat()');

  assert.throws(() => compileSpecToFormaPipe(null), /empty scene spec/i);
  assert.throws(() => compileSpecToFormaPipe({ nodes: [] }), /no geometry nodes/i);
  console.log('  ✓ Forma-Pipe compiler happy path and invalid-spec rejection verified');

  // Real Stage-1 forma-3d execution (GLB + zero-GPU studio PNG)
  const stageDir = path.join(TMP_ROOT, 'stage1');
  const buildRes = await buildBaseMeshWithForma(SAMPLE_SPEC, {
    stagingDir: stageDir,
    previewSize: 256
  });
  assert.strictEqual(buildRes.ok, true, `forma-3d build failed: ${buildRes.error || 'unknown'}`);
  assert.strictEqual(buildRes.engine, 'forma_3d');
  assert.ok(buildRes.glbPath && fs.existsSync(buildRes.glbPath), 'Stage-1 base.glb must exist');
  assert.ok(buildRes.previewPngPath && fs.existsSync(buildRes.previewPngPath), 'Stage-1 forma_preview.png must exist');
  assert.strictEqual(fs.readFileSync(buildRes.glbPath).subarray(0, 4).toString('ascii'), 'glTF');
  assert.strictEqual(fs.readFileSync(buildRes.previewPngPath).subarray(0, 4).toString('hex'), '89504e47');
  assert.strictEqual(buildRes.watertight, true, 'Forma strict output must be watertight');
  assert.strictEqual(buildRes.nonManifoldEdges, 0, 'Forma strict output must have 0 non-manifold edges');
  assert.ok(buildRes.vertexCount > 0 && buildRes.triangleCount > 0, 'Forma must report non-zero mesh counts');
  console.log(`  ✓ Live forma-3d eval produced watertight GLB (${buildRes.vertexCount} verts, ${buildRes.triangleCount} tris) + studio PNG`);

  // Failing case: invalid Forma-Pipe script returns explicit error (no hidden failure)
  const badDir = path.join(TMP_ROOT, 'bad-stage');
  const badRes = await buildBaseMeshWithForma({ forma_pipe: 'broken = @@@ invalid syntax' }, { stagingDir: badDir });
  assert.strictEqual(badRes.ok, false, 'Invalid Forma-Pipe must fail explicitly');
  assert.ok(typeof badRes.error === 'string' && badRes.error.length > 0, 'Failure must include non-empty error');
  console.log('  ✓ Invalid Forma-Pipe script fails explicitly with diagnostic error');

  // Preview stage uses Forma zero-GPU studio preview before Playwright
  const previewPath = await ensureStagingPreview(buildRes.glbPath, stageDir, {
    formaPreviewPath: buildRes.previewPngPath,
    formaScriptPath: buildRes.scriptPath
  });
  assert.strictEqual(previewPath, path.join(stageDir, 'preview.png'));
  assert.strictEqual(fs.readFileSync(previewPath).subarray(0, 4).toString('hex'), '89504e47');

  const directRenderPath = path.join(stageDir, 'direct_iso.png');
  const isoPreview = await renderPreviewWithForma(buildRes.scriptPath, directRenderPath, { view: 'iso', size: 256 });
  assert.strictEqual(isoPreview, directRenderPath);
  assert.strictEqual(fs.readFileSync(directRenderPath).subarray(0, 4).toString('hex'), '89504e47');
  console.log('  ✓ Zero-GPU Forma studio preview integration verified');

  // Doctor 3D reports headless Forma 3D without Blender rows
  const docStatus = get3DStatus();
  assert.strictEqual(docStatus.forma.available, true);
  assert.strictEqual('blender' in docStatus, false);
  assert.strictEqual('dcc_mcp' in docStatus, false);
  const docRows: Array<{ component: string; status: string; detail: string }> = [];
  check3DToolchain((component: string, st: string, detail: string) => {
    docRows.push({ component, status: st, detail });
  }, false);
  assert.strictEqual(docRows.length, 3, 'Doctor 3D must report 3 headless Forma rows (no Blender/DCC-MCP)');
  const genRow = docRows.find((r) => r.component === '3D Headless Forma Engine');
  assert.ok(genRow && genRow.detail.includes('forma-3d'), 'Doctor 3D engine row must report forma-3d');
  console.log('  ✓ Doctor 3D headless Forma reporting (zero Blender) verified');

  // End-to-end LangGraph: Headless Forma 3D construction & refinement (zero Blender)
  try {
    const events: Array<{ event?: string; geometry_engine?: string; refinement_backend?: string }> = [];
    const graphResult = await runYamanaka3DGraph(
      {
        job_id: `job_forma_headless_${Date.now()}`,
        prompt: 'Brass pedestal with glass orb',
        source_mode: 'dsl_direct',
        dsl: JSON.stringify(SAMPLE_SPEC),
        quality_preset: 'draft'
      },
      { configurable: { onAction: (ev: { event?: string; geometry_engine?: string; refinement_backend?: string }) => events.push(ev) } }
    );

    assert.strictEqual(graphResult.success, true, `Graph failed: ${graphResult.error_message || 'unknown'}`);
    assert.strictEqual(graphResult.geometry_engine, 'forma_3d', 'Stage 1 must execute with forma_3d');
    assert.strictEqual(graphResult.refinement_backend, 'forma_3d_headless', 'Refinement must finish with headless Forma 3D');
    assert.ok(events.some((e) => e.event === 'base_mesh_ready' && e.geometry_engine === 'forma_3d'));
    assert.ok(events.some((e) => e.event === 'forma_refinement_completed' && e.refinement_backend === 'forma_3d_headless'));
    console.log('  ✓ End-to-end headless Forma 3D LangGraph (zero Blender) verified');

    // Explicit fallback path when Forma is disabled (surfaces forma_stage_fallback)
    process.env.KONOHA_FORMA_DISABLE = '1';
    const fallbackEvents: Array<{ event?: string; reason?: string }> = [];
    const fallbackRes = await runYamanaka3DGraph(
      {
        job_id: `job_forma_fallback_${Date.now()}`,
        prompt: 'Fallback brass pedestal',
        source_mode: 'dsl_direct',
        dsl: JSON.stringify(SAMPLE_SPEC),
        quality_preset: 'draft'
      },
      { configurable: { onAction: (ev: { event?: string; reason?: string }) => fallbackEvents.push(ev) } }
    );
    assert.strictEqual(fallbackRes.success, true);
    assert.strictEqual(fallbackRes.geometry_engine, 'three_manifold_fallback');
    assert.strictEqual(fallbackRes.refinement_backend, 'forma_3d_three_fallback');
    assert.ok(typeof fallbackRes.forma_fallback_reason === 'string' && fallbackRes.forma_fallback_reason.includes('Disabled'));
    assert.ok(fallbackEvents.some((e) => e.event === 'forma_stage_fallback'));
    console.log('  ✓ Explicit Forma -> Three.js/Manifold headless fallback verified');
  } finally {
    delete process.env.KONOHA_FORMA_DISABLE;
  }

  // Unlocked Pure-Script 4-mode Creative Studio (2d_image, 2d_video, 3d_image, 3d_video)
  const { runYamanakaCreativeStudio } = require('../dist/src/workflow/yamanaka/workflows');
  const creativeRoot = path.join(TMP_ROOT, 'creative');

  const img2d = await runYamanakaCreativeStudio({
    prompt: 'Golden twilight Torii shrine above glowing cloud sea',
    output_type: '2d_image',
    art_style: 'makoto_shinkai',
    width: 640,
    height: 360,
    output_dir: creativeRoot
  });
  assert.strictEqual(img2d.success, true);
  assert.strictEqual(img2d.blender_used, false);
  assert.ok(img2d.svg_path && fs.existsSync(img2d.svg_path), '2d_image must emit SVG');
  assert.ok(img2d.image_path && fs.existsSync(img2d.image_path), '2d_image must emit PNG');
  assert.strictEqual(fs.readFileSync(img2d.image_path).subarray(0, 4).toString('hex'), '89504e47');

  const vid2d = await runYamanakaCreativeStudio({
    prompt: 'Cyberpunk rain neon skyline chase with falling embers',
    output_type: '2d_video',
    art_style: 'cyberpunk_noir',
    width: 320,
    height: 180,
    fps: 12,
    duration_sec: 2,
    output_dir: creativeRoot
  });
  assert.strictEqual(vid2d.blender_used, false);
  assert.ok(vid2d.image_path && fs.existsSync(vid2d.image_path), '2d_video must emit poster PNG');
  assert.ok(vid2d.storyboard_path && fs.existsSync(vid2d.storyboard_path), '2d_video must emit storyboard JSON');
  if (vid2d.video_path) assert.ok(fs.existsSync(vid2d.video_path), '2d_video MP4 must exist when ffmpeg available');

  const img3d = await runYamanakaCreativeStudio({
    prompt: 'Brass pedestal with glass orb',
    output_type: '3d_image',
    art_style: 'synthwave_vector',
    source_mode: 'dsl_direct',
    dsl: JSON.stringify(SAMPLE_SPEC),
    width: 320,
    height: 180,
    output_dir: creativeRoot
  });
  assert.strictEqual(img3d.success, true);
  assert.strictEqual(img3d.blender_used, false);
  assert.ok(img3d.image_path && fs.existsSync(img3d.image_path), '3d_image must emit PNG');
  assert.ok(img3d.glb_path && fs.existsSync(img3d.glb_path), '3d_image must emit GLB');

  const vid3d = await runYamanakaCreativeStudio({
    prompt: 'Brass pedestal orbital showcase',
    output_type: '3d_video',
    art_style: 'surrealist_dreamscape',
    source_mode: 'dsl_direct',
    dsl: JSON.stringify(SAMPLE_SPEC),
    width: 320,
    height: 180,
    fps: 12,
    duration_sec: 2,
    output_dir: creativeRoot
  });
  assert.strictEqual(vid3d.blender_used, false);
  assert.ok(vid3d.image_path && fs.existsSync(vid3d.image_path), '3d_video must emit PNG preview');
  assert.ok(vid3d.glb_path && fs.existsSync(vid3d.glb_path), '3d_video must emit GLB');
  if (vid3d.video_path) assert.ok(fs.existsSync(vid3d.video_path), '3d_video MP4 must exist when ffmpeg available');
  console.log('  ✓ Pure-script 4-mode Yamanaka Creative Studio (2d_image, 2d_video, 3d_image, 3d_video) verified');
}

const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

runTests()
  .then(() => {
    try { rmSyncWithRetry(TMP_ROOT, { recursive: true, force: true }); } catch { /* Windows temp cleanup best-effort */ }
    console.log('All test_yamanaka_forma_pipeline assertions passed cleanly!');
  })
  .catch((err) => {
    console.error(err);
    try { rmSyncWithRetry(TMP_ROOT, { recursive: true, force: true }); } catch { /* Windows temp cleanup best-effort */ }
    process.exit(1);
  });
