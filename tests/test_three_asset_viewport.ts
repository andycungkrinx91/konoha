#!/usr/bin/env node
'use strict';

/**
 * tests/test_three_asset_viewport.js
 *
 * Viewport, headless canvas, and render pipeline test suite for Yamanaka 3D:
 * - Initializes headless WebGL / DOM shim environment
 * - Validates Scene, PerspectiveCamera, and DirectionalLight setups
 * - Exercises offscreen canvas resize, aspect ratio recalculation, and viewport bounds
 * - Verifies procedural GLB asset generation and preview generation
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const { chromium } = require('playwright');
const { ensureChromiumOrSkip, handleChromiumLaunchFailure } = require('./helpers/playwright_preflight.ts');
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

require('./helpers/isolate_db.ts');

const { ensureHeadlessShim } = require('../dist/src/mcp/three_asset/headless_shim');
const { generate3DAsset } = require('../dist/src/mcp/three_asset/index');
const { validateGlbHeader } = require('../dist/src/mcp/three_asset/exporter');
const { loadThree } = require('../dist/src/mcp/three_asset/dep_loader');

const REPO_ROOT = path.resolve(__dirname, '..');
const TMP_OUTPUT_DIR = path.join(os.tmpdir(), `konoha-viewport-test-${Date.now()}`);

function cleanup() {
  tryRmSyncWithRetry(TMP_OUTPUT_DIR, { label: 'three_asset_viewport' });
}

process.on('exit', cleanup);

function create1x1PngBuffer(): Buffer {
  const rawRow = Buffer.from([0, 56, 189, 248, 255]);
  const idat = zlib.deflateSync(rawRow);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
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
    const servedCsp = pageRes.headers.get('content-security-policy') || '';
    assert.match(servedCsp, /\bconnect-src\s+[^;]*'self'[^;]*\bblob:/);

    const unauthAssets = await fetch(`${startedSrv.url}/api/v1/3d/assets`);
    assert.strictEqual(unauthAssets.status, 401);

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
    const csrfRes = await ctx.request.get(`${startedSrv.url}/api/v1/csrf`);
    const csrfData = await csrfRes.json();
    const setupRes = await ctx.request.post(`${startedSrv.url}/api/v1/auth/setup-password`, {
      headers: { 'x-konoha-web-token': csrfData.token },
      data: { new_password: 'secure-shinobi-2026!', confirm_password: 'secure-shinobi-2026!' }
    });
    assert.strictEqual(setupRes.ok(), true);
    const loginRes = await ctx.request.post(`${startedSrv.url}/api/v1/auth/login`, {
      data: { password: 'secure-shinobi-2026!' }
    });
    assert.strictEqual(loginRes.ok(), true);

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

    const cpuFallbackCount = await page.getByTestId('viewport-cpu-fallback').count();
    if (cpuFallbackCount === 0) {
      assert.ok(glbFetchCount >= 1 && glbFetchCount <= 2, `Expected 1-2 GLB fetches, got ${glbFetchCount}`);
    }
    console.log(`  ✓ /3d/maker bounded GLB fetch count (${glbFetchCount}), CSP blob: allowed, 4-View toggle persistent`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (srv) await srv.stop().catch(() => {});
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    tryRmSyncWithRetry(tempDir, { label: '3d_viewport_reg' });
  }
}

async function runViewportTests() {
  if (!(await ensureChromiumOrSkip(__filename))) {
    return;
  }
  fs.mkdirSync(TMP_OUTPUT_DIR, { recursive: true });
  console.log('Running test_three_asset_viewport.js...\n');

  // Verify headless shim initialization
  console.log('Testing headless WebGL and DOM shim initialization...');
  ensureHeadlessShim();

  assert.ok(globalThis.self, 'globalThis.self must be defined after ensureHeadlessShim');
  assert.ok(globalThis.requestAnimationFrame, 'requestAnimationFrame must be defined');
  assert.ok(globalThis.FileReader, 'FileReader must be defined for GLTFExporter');
  console.log('  ✓ Headless Three.js runtime shims established');

  // Viewport resize and aspect ratio validation
  console.log('Testing viewport resize and perspective matrix projection...');
  const THREE = loadThree();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 1000);
  camera.position.set(0, 5, 10);
  camera.lookAt(0, 0, 0);

  // Resize viewport to 1024x768
  const width = 1024;
  const height = 768;
  camera.aspect = width / height;
  camera.updateProjectionMatrix();

  assert.strictEqual(camera.aspect, 1024 / 768, 'Camera aspect ratio should match viewport dimensions');
  assert.ok(camera.projectionMatrix.elements.length === 16, 'Projection matrix should have 16 elements');

  // Add lighting and geometry
  const dirLight = new THREE.DirectionalLight(0xffffff, 1.0);
  dirLight.position.set(5, 10, 7.5);
  scene.add(dirLight);

  const ambientLight = new THREE.AmbientLight(0x404040, 0.8);
  scene.add(ambientLight);

  const geometry = new THREE.BoxGeometry(2, 2, 2);
  const material = new THREE.MeshStandardMaterial({ color: 0x00ff88, roughness: 0.4 });
  const cube = new THREE.Mesh(geometry, material);
  scene.add(cube);

  assert.strictEqual(scene.children.length, 3, 'Scene must contain two lights and one mesh');
  console.log('  ✓ Viewport scene, lighting, and camera projection verified');

  // Verify procedural asset generation through generate3DAsset
  console.log('Testing generate3DAsset end-to-end synthesis with preview...');
  const assetResult = await generate3DAsset({
    name: 'ViewportTestArtifact',
    archetype: 'saas',
    target_polycount: 2400,
    out_dir: TMP_OUTPUT_DIR,
    format: 'glb',
    force_regenerate: true,
    offline: true,
    use_llm: false
  });

  assert.ok(assetResult, 'Result object must be returned');
  assert.strictEqual(assetResult.success, true, 'Asset generation must succeed');
  assert.ok(fs.existsSync(assetResult.glb_path), 'GLB file must exist on disk');

  const glbBuf = fs.readFileSync(assetResult.glb_path);
  const headerCheck = validateGlbHeader(glbBuf);
  assert.strictEqual(headerCheck.magic, 'glTF');
  assert.strictEqual(headerCheck.version, 2);
  assert.ok(assetResult.triangles > 0, 'Triangle count should be greater than zero');
  assert.ok(assetResult.mesh_count > 0, 'Mesh count should be greater than zero');
  console.log(`  ✓ Procedural asset generated (${assetResult.triangles} triangles, ${assetResult.mesh_count} meshes)`);

  await runMakerViewportRegressionChecks();

  console.log('\n====================================================');
  console.log('✔ All 3D viewport and canvas render tests passed cleanly!');
  console.log('====================================================');
}

runViewportTests().catch(err => {
  console.error('Test failed:', err);
  process.exit(1);
});
