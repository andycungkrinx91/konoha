#!/usr/bin/env node
'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_audit_remed_'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;
process.env.KONOHA_HOME = path.join(tmpHome, '.konoha');
process.env.KONOHA_DB_PATH = path.join(tmpHome, 'audit.db');
require('./helpers/isolate_db.ts');

const db = require('../dist/src/db');
const dbRecovery = require('@konoha/kernel').dbRecovery;
const dbBridges = require('@konoha/kernel').dbBridges;
const vault = require('../dist/src/crypto_vault');
const tgConfig = require('../dist/src/telegram/config');
const tgPoller = require('../dist/src/telegram/poller');
const webhookManager = require('@konoha/kernel').webhookManager;
const coreController = require('../dist/src/web/controllers/core_controller');
const csrfHealth = require('../dist/src/web/controllers/csrf_health');
const staticFiles = require('../dist/src/web/static_files');
const { parseBody } = require('../dist/src/web/controllers/common');
const { BodyParseError, sendSafeError } = require('../dist/src/web/controllers/safety');
const gatewayAdapters = require('../dist/src/bridge/gateway_adapters');
const { forwardWithRetry } = require('../dist/src/bridge/request_retry');
const bridgeServer = require('../dist/src/bridge/server');
const { reviewNode } = require('../dist/src/mcp/langgraph/nodes/review');
const { executeNode } = require('../dist/src/mcp/langgraph/nodes/execute');
const { handleRequest } = require('../dist/src/mcp/protocol');
const { validateSchemaValue } = require('../dist/src/mcp/arg_validation');
const router = require('../dist/src/file_tools_router');
const { LspManager } = require('../dist/src/code_intel/lsp_manager');
const Database = require('@konoha/kernel').SqliteDatabase;
const { KonohaCheckpointSaver } = require('../dist/src/langgraph_checkpointer');

function createMockRes() {
  const res = new EventEmitter();
  res.headersSent = false;
  res.writableEnded = false;
  res.statusCode = 200;
  res.headers = {};
  res.chunks = [];
  res.setHeader = (k, v) => { res.headers[String(k).toLowerCase()] = v; };
  res.writeHead = (code, hdrs = {}) => {
    res.statusCode = code;
    res.headersSent = true;
    for (const [k, v] of Object.entries(hdrs)) res.setHeader(k, v);
  };
  res.write = (chunk) => {
    res.headersSent = true;
    res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    return true;
  };
  res.end = (chunk) => {
    if (chunk !== undefined && chunk !== null) res.write(chunk);
    res.headersSent = true;
    res.writableEnded = true;
    res.emit('finish');
  };
  res.bodyText = () => Buffer.concat(res.chunks).toString('utf8');
  return res;
}

function createMockReq(method: string, url: string, body: string | Buffer | null = null, headers: Record<string, string> = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host: '127.0.0.1:4100', ...headers };
  req.socket = { remoteAddress: '127.0.0.1' };
  req.destroy = () => {
    req.destroyed = true;
    req.emit('close');
  };
  process.nextTick(() => {
    if (body !== null && body !== undefined) {
      req.emit('data', Buffer.isBuffer(body) ? body : Buffer.from(String(body)));
    }
    req.emit('end');
  });
  return req;
}

