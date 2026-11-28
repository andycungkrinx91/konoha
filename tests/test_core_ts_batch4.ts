#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * tests/test_core_ts_batch4.js
 *
 * Behavioral and edge-case regression suite for Core TS Batch 4:
 * bridge/stream_usage, mcp/three_asset/raster_decoder, workflow/tokubetsu-scribe/chromium_utils,
 * vector_extension, rtk_installer, mcp_orphan_guard, bridge/tool_payload,
 * sqlite_driver, runtime_resolver, nine_router, bridge/gateway_router, and agent_file_safety.
 */

const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.resolve(__dirname, '..');

function make1x1Png(r, g, b, a) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    return Buffer.concat([len, Buffer.from(type, 'ascii'), data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = zlib.deflateSync(Buffer.from([0, r, g, b, a]));
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

async function checkStreamUsageAndToolPayload() {
  const su = require(path.join(ROOT, 'dist', 'src', 'bridge', 'stream_usage'));
  assert.strictEqual(su.supportsStreamUsage(null), false);
  assert.strictEqual(su.supportsStreamUsage({ provider: 'openai' }), true);
  assert.strictEqual(su.supportsStreamUsage({ provider: 'openai', supportsStreamUsage: false }), false);
  assert.strictEqual(su.supportsStreamUsage({ provider: 'custom' }, 'openai,custom'), true);
  assert.strictEqual(su.supportsStreamUsage({ provider: 'antigravity-extension' }), false);

  const tp = require(path.join(ROOT, 'dist', 'src', 'bridge', 'tool_payload'));
  assert.strictEqual(tp.resolveMaxToolOutputChars({ maxToolOutputChars: 1234 }), 1234);
  const deduped = tp.dedupeToolDefinitions([
    { function: { name: 'a' } },
    { function: {} },
    { function: { name: 'a' } },
    { function: { name: 'b' } }
  ]);
  assert.deepStrictEqual(deduped.map((t) => t.function.name), ['a', 'b']);

  const pretty = JSON.stringify({ data: 'x'.repeat(600), nested: { ok: true } }, null, 2);
  assert.strictEqual(tp.compactJsonOutput(pretty).changed, true);
  assert.strictEqual(tp.compactJsonOutput('{not json'.repeat(80)).changed, false);

  const capped = tp.capToolOutputs([
    { role: 'user', content: 'keep unchanged' },
    { role: 'tool', content: 'a'.repeat(1200) }
  ], { maxToolOutputChars: 500 });
  assert.strictEqual(capped[0].content, 'keep unchanged');
  assert.ok(capped[1].content.length <= 500 && capped._toolOutputStats.truncated === 1);
  assert.deepStrictEqual(tp.measurePayload(null), { toolsBytes: 0, messagesBytes: 0, systemBytes: 0, estimatedTokens: 0 });
}

async function checkRasterAndChromium(tmpRoot) {
  const { decodeRasterToPixels } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'raster_decoder'));
  await assert.rejects(() => decodeRasterToPixels(path.join(tmpRoot, 'missing.png')), /File not found/);
  const badPng = path.join(tmpRoot, 'bad.png');
  fs.writeFileSync(badPng, Buffer.from('not-png'));
  await assert.rejects(() => decodeRasterToPixels(badPng), /Invalid PNG/);

  const goodPng = path.join(tmpRoot, 'px.png');
  fs.writeFileSync(goodPng, make1x1Png(12, 34, 56, 255));
  const decoded = await decodeRasterToPixels(goodPng);
  assert.strictEqual(decoded.width, 1);
  assert.strictEqual(decoded.height, 1);
  assert.deepStrictEqual(Array.from(decoded.rgba), [12, 34, 56, 255]);

  const cu = require(path.join(ROOT, 'dist', 'src', 'workflow', 'tokubetsu-scribe', 'chromium_utils'));
  assert.strictEqual(cu.escapeHtml('<a & "b">\'c\''), '&lt;a &amp; &quot;b&quot;&gt;&#39;c&#39;');
  assert.strictEqual(cu.escapeHtml(null), '');
  const actions: string[] = [];
  await cu.setupOfflineInterception({
    async route(_pat, handler) {
      await handler({ request: () => ({ url: () => 'data:text/plain,ok' }), continue: async () => actions.push('continue'), abort: async () => actions.push('abort') });
      await handler({ request: () => ({ url: () => 'https://example.com' }), continue: async () => actions.push('continue'), abort: async () => actions.push('abort') });
    }
  });
  assert.deepStrictEqual(actions, ['continue', 'abort']);
}

