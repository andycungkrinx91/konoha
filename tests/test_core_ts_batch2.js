#!/usr/bin/env node
'use strict';

/**
 * tests/test_core_ts_batch2.js
 *
 * Contract and edge-case regression suite for Core TS Batch 2 modules:
 * bridge handlers (proxy, models), bridge workspace, sidecar/rpc (+ rpc_http1),
 * yaml_utils, code_intel/lsp_client (+ lsp_framing), advisor_steering (+ drift),
 * and platform_utils (+ platform_fs_utils).
 */

const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const http2 = require('node:http2');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');

function makeResRecorder() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(name, val) {
      this.headers[String(name).toLowerCase()] = val;
    },
    writeHead(code) {
      this.statusCode = code;
    },
    end(raw) {
      this.body = raw || '';
    }
  };
}

async function checkBridgeProxyAndModels() {
  const { handleProxy } = require(path.join(ROOT, 'src', 'bridge', 'handlers', 'proxy'));
  const proxyRes = makeResRecorder();
  await handleProxy({}, {}, proxyRes);
  assert.strictEqual(proxyRes.statusCode, 404);
  assert.strictEqual(JSON.parse(proxyRes.body).error.type, 'not_found');

  const { handleModels } = require(path.join(ROOT, 'src', 'bridge', 'handlers', 'models'));
  const logs = [];
  const ctx = { outputChannel: { appendLine: (line) => logs.push(line) }, bridgeConfig: {} };

  const defaultRes = makeResRecorder();
  await handleModels(ctx, { headers: {} }, defaultRes);
  assert.strictEqual(defaultRes.statusCode, 200);
  const parsedDefault = JSON.parse(defaultRes.body);
  assert.strictEqual(parsedDefault.object, 'list');
  assert.ok(Array.isArray(parsedDefault.data) && parsedDefault.data.length > 0);
  assert.ok(parsedDefault.data.every((m) => m.id !== 'antigravity'), 'hidden models stay filtered');

  const emptyUrlRes = makeResRecorder();
  await handleModels({ ...ctx, bridgeConfig: { provider: 'openai-compatible', targetUrl: '' } }, { headers: {} }, emptyUrlRes);
  assert.deepStrictEqual(JSON.parse(emptyUrlRes.body), { object: 'list', data: [] });

  const deadServer = http.createServer();
  await new Promise((r) => deadServer.listen(0, '127.0.0.1', r));
  const deadPort = deadServer.address().port;
  await new Promise((r) => deadServer.close(r));

  const errRes = makeResRecorder();
  await handleModels(
    { ...ctx, bridgeConfig: { provider: 'openai', targetUrl: `http://127.0.0.1:${deadPort}`, apiKey: 'secret' } },
    { headers: {} },
    errRes
  );
  assert.strictEqual(errRes.statusCode, 200);
  assert.deepStrictEqual(JSON.parse(errRes.body), { object: 'list', data: [] });
  assert.ok(logs.some((l) => l.includes('Failed to fetch models')));
  console.log('  ok   bridge handlers/proxy and handlers/models');
}

function checkBridgeWorkspace() {
  const { resolveWorkspace } = require(path.join(ROOT, 'src', 'bridge', 'workspace'));
  const logs = [];
  const ctx = { outputChannel: { appendLine: (l) => logs.push(l) } };

  const fromBody = resolveWorkspace(ctx, [], { workspace_dir: 'C:\\repo\\konoha' }, { headers: { 'x-workspace-dir': '/ignored' } });
  assert.strictEqual(fromBody.workspaceDir, 'C:\\repo\\konoha');
  assert.strictEqual(fromBody.workspaceUri, 'file:///C:/repo/konoha');

  const fromHeader = resolveWorkspace(ctx, [], {}, { headers: { 'x-workspace-dir': '/tmp/ws' } });
  assert.strictEqual(fromHeader.workspaceDir, '/tmp/ws');
  assert.strictEqual(fromHeader.workspaceUri, 'file:////tmp/ws');

  const empty = resolveWorkspace(ctx, [{ role: 'user', content: 'hello' }], {}, { headers: {} });
  assert.deepStrictEqual(empty, { workspaceDir: null, workspaceUri: null });
  console.log('  ok   bridge/workspace resolves priority order safely');
}