function listenServer(server): Promise<number> {
  return new Promise<number>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function closeServer(server): Promise<void> {
  return new Promise<void>((resolve) => server.close(() => resolve()));
}

interface HttpResp {
  status: number | undefined;
  headers: Record<string, unknown>;
  body: string;
}

function httpRequest(port: number, method: string, reqPath: string, body: string = '', extraHeaders: Record<string, string> = {}): Promise<HttpResp> {
  return new Promise<HttpResp>((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        ...extraHeaders
      }
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function testGatewayAnthropicAndGemini() {
  const upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (raw.includes('trigger-html-error')) {
          res.writeHead(502, { 'content-type': 'text/html' });
          res.end('<html>Bad Gateway From Upstream</html>');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'cmpl-1', choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 3 } }));
        return;
      }
      if (req.url && req.url.startsWith('/v1beta/models/')) {
        assert.strictEqual(req.headers['authorization'], 'Bearer gem-secret');
        assert.strictEqual(req.headers['cookie'], undefined);
        assert.strictEqual(req.headers['x-api-key'], undefined);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ modelVersion: 'gemini-2.5-pro', candidates: [{ content: { parts: [{ text: 'gem' }] } }] }));
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
  });
  const upstreamPort = await listenServer(upstream);
  const activeBridges = new Map([
    ['mock', { bridgeConfig: { port: upstreamPort, provider: 'openai', apiKey: 'gem-secret' } }]
  ]);

  const gateway = http.createServer((req, res) => {
    const reqUrl = req.url || '';
    if (reqUrl.startsWith('/v1/messages')) {
      void gatewayAdapters.handleAnthropicMessages(activeBridges, req, res);
    } else if (reqUrl.startsWith('/empty-bridges')) {
      req.url = reqUrl.slice('/empty-bridges'.length);
      void gatewayAdapters.handleGeminiRequest(new Map(), req, res);
    } else {
      void gatewayAdapters.handleGeminiRequest(activeBridges, req, res);
    }
  });
  const gwPort = await listenServer(gateway);
  try {
    const sseHtmlErr = await httpRequest(gwPort, 'POST', '/v1/messages', JSON.stringify({
      model: 'mock-gpt4',
      stream: true,
      messages: [{ role: 'user', content: 'trigger-html-error' }]
    }));
    assert.strictEqual(sseHtmlErr.status, 502);
    assert.ok(sseHtmlErr.body.includes('event: error'), 'C1: upstream HTML error must emit SSE error event');
    assert.ok(sseHtmlErr.body.includes('Bad Gateway From Upstream'));

    const nonStreamOk = await httpRequest(gwPort, 'POST', '/v1/messages', JSON.stringify({
      model: 'mock-gpt4',
      stream: false,
      messages: [{ role: 'user', content: 'hello' }]
    }));
    assert.strictEqual(nonStreamOk.status, 200);
    assert.strictEqual(JSON.parse(nonStreamOk.body).content[0].text, 'ok');

    const gemOk = await httpRequest(
      gwPort,
      'POST',
      '/v1beta/models/mock-gemini-2.5-pro:generateContent',
      JSON.stringify({ contents: [] }),
      { cookie: 'session=abc', 'x-api-key': 'client-key' }
    );
    assert.strictEqual(gemOk.status, 200);
    const gemMissing = await httpRequest(gwPort, 'POST', '/empty-bridges/v1beta/models/unknown-model:generateContent', JSON.stringify({ contents: [] }));
    assert.strictEqual(gemMissing.status, 404);
    const gemBadPath = await httpRequest(gwPort, 'POST', '/v1beta/invalid', '{}');
    assert.strictEqual(gemBadPath.status, 400);
  } finally {
    require('../dist/src/bridge/gateway_router').httpAgent.destroy();
    await closeServer(gateway);
    await closeServer(upstream);
  }
}