function checkVectorRtkAndOrphan(tmpRoot) {
  const vec = require(path.join(ROOT, 'dist', 'src', 'vector_extension'));
  assert.strictEqual(vec.getPlatformTag('win32', 'amd64'), 'windows-x64');
  assert.deepStrictEqual(vec.getPlatformAssetInfo('darwin', 'arm64'), [`vector-macos-arm64-${vec.SQLITE_VECTOR_VERSION}.tar.gz`, 'vector.dylib']);
  assert.deepStrictEqual(vec.getPlatformAssetInfo('plan9', 'mips'), [null, null]);
  assert.strictEqual(vec.enableLoadExtensionSafe(null), false);
  let loadedArg = null;
  assert.strictEqual(vec.enableLoadExtensionSafe({ loadExtension: (x) => { loadedArg = x; } }), true);
  assert.strictEqual(loadedArg, '');

  const rtkInst = require(path.join(ROOT, 'dist', 'src', 'rtk_installer'));
  const prevSkip = process.env.KONOHA_SKIP_RTK_INSTALL;
  const prevPath = process.env.PATH;
  try {
    process.env.PATH = tmpRoot;
    process.env.KONOHA_SKIP_RTK_INSTALL = '1';
    assert.deepStrictEqual(rtkInst.ensureRtkInstalled(true), { ok: false, reason: 'skipped' });
    delete process.env.KONOHA_SKIP_RTK_INSTALL;
    const bin = path.join(tmpRoot, process.platform === 'win32' ? 'rtk.cmd' : 'rtk');
    fs.writeFileSync(bin, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    assert.strictEqual(rtkInst.isRtkInstalled(), true);
    assert.deepStrictEqual(rtkInst.ensureRtkInstalled(true), { ok: true, reason: 'already-installed' });
    assert.deepStrictEqual(rtkInst.refreshRtk(true), { ok: true, reason: 'already-installed' });
  } finally {
    if (prevSkip === undefined) delete process.env.KONOHA_SKIP_RTK_INSTALL;
    else process.env.KONOHA_SKIP_RTK_INSTALL = prevSkip;
    process.env.PATH = prevPath;
  }

  const guard = require(path.join(ROOT, 'dist', 'src', 'mcp_orphan_guard'));
  assert.strictEqual(guard.pidAlive(process.pid), true);
  assert.strictEqual(guard.pidAlive(-1), false);
  assert.strictEqual(guard.readPidFile(path.join(tmpRoot, 'missing.pid')), null);
  const pidFile = path.join(tmpRoot, 'good.pid');
  fs.writeFileSync(pidFile, '98765');
  assert.strictEqual(guard.readPidFile(pidFile), 98765);
}

async function checkSqliteRuntimeRouterGatewaySafety(tmpRoot) {
  const Database = require(path.join(ROOT, 'dist', 'src', 'sqlite_driver'));
  assert.strictEqual(Database.Database, Database);
  assert.strictEqual(typeof Database.normalizeRow, 'function');
  assert.throws(() => new Database(path.join(tmpRoot, 'nope.db'), { fileMustExist: true }), /unable to open database file/);
  const db = new Database(':memory:');
  try {
    assert.throws(() => db.loadExtension(''), TypeError);
    db.exec('CREATE TABLE t (k TEXT, b BLOB)');
    db.prepare('INSERT INTO t VALUES (@k, @b)').run({ k: 'a', b: new Uint8Array([1, 2]), extra: 'ignored' });
    const row = db.prepare('SELECT k, b FROM t').get();
    assert.strictEqual(row.k, 'a');
    assert.ok(Buffer.isBuffer(row.b));
  } finally {
    db.close();
  }

  const rr = require(path.join(ROOT, 'dist', 'src', 'runtime_resolver'));
  assert.deepStrictEqual(rr.parseNodeVersion('v24.2.1'), { major: 24, minor: 2, patch: 1 });
  assert.strictEqual(rr.parseNodeVersion('bad'), null);
  assert.strictEqual(rr.isNodeVersionCompatible('v22.0.0', 24, 0), false);
  assert.strictEqual(rr.isNodeVersionCompatible('v24.1.0', 24, 0), true);
  const envOut = rr.resolveCompatibleNodeEnv({ PATH: '/bin' });
  assert.ok(envOut.nodePath && envOut.env.KONOHA_NODE === envOut.nodePath);

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: '9router/test-model', owned_by: 'test' }, { id: '9router-test-model' }] }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const port = server.address().port;
    const nr = require(path.join(ROOT, 'dist', 'src', 'nine_router'));
    const discovered = await nr.discover9RouterModels({ port, host: '127.0.0.1' });
    assert.deepStrictEqual(discovered.map((m) => m.id), ['9router-test-model']);
    const gr = require(path.join(ROOT, 'dist', 'src', 'bridge', 'gateway_router'));
    const headers = gr.sanitizeForwardHeaders({ Authorization: 'secret', Cookie: 'x', 'X-Custom': ['a', 'b'], 'Accept-Encoding': 'gzip' });
    assert.deepStrictEqual(headers, { 'X-Custom': 'a, b' });
    const bigReq = new EventEmitter();
    bigReq.destroy = () => {};
    await assert.rejects(() => {
      const p = gr.readBody(bigReq, 4);
      bigReq.emit('data', Buffer.from('12345'));
      return p;
    }, /PAYLOAD_TOO_LARGE/);
    const mockBridgeServer = new Map([['custom', { bridgeConfig: { port } }]]);
    const resolved = await gr.resolveBridgeAndModel('custom-m', mockBridgeServer);
    assert.strictEqual(resolved.bridgeName, 'custom');
    assert.strictEqual(resolved.targetModel, 'm');
  } finally {
    await new Promise((r) => server.close(r));
  }

  const safety = require(path.join(ROOT, 'dist', 'src', 'agent_file_safety'));
  assert.strictEqual(safety.isReadOnlyAgent('genin'), true);
  assert.strictEqual(safety.isReadOnlyAgent({ name: 'custom', constraints: 'Strict read-only mode' }), true);
  assert.strictEqual(safety.isRouterAgent('sannin'), true);
  const customRule = path.join(tmpRoot, 'custom.md');
  fs.writeFileSync(customRule, '# User Custom Rule\nkeep me\n', 'utf8');
  const conflict = safety.writeManagedFileSafe(customRule, '# Overwrite\n', { silent: true });
  assert.strictEqual(conflict.status, 'conflict');
  assert.ok(fs.existsSync(`${customRule}.konoha-backup`) && fs.existsSync(`${customRule}.konoha-proposed`));
  const snaps = safety.snapshotNonKonohaRuleFiles([customRule]);
  fs.writeFileSync(customRule, '# Mutated externally\n', 'utf8');
  safety.restoreNonKonohaRuleFiles(snaps);
  assert.strictEqual(fs.readFileSync(customRule, 'utf8'), '# User Custom Rule\nkeep me\n');
}

async function run() {
  console.log('Running test_core_ts_batch4.js...');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-core-ts-b4-'));
  try {
    await checkStreamUsageAndToolPayload();
    await checkRasterAndChromium(tmpRoot);
    checkVectorRtkAndOrphan(tmpRoot);
    await checkSqliteRuntimeRouterGatewaySafety(tmpRoot);
    console.log('PASS test_core_ts_batch4 (all 12 modules & edge cases passed)');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
