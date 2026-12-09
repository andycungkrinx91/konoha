#!/usr/bin/env node
'use strict';

/**
 * tests/test_three_asset_core.ts
 *
 * Merged Yamanaka 3D Engine & Viewport Suite:
 * 1. Spec schema, Three.js r187 scene construction, binary GLB/JSON glTF round-trip,
 *    SVG extrusion, PNG heightfield relief, offline procedural vehicle generation,
 *    model router, native ESM loader/addon compatibility, and neutral palette guards.
 * 2. Headless WebGL/DOM shims, viewport projection, GLB generation, and /3d/maker
 *    Chromium CSP/blob + 4-View regression checks.
 */

require('./helpers/isolate_db.ts');

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const zlib: typeof import('node:zlib') = require('node:zlib');
const { chromium } = require('playwright');
const { ensureChromiumOrSkip, handleChromiumLaunchFailure } = require('./helpers/playwright_preflight.ts');
const { rmSyncWithRetry, tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const REPO_ROOT = path.resolve(__dirname, '..');
const { validateSceneSpec, createDefaultSceneSpec } = require('../dist/src/mcp/three_asset/spec_schema');
const { buildSceneFromSpec } = require('../dist/src/mcp/three_asset/scene_builder');
const { exportScene, validateGlbHeader } = require('../dist/src/mcp/three_asset/exporter');
const { generate3DAsset } = require('../dist/src/mcp/three_asset/index');
const { ensureHeadlessShim } = require('../dist/src/mcp/three_asset/headless_shim');
const { resolveChatTargets } = require('../dist/src/mcp/three_asset/model_router');
const depLoader = require('../dist/src/mcp/three_asset/dep_loader');
const { extractPalette } = require('../dist/src/mcp/three_asset/prompt_synthesizer');
const { PALETTE } = require('../dist/src/mcp/three_asset/part_library');

async function parseGlbBuffer(loader: { parse: Function }, buf: Buffer) {
  return new Promise<ReturnType<typeof JSON.parse>>((resolve, reject) => {
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    loader.parse(ab, '', (gltf: unknown) => resolve(gltf), (err: unknown) => reject(err));
  });
}

async function runEngineTests(): Promise<void> {
  const qaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-3d-test-'));
  console.log('Running three_asset_engine checks...');
  try {
    for (const arch of ['commerce', 'dashboard', 'portfolio', 'saas', 'landing', 'application']) {
      const spec = createDefaultSceneSpec(arch, `Test_${arch}`);
      assert.strictEqual(spec.archetype, arch);
      assert.ok(spec.nodes.length >= 2, `Archetype ${arch} should have at least 2 nodes`);
      const validated = validateSceneSpec(spec);
      assert.ok(Array.isArray(validated.nodes));
      assert.ok(validated.camera.fov >= 15 && validated.camera.fov <= 90);
      assert.ok(validated.lights.length >= 2);
    }

    const dashboardSpec = createDefaultSceneSpec('dashboard', 'LiveMetricsHub');
    const buildResult = await buildSceneFromSpec(dashboardSpec);
    assert.ok(buildResult.scene, 'Scene must be created');
    assert.ok(buildResult.triangleCount > 100, `Expected > 100 triangles, got ${buildResult.triangleCount}`);
    assert.strictEqual(buildResult.meshCount, dashboardSpec.nodes.length);

    const glbPath = path.join(qaDir, 'test_model.glb');
    const glbExport = await exportScene(buildResult.scene, glbPath, { format: 'glb' });
    assert.strictEqual(glbExport.format, 'glb');
    assert.ok(glbExport.bytes > 1000 && fs.existsSync(glbPath));
    const fileBuf = fs.readFileSync(glbPath);
    const header = validateGlbHeader(fileBuf);
    assert.strictEqual(header.magic, 'glTF');
    assert.strictEqual(header.version, 2);
    assert.strictEqual(header.length, fileBuf.byteLength);

    const gltfPath = path.join(qaDir, 'test_model.gltf');
    const gltfExport = await exportScene(buildResult.scene, gltfPath, { format: 'gltf' });
    assert.strictEqual(gltfExport.format, 'gltf');
    assert.ok(fs.existsSync(gltfPath));
    assert.strictEqual(JSON.parse(fs.readFileSync(gltfPath, 'utf8')).asset.version, '2.0');

    ensureHeadlessShim();
    const { GLTFLoader } = require('three/addons/loaders/GLTFLoader.js');
    const loader = new GLTFLoader();
    const loadedGlb = await parseGlbBuffer(loader, fileBuf);
    assert.ok(loadedGlb.scene, 'Loaded GLB must have a scene');
    let loadedMeshCount = 0;
    loadedGlb.scene.traverse((child: { isMesh?: boolean }) => {
      if (child.isMesh) loadedMeshCount += 1;
    });
    assert.strictEqual(loadedMeshCount, buildResult.meshCount, `Loaded mesh count ${loadedMeshCount} must match ${buildResult.meshCount}`);

    const orchResult = await generate3DAsset({
      name: 'CommerceRingHero',
      archetype: 'commerce',
      out_dir: path.join(qaDir, 'orchestrator_output'),
      format: 'glb'
    });
    assert.strictEqual(orchResult.success, true);
    assert.strictEqual(orchResult.format, 'glb');
    assert.strictEqual(orchResult.three_version, '0.187.0');
    assert.ok(orchResult.bytes > 0 && orchResult.triangles > 0 && fs.existsSync(orchResult.glb_path));

    const testSvgPath = path.join(qaDir, 'badge.svg');
    fs.writeFileSync(
      testSvgPath,
      '<svg width="200" height="200" viewBox="0 0 200 200"><polygon points="100,10 40,190 190,75 10,75 160,190" fill="#6366f1"/></svg>',
      'utf8'
    );
    const svgResult = await generate3DAsset({
      name: 'StarBadge3D',
      image_path: testSvgPath,
      color: '#38bdf8',
      depth: 0.35,
      out_dir: path.join(qaDir, 'svg_output'),
      format: 'glb'
    });
    assert.strictEqual(svgResult.success, true);
    assert.strictEqual(svgResult.source, 'svg_extrusion');
    assert.ok(svgResult.triangles > 0 && fs.existsSync(svgResult.glb_path));
    const svgGlbBuf = fs.readFileSync(svgResult.glb_path);
    const svgHeader = validateGlbHeader(svgGlbBuf);
    assert.strictEqual(svgHeader.magic, 'glTF');
    assert.strictEqual(svgHeader.version, 2);
    const loadedSvg = await parseGlbBuffer(loader, svgGlbBuf);
    assert.ok(loadedSvg.scene, 'Loaded SVG 3D asset must contain a scene');

    const testPngPath = path.join(qaDir, 'emblem.png');
    fs.writeFileSync(
      testPngPath,
      Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    );
    const pngResult = await generate3DAsset({
      name: 'EmblemRelief3D',
      image_path: testPngPath,
      color: '#818cf8',
      max_displacement: 0.45,
      out_dir: path.join(qaDir, 'png_output'),
      format: 'glb'
    });
    assert.strictEqual(pngResult.success, true);
    assert.strictEqual(pngResult.source, 'image_relief');
    assert.ok(pngResult.triangles > 0 && fs.existsSync(pngResult.glb_path));
    const pngHeader = validateGlbHeader(fs.readFileSync(pngResult.glb_path));
    assert.strictEqual(pngHeader.magic, 'glTF');
    assert.strictEqual(pngHeader.version, 2);

    const vehicleResult = await generate3DAsset({
      name: 'SajiraHauler3D',
      archetype: 'logistics',
      prompt: 'heavy electric semi truck for cargo logistics',
      color: '#059669',
      out_dir: path.join(qaDir, 'vehicle_output'),
      format: 'glb',
      force_regenerate: true,
      use_vision: false,
      offline: true,
      use_llm: false
    });
    assert.strictEqual(vehicleResult.success, true);
    assert.ok(
      ['procedural_default', 'procedural_fallback', 'prompt_dsl', 'prompt_synthesis', 'scaffolded_dsl', 'prompt', 'offline_procedural'].includes(vehicleResult.source),
      `Unexpected source ${vehicleResult.source}`
    );
    assert.ok(['logistics', 'game-vehicle', 'vehicle'].includes(vehicleResult.archetype), `Unexpected archetype ${vehicleResult.archetype}`);
    assert.ok(vehicleResult.triangles > 200, 'Must generate rich multi-mesh vehicle compound');
    assert.ok(vehicleResult.mesh_count >= 11, 'Must have at least 11 vehicle mesh components');
    assert.ok(fs.existsSync(vehicleResult.glb_path));
    assert.strictEqual(vehicleResult.tokens.input_tokens, 0);
    assert.strictEqual(vehicleResult.tokens.output_tokens, 0);
    assert.strictEqual(vehicleResult.tokens.total_tokens, 0);
    const vehicleHeader = validateGlbHeader(fs.readFileSync(vehicleResult.glb_path));
    assert.strictEqual(vehicleHeader.magic, 'glTF');
    assert.strictEqual(vehicleHeader.version, 2);

    assert.ok(Array.isArray(resolveChatTargets()), 'resolveChatTargets must return array');
    assert.ok(!fs.existsSync(path.join(__dirname, '../src/mcp/three_asset/local_reconstruction.js')), 'local_reconstruction must be deleted');

    const warnings: Array<{ code?: string; message?: string }> = [];
    const onWarning = (w: { code?: string; message?: string }) => warnings.push(w);
    process.on('warning', onWarning);
    try {
      const threeMod = depLoader.loadThree();
      assert.ok(threeMod && typeof threeMod.Scene === 'function' && typeof threeMod.Mesh === 'function');
      const cjsWarnings = warnings.filter((w) => w.code === 'THREE_CJS_DEPRECATED' || /require\("three"\)/.test(String(w.message || '')));
      assert.strictEqual(cjsWarnings.length, 0, 'loadThree must never emit THREE_CJS_DEPRECATED warning');
      const { GLTFExporter } = depLoader.loadAddon('exporters/GLTFExporter.js');
      assert.ok(GLTFExporter, 'loadAddon must resolve GLTFExporter without error');
      const roots = depLoader.candidateNodeModulesRoots();
      assert.ok(Array.isArray(roots) && roots.length > 0);
    } finally {
      process.removeListener('warning', onWarning);
    }

    for (const omitted of ['asset_path', 'output_path', 'primary_glb_path', 'preview_png_path', 'triangle_count', 'spec']) {
      assert.strictEqual((orchResult as Record<string, unknown>)[omitted], undefined, `Alias/inline field ${omitted} must be omitted`);
    }
    if (orchResult.preview_rendered === false) {
      assert.strictEqual(orchResult.preview_path, null, 'Failed preview render must return preview_path=null');
      assert.strictEqual(fs.existsSync(path.join(path.dirname(orchResult.glb_path), 'preview.png')), false);
    }
    const withSpecRes = await generate3DAsset({ name: 'SpecOptIn', archetype: 'saas', out_dir: path.join(qaDir, 'spec_opt_in'), format: 'glb', include_spec: true });
    assert.ok(withSpecRes.spec && withSpecRes.dsl, 'include_spec: true must include spec and dsl');

    assert.strictEqual(extractPalette('titanium rover chassis').primary, '#64748b');
    assert.strictEqual(extractPalette('glowing purple crystal').primary, '#9333ea');
    assert.strictEqual(PALETTE.P5, '#64748b');
    assert.strictEqual(PALETTE.P7, '#94a3b8');
    console.log('✓ All three_asset_engine checks passed');
  } finally {
    rmSyncWithRetry(qaDir, { recursive: true, force: true });
  }
}

function create1x1PngBuffer(): Buffer {
  const idat = zlib.deflateSync(Buffer.from([0, 56, 189, 248, 255]));
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const tag = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
    return Buffer.concat([len, tag, data, crc]);
  };
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

function createTexturedTriangleGlb(): Buffer {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const uvs = new Float32Array([0, 0, 1, 0, 0, 1]);
  const indices = new Uint16Array([0, 1, 2]);
  const pngBuf = create1x1PngBuffer();
  const headerBytes = 68;
  const rawBinLen = headerBytes + pngBuf.length;
  const paddedBinLen = Math.ceil(rawBinLen / 4) * 4;
  const binBuf = Buffer.alloc(paddedBinLen);
  Buffer.from(positions.buffer).copy(binBuf, 0);
  Buffer.from(uvs.buffer).copy(binBuf, 36);
  Buffer.from(indices.buffer).copy(binBuf, 60);
  pngBuf.copy(binBuf, headerBytes);
  const gltf = {
    asset: { version: '2.0', generator: 'konoha-regression-test' },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    textures: [{ source: 0 }], images: [{ bufferView: 3, mimeType: 'image/png' }],
    buffers: [{ byteLength: rawBinLen }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 },
      { buffer: 0, byteOffset: 36, byteLength: 24, target: 34962 },
      { buffer: 0, byteOffset: 60, byteLength: 6, target: 34963 },
      { buffer: 0, byteOffset: headerBytes, byteLength: pngBuf.length }
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' },
      { bufferView: 2, componentType: 5123, count: 3, type: 'SCALAR' }
    ]
  };
  const jsonRaw = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPadLen = Math.ceil(jsonRaw.length / 4) * 4;
  const jsonBuf = Buffer.alloc(jsonPadLen, 0x20);
  jsonRaw.copy(jsonBuf, 0);
  const totalLength = 12 + 8 + jsonPadLen + 8 + paddedBinLen;
  const glb = Buffer.alloc(totalLength);
  glb.writeUInt32LE(0x46546c67, 0);
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(totalLength, 8);
  glb.writeUInt32LE(jsonPadLen, 12);
  glb.writeUInt32LE(0x4e4f534a, 16);
  jsonBuf.copy(glb, 20);
  const binChunkOffset = 20 + jsonPadLen;
  glb.writeUInt32LE(paddedBinLen, binChunkOffset);
  glb.writeUInt32LE(0x004e4942, binChunkOffset + 4);
  binBuf.copy(glb, binChunkOffset + 8);
  return glb;
}