async function testVaultAndSecretPreservation() {
  const vaultChildHome = path.join(tmpHome, 'vault_tamper');
  const konohaDir = path.join(vaultChildHome, '.konoha');
  fs.mkdirSync(konohaDir, { recursive: true });
  const keyFile = path.join(konohaDir, '.vault_key');
  fs.writeFileSync(keyFile, 'corrupted-key-material', 'utf8');
  const childEnv: NodeJS.ProcessEnv = { ...process.env, HOME: vaultChildHome, KONOHA_HOME: konohaDir, KONOHA_DB_PATH: path.join(konohaDir, 'konoha.db') };
  delete childEnv.KONOHA_MASTER_KEY;
  assert.throws(() => {
    execFileSync(process.execPath, ['-e', `require(${JSON.stringify(path.resolve(__dirname, '@konoha/kernel'))}).getVaultKey()`], {
      env: childEnv,
      stdio: 'pipe'
    });
  }, 'C4: invalid .vault_key must throw instead of overwriting');
  assert.strictEqual(fs.readFileSync(keyFile, 'utf8'), 'corrupted-key-material', 'C4: corrupted key file must remain intact');

  assert.throws(() => vault.decryptSecret('enc:v1:incomplete'), /corrupt|malformed|invalid|Secret/i);

  const savedTg = tgConfig.saveTelegramConfig({
    enabled: 1,
    mode: 'two_way',
    bot_token: '123456:real-telegram-secret',
    chat_id: '998877',
    webhook_secret: 'whsec-initial'
  });
  assert.strictEqual(savedTg.bot_token, '123456:real-telegram-secret');
  const toggledTg = tgConfig.saveTelegramConfig({ enabled: 0, bot_token: '123456:r...' });
  assert.strictEqual(toggledTg.enabled, 0);
  assert.strictEqual(toggledTg.bot_token, '123456:real-telegram-secret', 'C4: partial/masked update must preserve bot_token');
  assert.strictEqual(toggledTg.webhook_secret, 'whsec-initial', 'C4: partial update must preserve webhook_secret');

  const wh = webhookManager.createWebhook({ name: 'test-hook', url: 'https://example.com/hook', auth_type: 'bearer', auth_token: 'tok-secret-1' });
  const whPatched = webhookManager.updateWebhook(wh.id, { enabled: false });
  assert.strictEqual(whPatched.auth_token, 'tok-secret-1', 'C4: partial webhook update must preserve encrypted auth_token');
  webhookManager.deleteWebhook(wh.id);
}

function testDbBackupAndRollbackSafety() {
  const existingBackup = path.join(tmpHome, 'existing.backup.db');
  fs.writeFileSync(existingBackup, 'ORIGINAL_BACKUP_SENTINEL', 'utf8');
  assert.throws(() => db.backupDatabase(existingBackup, path.join(tmpHome, 'missing_source.db'), true));
  assert.strictEqual(fs.readFileSync(existingBackup, 'utf8'), 'ORIGINAL_BACKUP_SENTINEL', 'C5: failed backup must not clobber existing target');

  const rollbackDir = path.join(tmpHome, 'rollback_test');
  fs.mkdirSync(rollbackDir, { recursive: true });
  const targetDb = path.join(rollbackDir, 'target.db');
  const stagedDb = path.join(rollbackDir, 'staged.db');
  const c1 = new Database(targetDb);
  c1.exec("CREATE TABLE keep(v TEXT); INSERT INTO keep VALUES ('safe');");
  c1.close();
  const c2 = new Database(stagedDb);
  c2.exec("CREATE TABLE keep(v TEXT); INSERT INTO keep VALUES ('staged');");
  c2.close();
  assert.throws(
    () => dbRecovery.restoreDatabase({
      dbPath: targetDb,
      backupPath: stagedDb,
      targetPath: targetDb,
      force: true,
      _simulateAtomicFailure: true
    }),
    /original database preserved/
  );
  const verify = new Database(targetDb);
  const row = verify.prepare('SELECT v FROM keep').get();
  verify.close();
  assert.strictEqual(row.v, 'safe', 'C5: rollback must restore original database after failure');
}

