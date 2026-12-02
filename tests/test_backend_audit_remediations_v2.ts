#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// Child helper mode for testing uninstall cleanup against an isolated HOME without
// touching the real ~/.konoha directory.
if (process.argv[2] === '--uninstall-child') {
  const childHome = process.argv[3];
  process.env.HOME = childHome;
  const uninstall = require('../dist/bin/commands/uninstall');
  uninstall.cleanServerFiles();
  process.exit(0);
}

const assert = require('assert');
const { EventEmitter } = require('events');
const { spawnSync } = require('child_process');
const { evaluateSandboxGuard } = require('./helpers/sandbox_guard.ts');

const ROOT = path.resolve(__dirname, '..');

function makeReq(method: string, url: string, body: unknown = null) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { 'content-type': 'application/json' };
  req.destroy = () => {};
  process.nextTick(() => {
    if (body !== null) {
      req.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)));
    }
    req.emit('end');
  });
  return req;
}

function makeRes() {
  let statusCode = 0;
  let body: unknown = null;
  const headers: Record<string, string> = {};
  return {
    headersSent: false,
    setHeader(k: string, v: string) { headers[k.toLowerCase()] = v; },
    writeHead(code: number, hdrs: Record<string, string> = {}) {
      statusCode = code;
      this.headersSent = true;
      for (const [k, v] of Object.entries(hdrs)) headers[k.toLowerCase()] = v;
    },
    end(raw = '') {
      try { body = JSON.parse(raw); } catch (_) { body = raw; }
    },
    get result() {
      return {
        status: statusCode,
        headers,
        data: body as Record<string, unknown> & { webhook: { auth_token: string; id: string } }
      };
    }
  };
}