async function launchBrowser() {
  const baseArgs = ['--no-sandbox', '--disable-setuid-sandbox'];
  try {
    return await chromium.launch({
      headless: true,
      args: [...baseArgs, '--use-gl=angle', '--use-angle=gl', '--enable-webgl', '--ignore-gpu-blocklist']
    });
  } catch {
    return await chromium.launch({ headless: true, args: baseArgs });
  }
}

async function runMakerViewportRegressionChecks(): Promise<void> {
  const { UI_SECURITY_HEADERS } = require(path.join(REPO_ROOT, 'packages', 'adapters', 'dist', 'http', 'web', 'ui_security_headers.js'));
  const cspHeader = UI_SECURITY_HEADERS['Content-Security-Policy'] || '';
  assert.match(cspHeader, /\bconnect-src\s+[^;]*'self'[^;]*\bblob:/, 'CSP connect-src must allow self and blob: for GLTF embedded textures');
  assert.strictEqual(/\bconnect-src\s+[^;]*(?:\*|https?:)/.test(cspHeader), false, 'CSP connect-src must not open wildcards or external HTTP origins');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_3d_viewport_reg_'));
  const prevEnv = {
    KONOHA_AUTH_FILE: process.env.KONOHA_AUTH_FILE,
    KONOHA_DISABLE_RATE_LIMIT: process.env.KONOHA_DISABLE_RATE_LIMIT,
    KONOHA_DISABLE_TELEGRAM_POLLER: process.env.KONOHA_DISABLE_TELEGRAM_POLLER,
    KONOHA_BOOTSTRAP_PASSWORD: process.env.KONOHA_BOOTSTRAP_PASSWORD
  };
  process.env.KONOHA_AUTH_FILE = path.join(tempDir, 'web_auth.json');
  process.env.KONOHA_DISABLE_RATE_LIMIT = '1';
  process.env.KONOHA_DISABLE_TELEGRAM_POLLER = '1';
  process.env.KONOHA_BOOTSTRAP_PASSWORD = 'konohagakure';

  const { startWebServer } = require(path.join(REPO_ROOT, 'dist', 'src', 'web_server.js'));
  let srv: { url: string; stop: () => Promise<void> } | null = null;
  let browser: { close: () => Promise<void>; newContext: () => Promise<any> } | null = null;

  try {
    const startedSrv = await startWebServer({ port: 0, host: '127.0.0.1' });
    srv = startedSrv;
    const pageRes = await fetch(`${startedSrv.url}/3d/maker`);
    assert.strictEqual(pageRes.status, 200);
    assert.match(pageRes.headers.get('content-security-policy') || '', /\bconnect-src\s+[^;]*'self'[^;]*\bblob:/);
    assert.strictEqual((await fetch(`${startedSrv.url}/api/v1/3d/assets`)).status, 401);

    const glbBuffer = createTexturedTriangleGlb();
    const pngBuffer = create1x1PngBuffer();
    let launchedBrowser: { close: () => Promise<void>; newContext: () => Promise<any> };
    try {
      launchedBrowser = await launchBrowser();
      browser = launchedBrowser;
    } catch (err) {
      handleChromiumLaunchFailure(__filename, err);
      return;
    }

    const ctx = await launchedBrowser.newContext();
    const csrfData = await (await ctx.request.get(`${startedSrv.url}/api/v1/csrf`)).json();
    assert.strictEqual((await ctx.request.post(`${startedSrv.url}/api/v1/auth/setup-password`, {
      headers: { 'x-konoha-web-token': csrfData.token },
      data: { new_password: 'secure-shinobi-2026!', confirm_password: 'secure-shinobi-2026!' }
    })).ok(), true);
    assert.strictEqual((await ctx.request.post(`${startedSrv.url}/api/v1/auth/login`, {
      data: { password: 'secure-shinobi-2026!' }
    })).ok(), true);

    const page = await ctx.newPage();
    const pageErrors: string[] = [];
    const cspErrors: string[] = [];
    let crashed = false;
    let glbFetchCount = 0;
    page.on('crash', () => { crashed = true; });
    page.on('pageerror', (err: Error) => { pageErrors.push(err.message); });
    page.on('console', (msg: { type: () => string; text: () => string }) => {
      if (msg.type() === 'error' && /Content Security Policy|Couldn't load texture blob:/i.test(msg.text())) {
        cspErrors.push(msg.text());
      }
    });

    await page.route('**/api/v1/3d/assets?*', async (route: any) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          total: 1,
          assets: [{
            asset_id: 'asset_reg_triangle',
            display_name: 'Regression Triangle',
            domain_archetype: 'prop',
            triangle_count: 1,
            vertex_count: 3,
            is_watertight_manifold: true
          }]
        })
      });
    });
    await page.route('**/api/v1/3d/assets/asset_reg_triangle/download/preview*', async (route: any) => {
      await route.fulfill({ status: 200, contentType: 'image/png', body: pngBuffer });
    });
    await page.route('**/api/v1/3d/assets/asset_reg_triangle/download/glb*', async (route: any) => {
      glbFetchCount += 1;
      await route.fulfill({ status: 200, contentType: 'model/gltf-binary', body: glbBuffer });
    });

    await page.goto(`${startedSrv.url}/3d/maker`, { waitUntil: 'domcontentloaded' });
    await page.getByText('Regression Triangle').waitFor({ state: 'visible', timeout: 15000 });

    const toggle4View = page.getByTestId('viewport-toggle-4view').first();
    await toggle4View.click();
    await page.waitForTimeout(300);
    assert.strictEqual(await toggle4View.getAttribute('aria-pressed'), 'true', '4-View toggle must persist after click');
    await toggle4View.click();
    await page.waitForTimeout(200);
    assert.strictEqual(await toggle4View.getAttribute('aria-pressed'), 'false');

    await page.getByText('Regression Triangle').click();
    await page.getByRole('dialog').waitFor({ state: 'visible', timeout: 10000 });
    await page.waitForTimeout(3000);

    assert.strictEqual(crashed, false, 'Browser page must not crash when loading GLB in /3d/maker');
    assert.deepStrictEqual(pageErrors, [], `Unexpected pageerror(s): ${pageErrors.join(' | ')}`);
    assert.deepStrictEqual(cspErrors, [], `Unexpected CSP/texture error(s): ${cspErrors.join(' | ')}`);

    if ((await page.getByTestId('viewport-cpu-fallback').count()) === 0) {
      assert.ok(glbFetchCount >= 1 && glbFetchCount <= 2, `Expected 1-2 GLB fetches, got ${glbFetchCount}`);
    }
    console.log(`✓ /3d/maker bounded GLB fetch count (${glbFetchCount}), CSP blob: allowed, 4-View toggle persistent`);
  } finally {
    if (browser) await browser.close().catch((err: unknown) => { console.warn('Browser close warn:', err); });
    if (srv) await srv.stop().catch((err: unknown) => { console.warn('Server stop warn:', err); });
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    tryRmSyncWithRetry(tempDir, { label: '3d_viewport_reg' });
  }
}

