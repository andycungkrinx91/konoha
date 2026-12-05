// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');

'use strict';

/**
 * tests/test_backend_audit_remediations_v3.js
 *
 * Regression suite for Konoha v3 backend zero-bug audit remediations:
 * C1-C3 (Critical), H1-H13 (High), M1/M2/M9/M11/L5.
 */

const assert = require('assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

let passed = 0;
function ok(label) {
  passed += 1;
  console.log(`  ok   ${label}`);
}

interface V3HttpResponse {
  status: number | undefined;
  headers: Record<string, string | string[] | undefined>;
  text: string;
  json: (Record<string, unknown> & { gate?: { gate?: string } }) | null;
}

function httpRequest(port: number, options: Record<string, unknown>, body: unknown = null): Promise<V3HttpResponse> {
  return new Promise<V3HttpResponse>((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, ...options }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json: V3HttpResponse['json'] = null;
        try { json = JSON.parse(text); } catch { /* raw text */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

async function testC1OpenAiDirectStreamingAndRetry() {
  const { handleChatCompletions } = require('../dist/src/bridge/handlers/openai');
  const utils = require('../dist/src/bridge/utils');
  const retry = require('../dist/src/bridge/request_retry');
  const { Readable } = require('stream');

  // 1a: Stream happy path against live HTTP server returning OpenAI SSE (Node IncomingMessage)
  const upstreamOk = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise((r) => upstreamOk.listen(0, '127.0.0.1', r));
  try {
    const port = upstreamOk.address().port;
    const req = new EventEmitter();
    req.destroy = () => {};
    let statusCode = 0;
    const hdrs: Record<string, string> = {};
    const chunks: string[] = [];
    const res = {
      headersSent: false,
      writableEnded: false,
      setHeader(k, v) { hdrs[k] = v; },
      writeHead(code) { statusCode = code; this.headersSent = true; },
      write(chunk) { chunks.push(String(chunk)); return true; },
      end(body) { if (body) chunks.push(String(body)); this.writableEnded = true; },
      on() {}
    };
    const p = handleChatCompletions(
      { bridgeConfig: { provider: 'openai', targetUrl: `http://127.0.0.1:${port}/v1` } },
      req,
      res
    );
    req.emit('data', Buffer.from(JSON.stringify({ model: 'gpt-4o', stream: true, messages: [{ role: 'user', content: 'hi' }] })));
    req.emit('end');
    await p;
    assert.strictEqual(statusCode, 200);
    assert.strictEqual(hdrs['Content-Type'], 'text/event-stream');
    assert.ok(chunks.join('').includes('"content":"hi"'));
    assert.ok(chunks.join('').includes('data: [DONE]'));
    ok('C1 OpenAI direct SSE streams real Node IncomingMessage chunks');
  } finally {
    await new Promise((r) => upstreamOk.close(r));
  }

  // 1b: Upstream 400 error returns JSON 400 instead of prematurely flushed 200 text/event-stream
  const upstreamErr = http.createServer((_req, res) => {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'bad model' } }));
  });
  await new Promise((r) => upstreamErr.listen(0, '127.0.0.1', r));
  try {
    const port = upstreamErr.address().port;
    const req = new EventEmitter();
    req.destroy = () => {};
    let statusCode = 0;
    const hdrs = {};
    let endBody = '';
    const res = {
      headersSent: false,
      writableEnded: false,
      setHeader(k, v) { hdrs[k] = v; },
      writeHead(code) { statusCode = code; this.headersSent = true; },
      write() { return true; },
      end(body) { if (body) endBody += String(body); this.writableEnded = true; },
      on() {}
    };
    const p = handleChatCompletions(
      { bridgeConfig: { provider: 'openai', targetUrl: `http://127.0.0.1:${port}/v1` } },
      req,
      res
    );
    req.emit('data', Buffer.from(JSON.stringify({ model: 'bad', stream: true, messages: [{ role: 'user', content: 'x' }] })));
    req.emit('end');
    await p;
    assert.strictEqual(statusCode, 400);
    assert.strictEqual(hdrs['Content-Type'], 'application/json');
    assert.ok(endBody.includes('bad model'));
    ok('C1 upstream 4xx does not pre-flush 200 SSE headers');
  } finally {
    await new Promise((r) => upstreamErr.close(r));
  }

  // 1c: utils.readBody rejects on client abort; request_retry honors attemptsAllowed and destroys aborted response
  const abortedReq = new EventEmitter();
  abortedReq.destroy = () => {};
  const abortedPromise = utils.readBody(abortedReq, 1024);
  abortedReq.emit('aborted');
  await assert.rejects(abortedPromise, /aborted/i);

  const errEnvelope = retry.buildExhaustedError({ attempts: 1, maxAttempts: 1, statusCode: 400 });
  assert.strictEqual(errEnvelope.error.max_attempts, 1);

  const fakeRes = new Readable({ read() {} });
  let bodyDestroyed = false;
  fakeRes.destroy = function () { bodyDestroyed = true; return this; };
  const ac = new AbortController();
  const retried = await retry.forwardWithRetry({
    url: 'http://127.0.0.1:9999/v1/chat/completions',
    headers: {},
    body: '{}',
    signal: ac.signal,
    dispatch: async () => {
      ac.abort();
      return { kind: 'response', attempt: 1, statusCode: 503, retryAfter: undefined, body: fakeRes };
    }
  });
  assert.strictEqual(retried.delivered, false);
  assert.strictEqual(bodyDestroyed, true);
  ok('C1/M9/M11 readBody abort & request_retry max_attempts + abort body destroy verified');
}

