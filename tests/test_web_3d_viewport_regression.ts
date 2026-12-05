#!/usr/bin/env node
/**
 * Regression test: /3d/maker must load GLB assets once per viewport without an infinite
 * $effect reload loop, allow embedded GLB blob: texture fetches under CSP, and preserve
 * user 4-View toggles.
 */
'use strict';

require('./helpers/isolate_db.ts');

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const zlib: typeof import('node:zlib') = require('node:zlib');
const { chromium } = require('playwright');
const { ensureChromiumOrSkip, handleChromiumLaunchFailure } = require('./helpers/playwright_preflight.ts');

const REPO_ROOT = path.resolve(__dirname, '..');

interface StartedServer {
  url: string;
  stop: () => Promise<void>;
}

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

  const headerBytes = 36 + 24 + 8; // 68 bytes (4-byte aligned)
  const rawBinLen = headerBytes + pngBuf.length;
  const paddedBinLen = Math.ceil(rawBinLen / 4) * 4;
  const binBuf = Buffer.alloc(paddedBinLen);
  Buffer.from(positions.buffer).copy(binBuf, 0);
  Buffer.from(uvs.buffer).copy(binBuf, 36);
  Buffer.from(indices.buffer).copy(binBuf, 60);
  pngBuf.copy(binBuf, headerBytes);

  const gltf = {
    asset: { version: '2.0', generator: 'konoha-regression-test' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    textures: [{ source: 0 }],
    images: [{ bufferView: 3, mimeType: 'image/png' }],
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

async function run(): Promise<void> {
  if (!(await ensureChromiumOrSkip(__filename))) {
    return;
  }
  const { UI_SECURITY_HEADERS } = require(path.join(REPO_ROOT, 'packages', 'adapters', 'dist', 'http', 'web', 'ui_security_headers.js')) as {
    UI_SECURITY_HEADERS: Readonly<Record<string, string>>;
  };
  const cspHeader = UI_SECURITY_HEADERS['Content-Security-Policy'] || '';
  assert.match(cspHeader, /\bconnect-src\s+[^;]*'self'[^;]*\bblob:/, 'CSP connect-src must allow self and blob: for GLTF embedded textures');
  assert.equal(/\bconnect-src\s+[^;]*(?:\*|https?:)/.test(cspHeader), false, 'CSP connect-src must not open wildcards or external HTTP origins');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_3d_viewport_reg_'));
  const prevAuth = process.env.KONOHA_AUTH_FILE;
  const prevRate = process.env.KONOHA_DISABLE_RATE_LIMIT;
  const prevPoller = process.env.KONOHA_DISABLE_TELEGRAM_POLLER;
  const prevBootstrap = process.env.KONOHA_BOOTSTRAP_PASSWORD;

  process.env.KONOHA_AUTH_FILE = path.join(tempDir, 'web_auth.json');
  process.env.KONOHA_DISABLE_RATE_LIMIT = '1';
  process.env.KONOHA_DISABLE_TELEGRAM_POLLER = '1';
  process.env.KONOHA_BOOTSTRAP_PASSWORD = 'konohagakure';

  const { startWebServer } = require(path.join(REPO_ROOT, 'dist', 'src', 'web_server.js')) as {
    startWebServer: (options?: { port?: number; host?: string }) => Promise<StartedServer>;
  };

  let srv: StartedServer | null = null;
  let browser: any = null;

  try {
    srv = await startWebServer({ port: 0, host: '127.0.0.1' });

    const pageRes = await fetch(`${srv.url}/3d/maker`);
    assert.equal(pageRes.status, 200);
    const servedCsp = pageRes.headers.get('content-security-policy') || '';
    assert.match(servedCsp, /\bconnect-src\s+[^;]*'self'[^;]*\bblob:/);

    // Negative check: unauthenticated 3D assets API must reject with 401
    const unauthAssets = await fetch(`${srv.url}/api/v1/3d/assets`);
    assert.equal(unauthAssets.status, 401);

    const glbBuffer = createTexturedTriangleGlb();
    const pngBuffer = create1x1PngBuffer();

    try {
      browser = await launchBrowser();
    } catch (err) {
      handleChromiumLaunchFailure(__filename, err);
      return;
    }
    const ctx = await browser.newContext();
    const csrfRes = await ctx.request.get(`${srv.url}/api/v1/csrf`);
    const csrfData = await csrfRes.json();
    const setupRes = await ctx.request.post(`${srv.url}/api/v1/auth/setup-password`, {
      headers: { 'x-konoha-web-token': csrfData.token },
      data: { new_password: 'secure-shinobi-2026!', confirm_password: 'secure-shinobi-2026!' }
    });
    assert.equal(setupRes.ok(), true);
    const loginRes = await ctx.request.post(`${srv.url}/api/v1/auth/login`, {
      data: { password: 'secure-shinobi-2026!' }
    });
    assert.equal(loginRes.ok(), true);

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

    await page.goto(`${srv.url}/3d/maker`, { waitUntil: 'domcontentloaded' });
    await page.getByText('Regression Triangle').waitFor({ state: 'visible', timeout: 15000 });

    // Verify 4-View button toggle persists and is not immediately snapped back by $effect
    const toggle4View = page.getByTestId('viewport-toggle-4view').first();
    await toggle4View.click();
    await page.waitForTimeout(300);
    assert.equal(await toggle4View.getAttribute('aria-pressed'), 'true', '4-View toggle must persist after click');
    await toggle4View.click();
    await page.waitForTimeout(200);
    assert.equal(await toggle4View.getAttribute('aria-pressed'), 'false');

    // Select asset to mount GLB in inline and modal viewports and verify bounded single fetch
    await page.getByText('Regression Triangle').click();
    await page.getByRole('dialog').waitFor({ state: 'visible', timeout: 10000 });
    await page.waitForTimeout(3000);

    assert.equal(crashed, false, 'Browser page must not crash when loading GLB in /3d/maker');
    assert.deepEqual(pageErrors, [], `Unexpected pageerror(s): ${pageErrors.join(' | ')}`);
    assert.deepEqual(cspErrors, [], `Unexpected CSP/texture error(s): ${cspErrors.join(' | ')}`);

    const cpuFallbackCount = await page.getByTestId('viewport-cpu-fallback').count();
    if (cpuFallbackCount === 0) {
      assert.ok(glbFetchCount >= 1 && glbFetchCount <= 2, `Expected 1-2 GLB fetches (one per mounted viewport), got ${glbFetchCount}`);
    }

    console.log(`✅ test_web_3d_viewport_regression: bounded GLB fetch count (${glbFetchCount}), CSP blob: allowed, 4-View toggle persistent`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (srv) await srv.stop().catch(() => {});
    if (prevAuth === undefined) delete process.env.KONOHA_AUTH_FILE;
    else process.env.KONOHA_AUTH_FILE = prevAuth;
    if (prevRate === undefined) delete process.env.KONOHA_DISABLE_RATE_LIMIT;
    else process.env.KONOHA_DISABLE_RATE_LIMIT = prevRate;
    if (prevPoller === undefined) delete process.env.KONOHA_DISABLE_TELEGRAM_POLLER;
    else process.env.KONOHA_DISABLE_TELEGRAM_POLLER = prevPoller;
    if (prevBootstrap === undefined) delete process.env.KONOHA_BOOTSTRAP_PASSWORD;
    else process.env.KONOHA_BOOTSTRAP_PASSWORD = prevBootstrap;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

run().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