async function runViewportTests(): Promise<void> {
  if (!(await ensureChromiumOrSkip(__filename))) return;

  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-viewport-test-'));
  try {
    ensureHeadlessShim();
    const shimHost = globalThis as Record<string, unknown>;
    assert.ok('self' in shimHost && shimHost.self && typeof shimHost.requestAnimationFrame === 'function' && shimHost.FileReader, 'Headless shims required');

    const THREE = depLoader.loadThree();
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 1000);
    camera.position.set(0, 5, 10);
    camera.lookAt(0, 0, 0);
    camera.aspect = 1024 / 768;
    camera.updateProjectionMatrix();
    assert.strictEqual(camera.aspect, 1024 / 768);
    assert.strictEqual(camera.projectionMatrix.elements.length, 16);

    const dirLight = new THREE.DirectionalLight(0xffffff, 1.0);
    dirLight.position.set(5, 10, 7.5);
    scene.add(dirLight);
    scene.add(new THREE.AmbientLight(0x404040, 0.8));
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial({ color: 0x00ff88, roughness: 0.4 })));
    assert.strictEqual(scene.children.length, 3);

    const assetResult = await generate3DAsset({
      name: 'ViewportTestArtifact',
      archetype: 'saas',
      target_polycount: 2400,
      out_dir: tmpOut,
      format: 'glb',
      force_regenerate: true,
      offline: true,
      use_llm: false
    });
    assert.strictEqual(assetResult.success, true);
    assert.ok(fs.existsSync(assetResult.glb_path));
    const headerCheck = validateGlbHeader(fs.readFileSync(assetResult.glb_path));
    assert.strictEqual(headerCheck.magic, 'glTF');
    assert.strictEqual(headerCheck.version, 2);
    assert.ok(assetResult.triangles > 0 && assetResult.mesh_count > 0);

    await runMakerViewportRegressionChecks();
    console.log('✓ All three_asset_viewport checks passed');
  } finally {
    tryRmSyncWithRetry(tmpOut, { label: 'three_asset_viewport' });
  }
}

async function main(): Promise<void> {
  console.log('Running test_three_asset_core.ts...');
  await runEngineTests();
  await runViewportTests();
  console.log('PASS test_three_asset_core');
}

main().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