async function checkBridgeSidecarRpc() {
  const { makeH2JsonCall, makeConnectRpcCallOnPort } = require(path.join(ROOT, 'src', 'bridge', 'sidecar', 'rpc'));

  const h2Server = http2.createServer((req, res) => {
    const chunks = [];
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (req.url.endsWith('/Fail')) {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end('boom');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, csrf: req.headers['x-codeium-csrf-token'], echo: payload }));
    });
  });
  await new Promise((r) => h2Server.listen(0, '127.0.0.1', r));
  const h2Port = h2Server.address().port;

  const http1Server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => {
      if (req.url === '/err') {
        res.writeHead(502);
        res.end('bad gateway');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ via: 'http1', body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
  });
  await new Promise((r) => http1Server.listen(0, '127.0.0.1', r));
  const h1Port = http1Server.address().port;

  try {
    const h2Res = await makeH2JsonCall(h2Port, 'tok-123', null, 'Ping', { msg: 'hi' }, 0, 2000);
    assert.deepStrictEqual(h2Res, { ok: true, csrf: 'tok-123', echo: { msg: 'hi' } });
    await assert.rejects(() => makeH2JsonCall(h2Port, 'tok', null, 'Fail', {}, 0, 2000), /HTTP 500: boom/);

    const h1Res = await makeConnectRpcCallOnPort(h1Port, 'tok-456', null, '/ok', '{"ping":1}');
    assert.deepStrictEqual(h1Res, { via: 'http1', body: { ping: 1 } });
    await assert.rejects(() => makeConnectRpcCallOnPort(h1Port, 'tok', null, '/err', '{}'), /HTTP 502: bad gateway/);
  } finally {
    h2Server.close();
    http1Server.close();
  }
  console.log('  ok   bridge/sidecar/rpc h2c and http1 fallbacks');
}

function checkYamlUtils() {
  const srcYaml = require(path.join(ROOT, 'src', 'yaml_utils'));
  const binYaml = require(path.join(ROOT, 'bin', 'lib', 'yaml_utils'));
  const sample = '- name: kage\n  skills:\n    - lead\n    - follow\n  notes: |\n    line1\n    line2\n';
  assert.deepStrictEqual(srcYaml.parseYaml(sample), binYaml.parseYaml(sample));
  assert.strictEqual(srcYaml.parseYaml(''), null);
  assert.strictEqual(srcYaml.stringifyYaml(''), '""');
  assert.strictEqual(srcYaml.stringifyYaml({ a: 1, b: [true, 'x:y'] }), binYaml.stringifyYaml({ a: 1, b: [true, 'x:y'] }));
  console.log('  ok   src/yaml_utils matches bin/lib/yaml_utils');
}