async function run() {
  console.log('Running test_backend_audit_remediations_v2...');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-v2-audit-'));
  const konohaDir = path.join(tmpRoot, '.konoha');
  fs.mkdirSync(konohaDir, { recursive: true });
  const testDbPath = path.join(konohaDir, 'konoha.db');
  const testVaultKey = path.join(konohaDir, '.vault_key');

  const prevEnv = {
    HOME: process.env.HOME,
    KONOHA_DB_PATH: process.env.KONOHA_DB_PATH,
    KONOHA_VAULT_KEY_PATH: process.env.KONOHA_VAULT_KEY_PATH,
    KONOHA_LIVE_AGENTS_DIR: process.env.KONOHA_LIVE_AGENTS_DIR,
    KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS: process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS
  };

  process.env.HOME = tmpRoot;
  assert.strictEqual(evaluateSandboxGuard().allowed, true, 'Temp HOME sandbox guard must be active before loading modules');
  process.env.KONOHA_DB_PATH = testDbPath;
  process.env.KONOHA_VAULT_KEY_PATH = testVaultKey;
  process.env.KONOHA_LIVE_AGENTS_DIR = path.join(konohaDir, 'live_agents');
  delete process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS;

  const db = require('../dist/src/db');
  const vault = require('../dist/src/crypto_vault');
  const personaMemory = require('@konoha/domain').personaMemory;
  const origDbPath = db.DB_PATH;
  const origPersonaDbPath = personaMemory.DB_PATH;
  db.DB_PATH = testDbPath;
  personaMemory.DB_PATH = testDbPath;
  vault.resetVaultKeyCache();

  try {
    const initConn = db.getConnection(testDbPath, false);
    db.setupSchema(initConn);
    initConn.close();

    // NEW-C1 & M9: Webhook masking + SSRF protection
    const wm = require('@konoha/kernel').webhookManager;
    const { handleWebhookRoutes } = require('../dist/src/web/controllers/services_integrations');
    const broadcasts: Array<{ ev: unknown; data: unknown }> = [];
    const broadcastEvent = (ev, data) => broadcasts.push({ ev, data });

    for (const badUrl of [
      'http://169.254.169.254/latest/meta-data/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://127.0.0.1:8080/hook',
      'http://[::1]:8080/hook',
      'http://localhost:8080/hook',
      'http://10.0.0.5:8080/hook',
      'https://example.com:22/hook',
      'ftp://example.com/hook'
    ]) {
      assert.throws(
        () => wm.createWebhook({ name: 'ssrf-test', url: badUrl }),
        /Invalid URL:/,
        `createWebhook must block SSRF/bad URL: ${badUrl}`
      );
    }

    const secret = 'super-secret-webhook-tok-991';
    const createReq = makeReq('POST', '/api/v1/webhooks', {
      name: 'prod-hook',
      url: 'https://example.com/webhook',
      auth_type: 'bearer',
      auth_token: secret
    });
    const createRes = makeRes();
    await handleWebhookRoutes(createReq, createRes, '/api/v1/webhooks', 'POST', broadcastEvent);
    assert.strictEqual(createRes.result.status, 201);
    assert.strictEqual(createRes.result.data.webhook.auth_token, '******');
    assert.ok(!JSON.stringify(createRes.result.data).includes(secret), 'POST response must not leak auth_token');
    assert.ok(!JSON.stringify(broadcasts).includes(secret), 'SSE broadcast must not leak auth_token');

    const hookId = createRes.result.data.webhook.id;
    const getRes = makeRes();
    await handleWebhookRoutes(makeReq('GET', '/api/v1/webhooks'), getRes, '/api/v1/webhooks', 'GET', broadcastEvent);
    assert.strictEqual(getRes.result.status, 200);
    assert.ok(!JSON.stringify(getRes.result.data).includes(secret), 'GET /api/v1/webhooks must not leak auth_token');

    const putRes = makeRes();
    await handleWebhookRoutes(makeReq('PUT', `/api/v1/webhooks/${hookId}`, { enabled: false }), putRes, `/api/v1/webhooks/${hookId}`, 'PUT', broadcastEvent);
    assert.strictEqual(putRes.result.status, 200);
    assert.ok(!JSON.stringify(putRes.result.data).includes(secret), 'PUT response must not leak auth_token');
    assert.ok(!JSON.stringify(broadcasts).includes(secret), 'PUT SSE broadcast must not leak auth_token');
    assert.strictEqual(wm.getWebhook(hookId).auth_token, secret, 'Internal getWebhook must preserve plaintext for outbound delivery');

    assert.throws(
      () => wm.updateWebhook(hookId, { url: 'not-a-valid-url' }),
      /Invalid URL:/,
      'M9: updateWebhook must prefix malformed/blocked URL errors with Invalid URL:'
    );

    const blockedSend = await wm.sendWebhookPayload({
      id: hookId, name: 'x', url: 'http://127.0.0.1:9999/internal', enabled: true,
      auth_type: 'none', auth_token: '', auth_token_masked: '', custom_header: '',
      events: 'all', last_status: null, last_delivered_at: null, created_at: '', updated_at: ''
    }, { ping: true });
    assert.strictEqual(blockedSend.ok, false);
    assert.match(blockedSend.error, /loopback|private/i);

    process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS = '1';
    assert.strictEqual(wm.validateWebhookUrl('http://[::1]:8080/hook').ok, true, 'IPv6 bracket stripping must allow [::1] when opted in');
    assert.strictEqual(wm.validateWebhookUrl('http://169.254.169.254/latest/meta-data/').ok, false, 'Metadata IP stays blocked even with private opt-in');
    delete process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS;
    wm.deleteWebhook(hookId);
    console.log('✓ NEW-C1 & M9 webhook secret masking + SSRF validation passed');

    // NEW-C2: copyIfDifferent failure propagation
    const deployUtils = require('../dist/src/deploy_utils');
    const runtimeInstall = require('../dist/bin/lib/runtime_install');
    const srcCopyFile = path.join(tmpRoot, 'src_copy.txt');
    const dirTarget = path.join(tmpRoot, 'dir_dest');
    fs.writeFileSync(srcCopyFile, 'hello-konoha', 'utf8');
    fs.mkdirSync(dirTarget, { recursive: true });
    assert.throws(() => deployUtils.copyIfDifferent(srcCopyFile, dirTarget), 'deploy_utils.copyIfDifferent must propagate write errors');
    assert.throws(() => runtimeInstall.copyIfDifferent(srcCopyFile, dirTarget), 'runtime_install.copyIfDifferent must propagate write errors');
    console.log('✓ NEW-C2 copyIfDifferent error propagation passed');

    // NEW-H1..H3 & M10: Connection cleanup, router decryption, read-only savings
    const connLogConn = db.getConnection(testDbPath, false);
    connLogConn.prepare("INSERT INTO tool_calls (tool, query, returned_bytes, total_library_bytes, bytes_saved, tokens_saved, agent, client) VALUES ('yamanaka', 'q', 10, 5000, 4990, 1247, 'yamanaka', 'opencode')").run();
    const encryptedBridgeKey = vault.encryptSecret('bridge-secret-val');
    connLogConn.prepare("INSERT INTO bridges (name, port, provider, target_url, api_key, enabled) VALUES ('bridge-3d', 11435, 'openai', 'http://127.0.0.1:11435', ?, 1)").run(encryptedBridgeKey);
    connLogConn.prepare("INSERT OR REPLACE INTO agents (name, title, purpose, skills, model) VALUES ('yamanaka', '3D', '3D', '[]', 'bridge-3d')").run();
    connLogConn.close();

    const dbSavings = require('@konoha/kernel').dbSavings;
    dbSavings.getSavingsReport(testDbPath);
    const verifyRoConn = db.getConnection(testDbPath, false);
    const rowAfterRo = verifyRoConn.prepare("SELECT total_library_bytes, bytes_saved FROM tool_calls WHERE tool = 'yamanaka'").get();
    verifyRoConn.close();
    assert.strictEqual(rowAfterRo.total_library_bytes, 5000, 'M10: read-only getSavingsReport must not mutate tool_calls');

    dbSavings.getSavingsReport(testDbPath, { sanitize: true });
    const verifyRwConn = db.getConnection(testDbPath, false);
    const rowAfterSanitize = verifyRwConn.prepare("SELECT total_library_bytes, bytes_saved FROM tool_calls WHERE tool = 'yamanaka'").get();
    verifyRwConn.close();
    assert.strictEqual(rowAfterSanitize.total_library_bytes, 10, 'yamanaka row must sanitize when sanitize:true is passed');
    assert.strictEqual(rowAfterSanitize.bytes_saved, 0);

    const modelRouter = require('../dist/src/mcp/three_asset/model_router');
    const targets = modelRouter.resolveChatTargets({ homeDir: tmpRoot });
    const bridgeTarget = targets.find((t) => t.kind === 'openai' && t.model === 'bridge-3d');
    assert.ok(bridgeTarget, `model_router must resolve openai bridge-3d target (got ${JSON.stringify(targets)})`);
    assert.strictEqual(bridgeTarget.api_key, 'bridge-secret-val', 'model_router must decrypt encrypted bridges.api_key');

    const savingsLogger = require('../dist/src/tools_savings_logger');
    savingsLogger.log('read_file_head', 'test', 42, { client: 'opencode', agent: 'genin' });
    const chuninKnowledge = require('../dist/src/mcp/chunin_knowledge');
    await chuninKnowledge.retrieveRelevant({ topic: 'konoha-v2-check' });
    const clientDiscovery = require('../dist/src/client_model_discovery');
    assert.ok(Array.isArray(clientDiscovery.discoverClientModels()));
    console.log('✓ NEW-H1..H3 & M10 DB connection hygiene, decryption, and read-only savings passed');

    // NEW-H6: uninstall.cleanServerFiles preserves .vault_key
    const unHome = path.join(tmpRoot, 'uninstall-home');
    const unKonoha = path.join(unHome, '.konoha');
    fs.mkdirSync(unKonoha, { recursive: true });
    fs.writeFileSync(path.join(unKonoha, '.vault_key'), 'keep-me-key\n', 'utf8');
    fs.writeFileSync(path.join(unKonoha, 'konoha.db'), 'keep-db', 'utf8');
    fs.writeFileSync(path.join(unKonoha, 'stale_runtime.tmp'), 'remove-me', 'utf8');
    const unRes = spawnSync(process.execPath, [__filename, '--uninstall-child', unHome], {
      cwd: ROOT,
      encoding: 'utf8'
    });
    assert.strictEqual(unRes.status, 0, `uninstall child failed: ${unRes.stderr}`);
    assert.ok(fs.existsSync(path.join(unKonoha, '.vault_key')), 'NEW-H6: .vault_key must survive cleanServerFiles()');
    assert.ok(fs.existsSync(path.join(unKonoha, 'konoha.db')), 'konoha.db must survive cleanServerFiles()');
    assert.ok(!fs.existsSync(path.join(unKonoha, 'stale_runtime.tmp')), 'non-preserved server file must be cleaned');
    console.log('✓ NEW-H6 .vault_key preservation on uninstall passed');

    // NEW-H7 & L5: SDLC/Projects containment, gate enforcement, malformed URIs
    const { handleSdlcRoutes } = require('../dist/src/web/controllers/sdlc_controller');
    const { handleSkillsRoutes } = require('../dist/src/web/controllers/skills_controller');
    const sdlcManager = require('../dist/src/workflow/kage-reviewer/sdlc_manager');

    const dorBadRes = makeRes();
    await handleSdlcRoutes(
      makeReq('POST', '/api/v1/sdlc/check-readiness', { task: 'Inspect /etc', project_path: '/etc' }),
      dorBadRes, { broadcastEvent }, new URL('http://localhost/api/v1/sdlc/check-readiness'),
      '/api/v1/sdlc/check-readiness', 'POST'
    );
    assert.strictEqual(dorBadRes.result.status, 400, 'check-readiness must reject /etc project_path');

    const projBadPost = makeRes();
    await handleSkillsRoutes(
      makeReq('POST', '/api/v1/projects', { projectPath: '/etc' }),
      projBadPost, { broadcastEvent }, new URL('http://localhost/api/v1/projects'),
      '/api/v1/projects', 'POST'
    );
    assert.strictEqual(projBadPost.result.status, 400, 'POST /api/v1/projects must reject /etc');

    const projBadGet = makeRes();
    await handleSkillsRoutes(
      makeReq('GET', '/api/v1/projects/current?path=/etc'),
      projBadGet, { broadcastEvent }, new URL('http://localhost/api/v1/projects/current?path=/etc'),
      '/api/v1/projects/current', 'GET'
    );
    assert.strictEqual(projBadGet.result.status, 400, 'GET /api/v1/projects/current?path=/etc must reject /etc');

    const malRes = makeRes();
    await handleSdlcRoutes(
      makeReq('GET', '/api/v1/sdlc/tasks/%ZZ'),
      malRes, { broadcastEvent }, new URL('http://localhost/api/v1/sdlc/tasks/%ZZ'),
      '/api/v1/sdlc/tasks/%ZZ', 'GET'
    );
    assert.strictEqual(malRes.result.status, 400, 'Malformed URI param must return 400');

    sdlcManager.createTask({
      id: 'task_missing_gate_dir',
      description: 'Missing gate dir test',
      status: 'pending_human_signoff',
      evidence: { task_dir: path.join(tmpRoot, 'missing-gate-dir') },
      project_path: path.join(tmpRoot, 'missing-gate-dir')
    }, testDbPath);
    const approveMissingGate = makeRes();
    await handleSdlcRoutes(
      makeReq('POST', '/api/v1/sdlc/tasks/task_missing_gate_dir/approve', {}),
      approveMissingGate, { broadcastEvent }, new URL('http://localhost/api/v1/sdlc/tasks/task_missing_gate_dir/approve'),
      '/api/v1/sdlc/tasks/task_missing_gate_dir/approve', 'POST'
    );
    assert.strictEqual(approveMissingGate.result.status, 409, 'Gated task missing status.json must not fall through to approval');

    sdlcManager.createTask({
      id: 'task_open_status',
      description: 'Status allowlist test',
      status: 'in_progress',
      project_path: tmpRoot
    }, testDbPath);
    const badStatusRes = makeRes();
    await handleSdlcRoutes(
      makeReq('POST', '/api/v1/sdlc/tasks/task_open_status/approve', { status: 'bogus_status' }),
      badStatusRes, { broadcastEvent }, new URL('http://localhost/api/v1/sdlc/tasks/task_open_status/approve'),
      '/api/v1/sdlc/tasks/task_open_status/approve', 'POST'
    );
    assert.strictEqual(badStatusRes.result.status, 400, 'Approve endpoint must validate body.status allowlist');

    const delMissingPersona = makeRes();
    await handleSkillsRoutes(
      makeReq('DELETE', '/api/v1/persona/nonexistent-mem-999'),
      delMissingPersona, { broadcastEvent }, new URL('http://localhost/api/v1/persona/nonexistent-mem-999'),
      '/api/v1/persona/nonexistent-mem-999', 'DELETE'
    );
    assert.strictEqual(delMissingPersona.result.status, 404, 'Deleting nonexistent persona memory must return 404');
    console.log('✓ NEW-H7 & L5 containment, gate enforcement, and URI/404 validation passed');

    // NEW-H4 & M11: stream readBody close rejection & watcher start/stop
    const gatewayRouter = require('../dist/src/bridge/gateway_router');
    const mockCloseReq = new EventEmitter();
    mockCloseReq.complete = false;
    mockCloseReq.destroy = () => {};
    const bodyPromise = gatewayRouter.readBody(mockCloseReq, 1024);
    process.nextTick(() => mockCloseReq.emit('close'));
    await assert.rejects(() => bodyPromise, /closed|aborted/i, 'M11: readBody must reject when stream closes prematurely');

    const { createActivitySseWatcher } = require('../dist/src/web/activity_sse_watcher');
    fs.mkdirSync(process.env.KONOHA_LIVE_AGENTS_DIR, { recursive: true });
    const watcher = createActivitySseWatcher({ sseClients: new Set([{}]), broadcastEvent });
    watcher.start();
    watcher.stop();
    const watcherSrc = fs.readFileSync(
      path.join(ROOT, 'packages', 'adapters', 'src', 'http', 'web', 'activity_sse_watcher.ts'),
      'utf8'
    );
    assert.ok(watcherSrc.includes("dirWatcher.on('error'"), 'NEW-H4: dirWatcher error listener must be attached');
    console.log('✓ NEW-H4 & M11 watcher & stream close handling passed');

    console.log('\n✅ All test_backend_audit_remediations_v2 checks passed!');
  } finally {
    db.DB_PATH = origDbPath;
    personaMemory.DB_PATH = origPersonaDbPath;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    vault.resetVaultKeyCache();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('❌ test_backend_audit_remediations_v2 failed:', err);
  process.exit(1);
});