function testC2CleanClaudeHooks() {
  const { cleanClaudeHooks } = require('../dist/bin/commands/uninstall');
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-c2-hooks-'));
  try {
    const claudeDir = path.join(tmpHome, '.claude');
    fs.mkdirSync(claudeDir, { recursive: true });
    const settingsPath = path.join(claudeDir, 'settings.json');
    fs.writeFileSync(settingsPath, JSON.stringify({
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node /home/u/.konoha/workflow_reminder.js' }] }],
        SessionStart: [
          { hooks: [{ type: 'command', command: 'node /home/u/.konoha/workflow_reminder.js' }] },
          { hooks: [{ type: 'command', command: 'echo user-hook' }] }
        ]
      }
    }, null, 2));
    cleanClaudeHooks(tmpHome);
    const updated = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    assert.strictEqual(updated.hooks.UserPromptSubmit, undefined);
    assert.strictEqual(updated.hooks.SessionStart.length, 1);
    assert.ok(JSON.stringify(updated).includes('echo user-hook'));
    assert.ok(!JSON.stringify(updated).includes('workflow_reminder'));
    ok('C2 cleanClaudeHooks deletes empty hook array cleanly and persists settings.json');
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
}

function testC3PreserveWorkflowReminder() {
  const { cleanKonohaRuntimeDir } = require('../dist/src/deploy_installer');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-c3-preserve-'));
  const runtimeDir = path.join(tmpRoot, '.konoha');
  const canonicalReminder = path.join(runtimeDir, 'dist', 'src', 'workflow', 'sannin-orchestrator', 'workflow_reminder.js');
  fs.mkdirSync(path.dirname(canonicalReminder), { recursive: true });
  try {
    fs.writeFileSync(canonicalReminder, '// active canonical workflow reminder\n');
    fs.writeFileSync(path.join(runtimeDir, 'config.json'), '{"version":"2.2.26"}\n');
    fs.writeFileSync(path.join(runtimeDir, 'workflow_reminder.js'), '// legacy root reminder\n');
    fs.writeFileSync(path.join(runtimeDir, 'orphaned_module_xyz.js'), '// orphan\n');
    const summary = cleanKonohaRuntimeDir({ targetDir: runtimeDir, silent: true, vacuumDatabase: false });
    assert.ok(fs.existsSync(canonicalReminder), 'canonical dist/src workflow_reminder.js must be preserved');
    assert.ok(fs.existsSync(path.join(runtimeDir, 'config.json')), 'config.json must be preserved');
    assert.ok(!fs.existsSync(path.join(runtimeDir, 'workflow_reminder.js')), 'legacy root workflow_reminder.js must be purged');
    assert.ok(!fs.existsSync(path.join(runtimeDir, 'orphaned_module_xyz.js')), 'orphaned js must be purged');
    assert.ok(summary.purgedFiles >= 2);
    ok('C3 cleanKonohaRuntimeDir purges legacy root js and preserves canonical dist/src workflow_reminder.js');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

async function testH1H2M1SsrfAndSessionDecode() {
  const networkGuard = require('@konoha/kernel');
  const wm = require('@konoha/kernel').webhookManager;
  const common = require('../dist/src/web/controllers/common');
  const aiDetector = require('../dist/src/workflow/jonin-builder/ai_detector');

  const prevPriv = process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS;
  delete process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS;
  try {
    const blockedUrls = [
      'http://[::ffff:169.254.169.254]/latest/meta-data/',
      'http://[::ffff:127.0.0.1]/admin',
      'http://[::ffff:10.0.0.1]/internal',
      'http://[fe80::1]/',
      'http://[fd00:ec2::254]/',
      'http://[fc00::1]/',
      'http://2130706433/',
      'http://0x7f.1/'
    ];
    for (const u of blockedUrls) {
      assert.strictEqual(wm.validateWebhookUrl(u).ok, false, `webhook must block ${u}`);
      assert.strictEqual(common.validateBridgeTargetUrl(u).ok, false, `bridge must block ${u}`);
    }

    // DNS rebinding lookup check
    const lookup = networkGuard.createSsrfSafeLookup({
      allowPrivate: false,
      lookupFn: (_host, _opts, cb) => cb(null, [{ address: '169.254.169.254', family: 4 }])
    });
    await new Promise<void>((resolve) => {
      lookup('rebind.attacker.example', { all: false }, (err) => {
        assert.ok(err && /SSRF protection/i.test(err.message));
        resolve();
      });
    });

    const aiRes = await aiDetector.detectWebsiteAiAsync('http://127.0.0.1:1/test');
    assert.ok(aiRes.error && /loopback|private/i.test(aiRes.error));

    assert.strictEqual(common.getClientSessionId({ headers: { cookie: 'konoha_session=%ZZ' } }), null);

    // Webhook auth_token: null clears stored secret cleanly
    const created = wm.createWebhook({ name: 'test-null', url: 'https://example.com/hook', auth_token: 'secret-val', auth_type: 'bearer' });
    const cleared = wm.updateWebhook(created.id, { auth_token: null });
    assert.strictEqual(cleared.auth_token, '');
    wm.deleteWebhook(created.id);
    ok('H1/M1/L5 IPv6 mapped/ULA SSRF, DNS pinning, null token clear, and malformed cookie verified');
  } finally {
    if (prevPriv === undefined) delete process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS;
    else process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS = prevPriv;
  }
}

async function testH2H4M1WebEndpoints() {
  const { startWebServer } = require('../dist/src/web_server');
  const sdlcManager = require('../dist/src/workflow/kage-reviewer/sdlc_manager');
  const srv = await startWebServer({ port: 0, host: '127.0.0.1' });
  const port = srv.port;
  const authHeaders = { 'X-Konoha-Web-Token': srv.token, 'Content-Type': 'application/json' };
  const tmpHomeDir = fs.mkdtempSync(path.join(os.homedir(), '.konoha-v3-web-'));
  try {
    // M1 public /api/v1/health with malformed cookie does not crash 500
    const health = await httpRequest(port, { path: '/api/v1/health', method: 'GET', headers: { Cookie: 'konoha_session=%ZZ' } });
    assert.strictEqual(health.status, 200);

    // H2 /api/v1/detect-docs & /api/v1/detect-ai out-of-home / SSRF rejection
    const badDocs = await httpRequest(port, { path: '/api/v1/detect-docs?file_path=/etc/passwd', method: 'GET', headers: authHeaders });
    assert.strictEqual(badDocs.status, 400);
    const badAiPath = await httpRequest(port, { path: '/api/v1/detect-ai?target=/etc', method: 'GET', headers: authHeaders });
    assert.strictEqual(badAiPath.status, 400);
    const badAiUrl = await httpRequest(port, { path: '/api/v1/detect-ai?target=' + encodeURIComponent('http://169.254.169.254/latest/meta-data/'), method: 'GET', headers: authHeaders });
    assert.strictEqual(badAiUrl.status, 400);

    // H3 HTTP queue traversal returns 400
    const badQueue = await httpRequest(port, { path: '/api/v1/queue/prompts', method: 'POST', headers: authHeaders }, {
      prompt: 'test',
      session_id: '../../web_auth'
    });
    assert.strictEqual(badQueue.status, 400);

    // H4 /api/v1/soul & /api/v1/persona out-of-home rejection
    const badSoul = await httpRequest(port, { path: '/api/v1/soul?project=/etc', method: 'GET', headers: authHeaders });
    assert.strictEqual(badSoul.status, 400);
    const badPersona = await httpRequest(port, { path: '/api/v1/persona', method: 'POST', headers: authHeaders }, {
      agentName: 'anbu', content: 'rule', projectPath: '/etc'
    });
    assert.strictEqual(badPersona.status, 400);

    // H4 SDLC gate priority + fail-closed missing status.json on workflow task
    const repoDir = path.join(tmpHomeDir, 'repo');
    const gateDir = path.join(tmpHomeDir, 'scratch', 'tasks', 'task_v3_gate_1');
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(gateDir, { recursive: true });
    fs.writeFileSync(path.join(gateDir, 'status.json'), JSON.stringify({
      schema_version: 2,
      task_id: 'task_v3_gate_1',
      phase: 'plan_approval',
      hitl_gate: 'pending_plan_approval',
      plan: '# Plan\n- [anbu]: Work\n',
      tasks: [{ id: 't1', agent: 'anbu', task: 'Work', status: 'pending' }]
    }));
    sdlcManager.createTask({
      id: 'task_v3_gate_1',
      description: 'Repo+TaskDir gate',
      status: 'pending_plan_approval',
      project_path: repoDir,
      evidence: { task_dir: gateDir }
    });
    const detail = await httpRequest(port, { path: '/api/v1/sdlc/tasks/task_v3_gate_1', method: 'GET', headers: authHeaders });
    assert.strictEqual(detail.status, 200);
    assert.strictEqual(detail.json?.gate?.gate, 'gate_1');

    const missingWfDir = path.join(tmpHomeDir, 'scratch', 'tasks', 'task_v3_missing');
    sdlcManager.createTask({
      id: 'task_v3_missing',
      description: 'Missing workflow status',
      status: 'pending_human_signoff',
      project_path: missingWfDir
    });
    const denyMissing = await httpRequest(port, { path: '/api/v1/sdlc/tasks/task_v3_missing/approve', method: 'POST', headers: authHeaders }, {});
    assert.strictEqual(denyMissing.status, 409);

    const outOfHomeGateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-v3-outside-gate-'));
    try {
      fs.writeFileSync(path.join(outOfHomeGateDir, 'status.json'), JSON.stringify({
        schema_version: 2,
        task_id: 'task_v3_outside_gate',
        phase: 'plan_approval',
        hitl_gate: 'pending_plan_approval',
        plan: '# Plan\n- [anbu]: Work\n',
        tasks: [{ id: 't1', agent: 'anbu', task: 'Work', status: 'pending' }]
      }));
      sdlcManager.createTask({
        id: 'task_v3_outside_gate',
        description: 'Out-of-home gate dir',
        status: 'pending_plan_approval',
        project_path: outOfHomeGateDir
      });
      const denyOutside = await httpRequest(port, { path: '/api/v1/sdlc/tasks/task_v3_outside_gate/approve', method: 'POST', headers: authHeaders }, { action: 'approve' });
      assert.strictEqual(denyOutside.status, 409);
    } finally {
      fs.rmSync(outOfHomeGateDir, { recursive: true, force: true });
    }

    ok('H2/H3/H4/M1 HTTP web containment, queue traversal, and SDLC gate fail-closed verified');
  } finally {
    fs.rmSync(tmpHomeDir, { recursive: true, force: true });
    await srv.instance.stop();
  }
}

async function testH3H5H6H7BackendModules() {
  // H3 inbox
  const inbox = require('../dist/src/queue/inbox');
  assert.throws(() => inbox.enqueuePrompt({ prompt: 'hi', session_id: '../evil' }), /Invalid session_id/);
  const queuedB = inbox.enqueuePrompt({ prompt: 'for-session-B', session_id: 'session_B_only' });
  const stolen = inbox.claimNextPendingPrompt({ client: 'cli', session_id: 'session_A_isolated' });
  assert.strictEqual(stolen, null, 'session_A must never steal session_B prompt');
  inbox.completePrompt(queuedB.id, { status: 'completed', result_summary: 'H3 cleanup' });

  // H5 akatsuki elevation + manifest attribution + image_search dispatch
  const { resolveAgentIdentity } = require('../dist/src/mcp/genin_guard');
  const { prepareToolCall } = require('../dist/src/file_tools_router');
  const { validateManifestArguments, executeTool } = require('../dist/src/mcp/tool_dispatch');
  const prevDispatch = process.env.KONOHA_DISPATCH_AGENT;
  delete process.env.KONOHA_DISPATCH_AGENT;
  try {
    assert.strictEqual(resolveAgentIdentity({ agent: 'akatsuki' }, () => ''), '');
    assert.strictEqual(resolveAgentIdentity({ agent: 'akatsuki' }, () => 'akatsuki'), 'akatsuki');
  } finally {
    if (prevDispatch === undefined) delete process.env.KONOHA_DISPATCH_AGENT;
    else process.env.KONOHA_DISPATCH_AGENT = prevDispatch;
  }

  const prepOk = prepareToolCall('read_file_head', { file_path: 'package.json', agent: 'akatsuki' });
  assert.strictEqual(prepOk.error, null);
  const strictAkatsuki = prepareToolCall('akatsuki', { task: 'audit', agent: 'akatsuki' });
  assert.ok(strictAkatsuki.error);
  const manifestRes = validateManifestArguments('read_file_head', { file_path: 'package.json', agent: 'akatsuki' });
  assert.strictEqual(manifestRes.agent, 'akatsuki');

  const imgErr = JSON.parse(await executeTool('image_search', { query: '' }));
  assert.ok(!String(imgErr.error || imgErr.message || '').includes('Unknown tool'), 'image_search must route to handler');

  // H6 worker env scrubbing + non-zero exit status via pollAndExecute
  const worker = require('../dist/src/queue/worker');
  const prevMaster = process.env.KONOHA_MASTER_KEY;
  const prevVault = process.env.KONOHA_VAULT_KEY_PATH;
  process.env.KONOHA_MASTER_KEY = 'secret-master-v3-only';
  process.env.KONOHA_VAULT_KEY_PATH = '/tmp/secret-vault-key-path';
  try {
    const queuedEnv = inbox.enqueuePrompt({
      prompt: '/sh env',
      session_id: 'worker_env_test',
      workspace_root: os.tmpdir()
    });
    await worker.pollAndExecute();
    const fetchedEnv = inbox.getPromptById(queuedEnv.id);
    assert.strictEqual(fetchedEnv.status, 'completed');
    assert.ok(String(fetchedEnv.result_summary || '').includes('PATH='));
    assert.ok(!String(fetchedEnv.result_summary || '').includes('KONOHA_MASTER_KEY='));
    assert.ok(!String(fetchedEnv.result_summary || '').includes('KONOHA_VAULT_KEY_PATH='));

    const queuedFail = inbox.enqueuePrompt({ prompt: '/sh exit 7', session_id: 'worker_fail_test', workspace_root: os.tmpdir() });
    await worker.pollAndExecute();
    const fetchedFail = inbox.getPromptById(queuedFail.id);
    assert.strictEqual(fetchedFail.status, 'failed');
  } finally {
    if (prevMaster === undefined) delete process.env.KONOHA_MASTER_KEY;
    else process.env.KONOHA_MASTER_KEY = prevMaster;
    if (prevVault === undefined) delete process.env.KONOHA_VAULT_KEY_PATH;
    else process.env.KONOHA_VAULT_KEY_PATH = prevVault;
  }

  // H7 crypto_vault :memory: isolation & file_tools_mcp_bridges
  const dbMod = require('../dist/src/db');
  const vault = require('@konoha/kernel');
  const bridges = require('@konoha/mcp-server').fileToolsMcpBridges;
  const origDbPath = dbMod.DB_PATH;
  const memCwdBefore = fs.existsSync(path.join(process.cwd(), '.vault_key'));
  try {
    dbMod.DB_PATH = ':memory:';
    vault.resetVaultKeyCache();
    assert.ok(vault.getKeyFilePath() !== path.resolve('.vault_key'));
    const encrypted = vault.encryptSecret('sk-test-secret');
    assert.strictEqual(vault.decryptSecret(encrypted), 'sk-test-secret');
    assert.strictEqual(fs.existsSync(path.join(process.cwd(), '.vault_key')), memCwdBefore);
  } finally {
    dbMod.DB_PATH = origDbPath;
    vault.resetVaultKeyCache();
  }

  const compatRemote: { name: string; port: number; provider: string; enabled: boolean; targetUrl: string; apiKey: null; disabled?: boolean } = { name: 'compat', port: 1, provider: 'openai-compatible', enabled: true, targetUrl: 'http://remote.example/v1', apiKey: null };
  bridges.validateBridgeTargetUrl(compatRemote, 'test');
  assert.strictEqual(compatRemote.disabled, true);
  const compatV6Loop: { name: string; port: number; provider: string; enabled: boolean; targetUrl: string; apiKey: null; disabled?: boolean } = { name: 'v6', port: 1, provider: 'openai-compatible', enabled: true, targetUrl: 'http://[::1]:8080/v1', apiKey: null };
  bridges.validateBridgeTargetUrl(compatV6Loop, 'test');
  assert.notStrictEqual(compatV6Loop.disabled, true);
  const dbBridges = require('@konoha/kernel').dbBridges;
  dbBridges.upsertBridge({ name: 'enc_mcp_bridge', port: 19001, provider: 'openai-compatible', enabled: true, target_url: 'http://127.0.0.1:19001/v1', api_key: 'plain-api-secret' });
  const loaded = bridges.loadBridgesFromMcp('test', 19001).find((b) => b.name === 'enc_mcp_bridge');
  assert.strictEqual(loaded.apiKey, 'plain-api-secret');

  ok('H3/H5/H6/H7 inbox, akatsuki guard, worker failure status, vault isolation, and bridge decryption verified');
}

async function testH8ToH13Remediations() {
  // H8 images file:// block + SSRF block
  const bridgeImages = require('../dist/src/bridge/images');
  const prevLocal = process.env.KONOHA_ALLOW_LOCAL_IMAGE_FILES;
  delete process.env.KONOHA_ALLOW_LOCAL_IMAGE_FILES;
  try {
    assert.deepStrictEqual(
      bridgeImages.extractImages({}, [{ type: 'image_url', image_url: { url: 'file:///etc/passwd' } }]),
      []
    );
  } finally {
    if (prevLocal === undefined) delete process.env.KONOHA_ALLOW_LOCAL_IMAGE_FILES;
    else process.env.KONOHA_ALLOW_LOCAL_IMAGE_FILES = prevLocal;
  }
  await assert.rejects(bridgeImages.fetchImageAsBase64('http://127.0.0.1:9999/img.png'), /loopback|private/i);

  // H10 gateway malformed Host + null origin CORS
  const gateway = require('../dist/src/bridge/gateway');
  const activeBridges = new Map();
  await gateway.startGateway(activeBridges, 0);
  try {
    const port = gateway.getGatewayServer().address().port;
    const badHostRes = await new Promise<string>((resolve, reject) => {
      const sock = require('net').createConnection(port, '127.0.0.1', () => {
        sock.write('GET /healthz HTTP/1.1\r\nHost: bad host\r\nConnection: close\r\n\r\n');
      });
      let out = '';
      sock.on('data', (d) => { out += d; });
      sock.on('end', () => resolve(out));
      sock.on('error', reject);
    });
    assert.ok(badHostRes.includes('400 Bad Request'));

    const corsRes = await httpRequest(port, { path: '/v1/models', method: 'GET', headers: { Origin: 'null' } });
    assert.strictEqual(corsRes.headers['access-control-allow-origin'], undefined);
  } finally {
    await gateway.stopGateway();
  }

  // H11 Anthropic toolCalls streaming + rate-limit before openai delegation
  const { bridge } = require('@konoha/adapters');
  const anthropic = bridge.handlers.anthropic;
  assert.strictEqual(require('../dist/src/bridge/handlers/anthropic'), anthropic);

  let upstreamHits = 0;
  const openAiUpstream = http.createServer((req, res) => {
    upstreamHits += 1;
    let rawBody = '';
    req.on('data', (chunk) => { rawBody += chunk; });
    req.on('end', () => {
      const parsed = JSON.parse(rawBody || '{}');
      assert.strictEqual(req.url, '/v1/chat/completions');
      assert.strictEqual(parsed.model, 'claude-3-5-sonnet-20241022');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { content: '', tool_calls: [{ id: 'tc_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' } }] } }],
        usage: { prompt_tokens: 5, completion_tokens: 7 }
      }));
    });
  });
  await new Promise((resolve) => openAiUpstream.listen(0, '127.0.0.1', resolve));
  try {
    const targetUrl = `http://127.0.0.1:${openAiUpstream.address().port}`;
    const sseEvents: string[] = [];
    const mockRes = { headersSent: false, writableEnded: false, setHeader() {}, writeHead() { this.headersSent = true; }, write(chunk) { sseEvents.push(String(chunk)); }, end() { this.writableEnded = true; } };
    const body = JSON.stringify({ model: 'claude-3-5-sonnet-20241022', stream: true, messages: [{ role: 'user', content: 'hi' }] });
    const req1 = Object.assign(new EventEmitter(), { destroy() {} });
    const p1 = anthropic.handleAnthropicMessages({ bridgeConfig: { provider: 'openai', targetUrl }, chatRequestsInFlight: 0, MAX_CONCURRENT_REQUESTS: 5, lastResponseTimestamp: 0, MIN_REQUEST_INTERVAL_MS: 0 }, req1, mockRes);
    req1.emit('data', Buffer.from(body));
    req1.emit('end');
    await p1;
    const wire = sseEvents.join('');
    assert.ok(wire.includes('"type":"tool_use"') && wire.includes('"name":"get_weather"'));
    assert.strictEqual(upstreamHits, 1);

    let rateCode = 0;
    const req2 = Object.assign(new EventEmitter(), { destroy() {} });
    const p2 = anthropic.handleAnthropicMessages({ bridgeConfig: { provider: 'openai', targetUrl }, chatRequestsInFlight: 0, MAX_CONCURRENT_REQUESTS: 5, lastResponseTimestamp: Date.now(), MIN_REQUEST_INTERVAL_MS: 5000 }, req2, { setHeader() {}, writeHead(c) { rateCode = c; }, end() {} });
    req2.emit('data', Buffer.from(body));
    req2.emit('end');
    await p2;
    assert.strictEqual(rateCode, 429);
    assert.strictEqual(upstreamHits, 1, 'rate-limited request must reject before upstream delegation');
  } finally {
    await new Promise((resolve) => openAiUpstream.close(resolve));
  }

  // H12 CircuitBreaker halfOpenMaxProbes + CLOSED failureCount reset
  const { CircuitBreaker, CircuitState } = require('@konoha/kernel');
  const cb = new CircuitBreaker('test', 1, 0, 1);
  cb.recordFailure();
  assert.strictEqual(cb.state, CircuitState.OPEN);
  assert.strictEqual(cb.allowRequest(), true);
  assert.strictEqual(cb.allowRequest(), false, 'halfOpenMaxProbes=1 blocks second concurrent probe');
  cb.recordSuccess();
  assert.strictEqual(cb.state, CircuitState.CLOSED);
  const cbClosed = new CircuitBreaker('test2', 2, 60, 1);
  cbClosed.recordFailure();
  assert.strictEqual(cbClosed.failureCount, 1);
  cbClosed.recordSuccess();
  assert.strictEqual(cbClosed.failureCount, 0);

  // H12 poller_gates out-of-home / missing status.json fail-closed
  const { isGatedWorkflowTask, tryApplyWorkflowGateVerdict } = require('../dist/src/telegram/poller_gates');
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-h12-out-'));
  try {
    fs.writeFileSync(path.join(outsideDir, 'status.json'), JSON.stringify({ hitl_gate: 'pending_plan_approval', phase: 'plan_approval', plan: 'p' }));
    const outVerdict = tryApplyWorkflowGateVerdict({ id: 't_out', status: 'pending_plan_approval', project_path: outsideDir }, true);
    assert.strictEqual(outVerdict.handled, true);
    assert.strictEqual(outVerdict.ok, false);
    assert.strictEqual(
      isGatedWorkflowTask({ id: 't_wf', status: 'pending_plan_approval', project_path: '/tmp/scratch/tasks/task_x' }),
      true
    );
  } finally {
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }

  // H9 sidecar RPC TLS rejects untrusted self-signed cert instead of disabling verification
  const { execFileSync } = require('child_process');
  const http2 = require('http2');
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-h9-cert-'));
  let h2Server: { close(cb: () => void): void } | null = null;
  try {
    const keyPath = path.join(certDir, 'key.pem');
    const certPath = path.join(certDir, 'cert.pem');
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', keyPath, '-out', certPath, '-days', '1',
      '-subj', '/CN=localhost',
      '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'
    ], { stdio: 'ignore' });
    const secureSrv = http2.createSecureServer({
      key: fs.readFileSync(keyPath),
      cert: fs.readFileSync(certPath)
    });
    h2Server = secureSrv;
    secureSrv.on('stream', (stream) => {
      stream.respond({ ':status': 200, 'content-type': 'application/json' });
      stream.end(JSON.stringify({ ok: true }));
    });
    await new Promise((r) => secureSrv.listen(0, '127.0.0.1', r));
    const rpc = require('../dist/src/bridge/sidecar/rpc');
    const h2Port = secureSrv.address().port;
    const okRes = await rpc.makeH2JsonCall(h2Port, 'csrf', certPath, '/TestService/Ping', {}, 0, 3000);
    assert.strictEqual(okRes.ok, true, 'valid certPath CA must succeed');
    // Calling without trusting that self-signed cert must verify & reject (not silently accept via rejectUnauthorized:false)
    await assert.rejects(
      rpc.makeH2JsonCall(h2Port, 'csrf', path.join(certDir, 'missing.pem'), '/TestService/Ping', {}, 0, 3000),
      /self[- ]signed|unable to verify|DEPTH_ZERO|H2/i
    );
  } finally {
    if (h2Server) {
      const srv = h2Server;
      await new Promise<void>((r) => srv.close(r));
    }
    fs.rmSync(certDir, { recursive: true, force: true });
  }

  // H13 Claude isolated home cleanup & Codex bracketed TOML removal
  const claudeCode = require('../dist/src/mcp_clients/claude_code');
  const configMerger = require('@konoha/kernel');
  const isoHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-h13-'));
  try {
    claudeCode.registerClaudeCodePermissions(true, { home: isoHome });
    const claudeMd = path.join(isoHome, '.claude', 'CLAUDE.md');
    fs.writeFileSync(claudeMd, '<!-- KONOHA-START -->\nrules\n<!-- KONOHA-END -->\nuser notes\n');
    claudeCode.removeClaudeCodeConfig(true, { home: isoHome });
    const settingsAfter = JSON.parse(fs.readFileSync(path.join(isoHome, '.claude', 'settings.json'), 'utf8'));
    assert.ok(!settingsAfter.permissions.allow.some((x) => String(x).startsWith('mcp__konoha__')));
    const mdAfter = fs.readFileSync(claudeMd, 'utf8');
    assert.ok(!mdAfter.includes('KONOHA-START') && mdAfter.includes('user notes'));

    const tomlPath = path.join(isoHome, 'codex.toml');
    fs.writeFileSync(tomlPath, [
      'model = "o3"',
      '[mcp_servers.konoha]',
      'command = "node"',
      '[mcp_servers.konoha.env]',
      'FOO = "bar"',
      '[mcp_servers.aislop]',
      'command = "npx"',
      '[user_section]',
      'keep = true'
    ].join('\n'));
    require('@konoha/kernel').recordOwnership(tomlPath, {
      client: 'codex',
      scope: 'global',
      ownedSections: ['[mcp_servers.konoha]', '[mcp_servers.aislop]']
    }, { home: isoHome });
    const cleanedToml = configMerger.removeKonohaOwnedEntries(tomlPath, { home: isoHome });
    assert.strictEqual(cleanedToml.ok, true);
    const tomlOut = fs.readFileSync(tomlPath, 'utf8');
    assert.ok(!tomlOut.includes('mcp_servers.konoha') && !tomlOut.includes('mcp_servers.aislop') && tomlOut.includes('[user_section]'));
  } finally {
    fs.rmSync(isoHome, { recursive: true, force: true });
  }

  ok('H8-H13 image SSRF, gateway Host/CORS, Anthropic toolCalls/rate-limit, CircuitBreaker, Claude/Codex verified');
}

async function run() {
  console.log('Running test_backend_audit_remediations_v3 tests...');
  await testC1OpenAiDirectStreamingAndRetry();
  testC2CleanClaudeHooks();
  testC3PreserveWorkflowReminder();
  await testH1H2M1SsrfAndSessionDecode();
  await testH2H4M1WebEndpoints();
  await testH3H5H6H7BackendModules();
  await testH8ToH13Remediations();
  console.log(`\nPASS test_backend_audit_remediations_v3 (${passed} groups passed)`);
}

if (require.main === module) {
  run().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
  });
}