async function checkLspClientAndAdvisor(tmpRoot) {
  const { LspClient, _encodeJsonRpc, _safeUriToRelPath } = require(path.join(ROOT, 'src', 'code_intel', 'lsp_client'));
  const frame = _encodeJsonRpc({ jsonrpc: '2.0', id: 1 }).toString('utf8');
  assert.ok(frame.startsWith('Content-Length: ') && frame.includes('\r\n\r\n'));
  assert.strictEqual(_safeUriToRelPath(pathToFileURL(path.join(ROOT, 'src', 'db.js')).href, ROOT), 'src/db.js');
  assert.strictEqual(_safeUriToRelPath(pathToFileURL(path.resolve(ROOT, '..')).href, ROOT), null);
  assert.strictEqual(_safeUriToRelPath('https://example.com', ROOT), null);

  const missingCmd = new LspClient({ command: '' });
  await assert.rejects(() => missingCmd.start(), /LSP_COMMAND_REQUIRED/);
  await assert.rejects(() => missingCmd.request('hover', {}), /LSP_NOT_RUNNING/);
  missingCmd.forceKillSync();
  await assert.rejects(() => missingCmd.start(), /LSP_CLIENT_CLOSED/);

  const steering = require(path.join(ROOT, 'src', 'workflow', 'kage-reviewer', 'advisor_steering'));
  const driftViolations = steering.checkPlanTodoGoalDrift({
    agent: 'anbu',
    goal: 'avoid leftpad in this project',
    plan: 'avoid webpack',
    summary: 'installed leftpad and used webpack today'
  });
  assert.strictEqual(driftViolations.length, 2);

  const steerCall = steering.buildClientSteerCall({ client: 'bash-fallback', targetAgent: 'anbu', directive: 'fix\nbad\x07chars' });
  assert.strictEqual(steerCall.transport, 'cli_steer');
  assert.ok(!steerCall.command.includes('\x07'));

  const taskDir = path.join(tmpRoot, 'advisor-task');
  const first = steering.enqueueAdvisorSteer({ taskDir, targetAgent: 'anbu', directive: 'Stay on task' });
  const dup = steering.enqueueAdvisorSteer({ taskDir, targetAgent: 'anbu', directive: 'Stay on task' });
  assert.strictEqual(dup.id, first.id);
  const consumed = steering.consumeAdvisorSteerContext(taskDir, 'anbu');
  assert.strictEqual(consumed.pending.length, 1);
  assert.strictEqual(steering.peekPendingAdvisorSteers(taskDir, 'anbu').length, 0);
  console.log('  ok   code_intel/lsp_client and workflow/kage-reviewer/advisor_steering');
}

async function checkPlatformUtils(tmpRoot) {
  const platform = require(path.join(ROOT, 'src', 'platform_utils'));
  const fsUtils = require(path.join(ROOT, 'src', 'platform_fs_utils'));
  assert.strictEqual(platform.fileExists, fsUtils.fileExists);
  assert.strictEqual(platform.stripWinExtendedPrefix('\\\\?\\UNC\\srv\\share\\f.txt'), '\\\\srv\\share\\f.txt');
  assert.strictEqual(platform.stripWinExtendedPrefix('//?/C:/repo'), 'C:/repo');
  assert.strictEqual(platform.uriToPath(null), null);
  assert.strictEqual(platform.uriToPath('file:///tmp/hello%20world/a.js'), path.normalize('/tmp/hello world/a.js'));
  assert.deepStrictEqual(platform.normalizeCommand(['node', '-v']), { executable: 'node', prefixArgs: ['-v'] });
  assert.deepStrictEqual(platform.normalizeCommand({ executable: 'uv', prefixArgs: ['run'] }), { executable: 'uv', prefixArgs: ['run'] });
  assert.deepStrictEqual(platform.normalizeCommand('"C:\\Program Files\\node.exe" --version'), {
    executable: 'C:\\Program Files\\node.exe',
    prefixArgs: ['--version']
  });
  assert.strictEqual(platform.normalizeCommand(null).executable, null);

  const probeFile = path.join(tmpRoot, 'cached.txt');
  assert.strictEqual(platform.fileExistsCached(probeFile, 5000), false);
  fs.writeFileSync(probeFile, 'ok');
  assert.strictEqual(platform.fileExistsCached(probeFile, 5000), false, 'cache holds negative result until cleared');
  platform.clearFileStatCache();
  assert.strictEqual(platform.fileExistsCached(probeFile, 5000), true);

  assert.strictEqual(await platform.checkPortActive(0), false);
  const server = net.createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    assert.strictEqual(await platform.checkPortActive(server.address().port), true);
  } finally {
    server.close();
  }
  console.log('  ok   platform_utils and platform_fs_utils');
}

async function main() {
  console.log('Running test_core_ts_batch2.js...');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-batch2-'));
  try {
    await checkBridgeProxyAndModels();
    checkBridgeWorkspace();
    await checkBridgeSidecarRpc();
    checkYamlUtils();
    await checkLspClientAndAdvisor(tmpRoot);
    await checkPlatformUtils(tmpRoot);
    console.log('\nPASS test_core_ts_batch2 (all 6 check groups passed)');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