async function testWebBodiesStaticHealthAndBridges() {
  await assert.rejects(
    () => parseBody(createMockReq('POST', '/x', '{bad-json')),
    (err) => err instanceof BodyParseError && err.statusCode === 400
  );

  const oversizedRes = createMockRes();
  const oversizedReq = createMockReq('POST', '/x', 'x'.repeat(64));
  oversizedReq._res = oversizedRes;
  let caughtErr: unknown = null;
  try {
    await parseBody(oversizedReq, oversizedRes, 16);
  } catch (err) {
    caughtErr = err;
  }
  assert.ok(caughtErr instanceof BodyParseError && (caughtErr as { statusCode?: number }).statusCode === 413);
  assert.strictEqual(oversizedRes.statusCode, 413);
  assert.doesNotThrow(() => sendSafeError(oversizedRes, caughtErr, 'test#413'));

  const abortedReq = new EventEmitter();
  abortedReq.headers = {};
  abortedReq.destroy = () => {};
  process.nextTick(() => abortedReq.emit('close'));
  await assert.rejects(() => parseBody(abortedReq), /closed|aborted/i);

  assert.strictEqual(staticFiles.serveAssetFile(createMockRes(), '/assets/../../package.json'), false);

  const createBridgeRes = createMockRes();
  await coreController.handleCoreRoutes(
    createMockReq('POST', '/api/v1/bridges', JSON.stringify({ name: 'p1', port: 18123, provider: 'openai', api_key: 'b-secret' })),
    createBridgeRes,
    { broadcastEvent: () => {}, systemMetrics: {} },
    new URL('http://127.0.0.1/api/v1/bridges'),
    '/api/v1/bridges',
    'POST'
  );
  assert.strictEqual(createBridgeRes.statusCode, 201);

  const badPortRes = createMockRes();
  await coreController.handleCoreRoutes(
    createMockReq('PATCH', '/api/v1/bridges/p1', JSON.stringify({ port: 'not-a-port' })),
    badPortRes,
    { broadcastEvent: () => {}, systemMetrics: {} },
    new URL('http://127.0.0.1/api/v1/bridges/p1'),
    '/api/v1/bridges/p1',
    'PATCH'
  );
  assert.strictEqual(badPortRes.statusCode, 400);

  const patchTargetRes = createMockRes();
  await coreController.handleCoreRoutes(
    createMockReq('PATCH', '/api/v1/bridges/p1', JSON.stringify({ target_url: 'https://api.example.com/v1' })),
    patchTargetRes,
    { broadcastEvent: () => {}, systemMetrics: {} },
    new URL('http://127.0.0.1/api/v1/bridges/p1'),
    '/api/v1/bridges/p1',
    'PATCH'
  );
  assert.strictEqual(patchTargetRes.statusCode, 200);
  const updatedBridge = dbBridges.listBridges().find((b) => b.name === 'p1');
  assert.strictEqual(updatedBridge.port, 18123, 'H5: PATCH without port must preserve existing port');
  assert.strictEqual(updatedBridge.apiKey, 'b-secret', 'H5: PATCH without api_key must preserve existing apiKey');
  assert.strictEqual(updatedBridge.targetUrl, 'https://api.example.com/v1');

  const badUriRes = createMockRes();
  await coreController.handleCoreRoutes(
    createMockReq('PATCH', '/api/v1/bridges/%E0%A4%A', '{}'),
    badUriRes,
    { broadcastEvent: () => {}, systemMetrics: {} },
    new URL('http://127.0.0.1/api/v1/bridges/%E0%A4%A'),
    '/api/v1/bridges/%E0%A4%A',
    'PATCH'
  );
  assert.strictEqual(badUriRes.statusCode, 400);

  const badDbDir = path.join(tmpHome, 'not_a_db_dir');
  fs.mkdirSync(badDbDir, { recursive: true });
  const prevDbPath = db.DB_PATH;
  db.DB_PATH = badDbDir;
  try {
    const healthRes = createMockRes();
    const healthReq = createMockReq('GET', '/api/v1/health', null, { authorization: 'Bearer test-health-tok' });
    csrfHealth.handleCsrfAndHealth(healthReq, healthRes, '/api/v1/health', 'GET', {
      sessionToken: 'test-health-tok',
      SERVER_VERSION: '2.2.26',
      PORT: 4100
    });
    assert.strictEqual(healthRes.statusCode, 503, 'H4: degraded DB must return 503 on authenticated /api/v1/health');
    assert.strictEqual(JSON.parse(healthRes.bodyText()).status, 'degraded');
  } finally {
    db.DB_PATH = prevDbPath;
  }
}

async function testMcpGatesLspRetryAndSqlite() {
  router.setWorkspaceRoot(tmpHome);
  const errFmt = router.dispatchTool('report_from_agent', {
    agent_name: 'anbu',
    summary: 'test',
    task_dir: '../escape_outside_project_root',
    project_path: tmpHome
  });
  assert.strictEqual(errFmt.isError, true, 'H6: status=error JSON from report_from_agent must set isError');

  assert.throws(
    () => validateSchemaValue({ nested: {} }, {
      type: 'object',
      properties: { nested: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } }
    }, 'root'),
    /root\.nested\.id is required/
  );

  await handleRequest({
    jsonrpc: '2.0',
    id: 98,
    method: 'initialize',
    params: { protocolVersion: '2024-11-05', clientInfo: { name: 'audit-test' }, workspaceFolders: [{ uri: `file://${tmpHome}` }] }
  });
  const badCall = await handleRequest({
    jsonrpc: '2.0',
    id: 99,
    method: 'tools/call',
    params: { name: 'find_files_clean', arguments: '{not-valid-json' }
  });
  assert.strictEqual(badCall.result.isError, true, 'H6: malformed JSON string args must fail cleanly');

  const g2TaskDir = path.join(tmpHome, 'g2_task');
  fs.mkdirSync(g2TaskDir, { recursive: true });
  const g2Res = await reviewNode({
    taskDir: g2TaskDir,
    projectPath: g2TaskDir,
    confidence: 100,
    akatsukiGate: { gate: 'akatsuki_security', mode: 'blue', decision: 'passed', passed: true },
    hitlStage: 'gate2',
    hitlChoice: 'regenerate',
    status: {
      phase: 'review',
      project_path: g2TaskDir,
      hitl_gate: 'pending_human_signoff',
      confidence: 100,
      ai_slop_clean: true,
      ai_slop_findings: 0,
      akatsuki_gate: { gate: 'akatsuki_security', mode: 'blue', decision: 'passed', passed: true },
      tasks: [{ id: 't1', agent: 'anbu', status: 'completed', validation_evidence: ['ok exit 0'] }]
    }
  });
  assert.strictEqual(g2Res.hitlPending, true, 'C3: invalid Gate 2 choice must stay pending');
  assert.strictEqual(g2Res.error, undefined, 'C3: invalid Gate 2 retry must not trip node_error');
  assert.ok(typeof g2Res.gateError === 'string' && g2Res.gateError.length > 0);

  const mergeTaskDir = path.join(tmpHome, 'merge_fail_task');
  fs.mkdirSync(mergeTaskDir, { recursive: true });
  const mergeStatus = {
    phase: 'execute',
    active_parallel_group: 'missing-group',
    worktree_isolations: {
      d1: {
        enabled: true,
        fallback: false,
        repo_root: mergeTaskDir,
        main_checkout: mergeTaskDir,
        branch: 'missing-branch',
        worktree_path: path.join(mergeTaskDir, 'nonexistent_worktree'),
        status: 'active'
      }
    },
    tasks: [{ id: 't1', agent: 'anbu', status: 'completed', dispatch_id: 'd1', parallel_group: 'missing-group' }]
  };
  fs.writeFileSync(path.join(mergeTaskDir, 'status.json'), JSON.stringify(mergeStatus), 'utf8');
  const mergeFailRes = await executeNode({ taskDir: mergeTaskDir, status: mergeStatus });
  assert.ok(mergeFailRes.error, 'H7: failed worktree merge-back must surface error');
  assert.strictEqual(mergeFailRes.phase, 'execute');

  let starts = 0;
  const fakeScript = path.join(tmpHome, 'fake_lsp_counter.js');
  const countFile = path.join(tmpHome, 'lsp_starts.txt');
  fs.writeFileSync(fakeScript, `
    const fs = require('fs');
    fs.appendFileSync(${JSON.stringify(countFile)}, '1\\n');
    let buf = Buffer.alloc(0);
    process.stdin.on('data', (c) => {
      buf = Buffer.concat([buf, c]);
      const idx = buf.indexOf('\\r\\n\\r\\n');
      if (idx >= 0) {
        const len = Number(/Content-Length:\\s*(\\d+)/i.exec(buf.slice(0, idx).toString())[1]);
        if (buf.length >= idx + 4 + len) {
          const msg = JSON.parse(buf.slice(idx + 4, idx + 4 + len).toString());
          buf = buf.slice(idx + 4 + len);
          if (msg.method === 'initialize') {
            const payload = JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { capabilities: {} } });
            process.stdout.write('Content-Length: ' + Buffer.byteLength(payload) + '\\r\\n\\r\\n' + payload);
          }
        }
      }
    });
  `, 'utf8');
  const lsp = new LspManager();
  const [a1, a2] = await Promise.all([
    lsp.acquireClient(tmpHome, 'javascript', 'a.js', { commandOverride: [process.execPath, fakeScript] }),
    lsp.acquireClient(tmpHome, 'javascript', 'a.js', { commandOverride: [process.execPath, fakeScript] })
  ]);
  starts = fs.readFileSync(countFile, 'utf8').trim().split('\n').length;
  assert.strictEqual(a1.available && a2.available && a1.client === a2.client, true, 'H8: concurrent acquireClient must share client');
  assert.strictEqual(starts, 1, 'H8: concurrent acquireClient must spawn server once');
  await lsp.shutdownAll();

  const ac = new AbortController();
  ac.abort();
  let dispatches = 0;
  const abortedRetry = await forwardWithRetry({
    url: 'http://127.0.0.1:1/v1/chat/completions',
    headers: {},
    body: '{}',
    signal: ac.signal,
    dispatch: async () => { dispatches += 1; return { kind: 'error', attempt: 1, error: new Error('fail') }; }
  });
  assert.strictEqual(abortedRetry.delivered, false);
  assert.strictEqual(abortedRetry.error.retry_suppressed_reason, 'client_aborted');
  assert.strictEqual(dispatches, 0, 'H9: pre-aborted signal must suppress dispatch');

  const keepAliveSrv = http.createServer((_req, res) => { res.writeHead(200); res.end('ok'); });
  const srvPort = await listenServer(keepAliveSrv);
  await httpRequest(srvPort, 'GET', '/', '');
  await bridgeServer.stopServer({ server: keepAliveSrv, outputChannel: null, statusBarItem: null });

  assert.throws(() => new Database(':memory:', { timeout: -5 }), RangeError);
  const corruptCkptDb = new Database(':memory:');
  const saver = new KonohaCheckpointSaver(corruptCkptDb);
  saver.setup();
  corruptCkptDb.prepare(
    'INSERT INTO lg_checkpoints (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run('bad-th', '', 'ck-1', null, 'json', '{corrupt-json', '{}');
  assert.throws(() => saver.getLatestCheckpointSync({ threadId: 'bad-th' }), /Corrupt checkpoint/);
  const list: unknown[] = [];
  saver.db.prepare(
    'INSERT INTO lg_checkpoints (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run('good-th', '', 'ck-2', null, 'json', '{}', JSON.stringify({ 'user-id': 'alice' }));
  for await (const item of saver.list({ configurable: { thread_id: 'good-th' } }, { filter: { 'user-id': 'alice' } })) {
    list.push(item);
  }
  assert.strictEqual(list.length, 1, 'H11: quoted metadata filter key with hyphen must match');
  corruptCkptDb.close();

  await tgPoller.stopPoller();
  assert.strictEqual(tgPoller.isPollerRunning(), false);
}

async function run() {
  try {
    await testGatewayAnthropicAndGemini();
    await testVaultAndSecretPreservation();
    testDbBackupAndRollbackSafety();
    await testWebBodiesStaticHealthAndBridges();
    await testMcpGatesLspRetryAndSqlite();
    console.log('✓ All backend audit remediation regression tests passed.');
  } finally {
    try {
      fs.rmSync(tmpHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch (cleanErr) {
      process.stderr.write(`[test_backend_audit_remediations] cleanup warning: ${cleanErr instanceof Error ? cleanErr.message : String(cleanErr)}\n`);
    }
  }
}

run().catch((err) => {
  console.error('test_backend_audit_remediations failed:', err);
  process.exit(1);
});
