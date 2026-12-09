'use strict';

const { EventEmitter } = require('events');
const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const {
  createMockReq,
  createMockRes,
  withIsolatedAuditEnv
} = require('./security_audit_shared.ts');
import type { AuditEnvContext } from './security_audit_shared.ts';

const ROOT = path.resolve(__dirname, '..', '..');

async function testVaultAndSecretPreservation(ctx: AuditEnvContext): Promise<void> {
  const vault = require('@konoha/kernel');
  const tgConfig = require('../../dist/src/telegram/config');
  const webhookManager = require('@konoha/kernel').webhookManager;

  const vaultChildHome = path.join(ctx.tmpRoot, 'vault_tamper');
  const konohaDir = path.join(vaultChildHome, '.konoha');
  fs.mkdirSync(konohaDir, { recursive: true });
  const keyFile = path.join(konohaDir, '.vault_key');
  fs.writeFileSync(keyFile, 'corrupted-key-material', 'utf8');
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: vaultChildHome,
    USERPROFILE: vaultChildHome,
    KONOHA_HOME: konohaDir,
    KONOHA_VAULT_KEY_PATH: keyFile,
    KONOHA_DB_PATH: path.join(konohaDir, 'konoha.db')
  };
  delete childEnv.KONOHA_MASTER_KEY;
  assert.throws(() => {
    execFileSync(process.execPath, ['-e', `require('@konoha/kernel').getVaultKey()`], {
      cwd: ROOT,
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

async function testWebBodiesStaticHealthAndBridges(ctx: AuditEnvContext): Promise<void> {
  const db = require('../../dist/src/db');
  const dbBridges = require('@konoha/kernel').dbBridges;
  const tgPoller = require('../../dist/src/telegram/poller');
  const coreController = require('../../dist/src/web/controllers/core_controller');
  const csrfHealth = require('../../dist/src/web/controllers/csrf_health');
  const staticFiles = require('../../dist/src/web/static_files');
  const { parseBody } = require('../../dist/src/web/controllers/common');
  const { BodyParseError, sendSafeError } = require('../../dist/src/web/controllers/safety');

  await assert.rejects(
    () => parseBody(createMockReq('POST', '/x', '{bad-json')),
    (err: unknown) => err instanceof BodyParseError && (err as { statusCode?: number }).statusCode === 400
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

  const abortedReq = Object.assign(new EventEmitter(), { headers: {} as Record<string, string>, destroy: () => {} });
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
  const updatedBridge = dbBridges.listBridges().find((b: { name: string }) => b.name === 'p1');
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

  const badDbDir = path.join(ctx.tmpRoot, 'not_a_db_dir');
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

  await tgPoller.stopPoller();
  assert.strictEqual(tgPoller.isPollerRunning(), false);
}

async function testWebhooksSdlcSkillsAndSsrf(ctx: AuditEnvContext): Promise<void> {
  const networkGuard = require('@konoha/kernel');
  const wm = require('@konoha/kernel').webhookManager;
  const common = require('../../dist/src/web/controllers/common');
  const aiDetector = require('../../dist/src/workflow/jonin-builder/ai_detector');
  const { handleWebhookRoutes } = require('../../dist/src/web/controllers/services_integrations');
  const { handleSdlcRoutes } = require('../../dist/src/web/controllers/sdlc_controller');
  const { handleSkillsRoutes } = require('../../dist/src/web/controllers/skills_controller');
  const sdlcManager = require('../../dist/src/workflow/kage-reviewer/sdlc_manager');

  for (const badUrl of [
    'http://169.254.169.254/latest/meta-data/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://127.0.0.1:8080/hook',
    'http://[::1]:8080/hook',
    'http://localhost:8080/hook',
    'http://10.0.0.5:8080/hook',
    'https://example.com:22/hook',
    'ftp://example.com/hook',
    'http://[::ffff:169.254.169.254]/latest/meta-data/',
    'http://[::ffff:127.0.0.1]/admin',
    'http://[::ffff:10.0.0.1]/internal',
    'http://[fe80::1]/',
    'http://[fd00:ec2::254]/',
    'http://[fc00::1]/',
    'http://2130706433/',
    'http://0x7f.1/'
  ]) {
    assert.throws(() => wm.createWebhook({ name: 'ssrf-test', url: badUrl }), /Invalid URL:/, `block SSRF: ${badUrl}`);
  }

  for (const mappedOrUla of [
    'http://[::ffff:169.254.169.254]/latest/meta-data/',
    'http://[::ffff:127.0.0.1]/admin',
    'http://[::ffff:10.0.0.1]/internal',
    'http://[fe80::1]/',
    'http://[fd00:ec2::254]/',
    'http://[fc00::1]/',
    'http://2130706433/',
    'http://0x7f.1/'
  ]) {
    assert.strictEqual(wm.validateWebhookUrl(mappedOrUla).ok, false, `webhook must block ${mappedOrUla}`);
    assert.strictEqual(common.validateBridgeTargetUrl(mappedOrUla).ok, false, `bridge must block ${mappedOrUla}`);
  }

  const lookup = networkGuard.createSsrfSafeLookup({
    allowPrivate: false,
    lookupFn: (_host: string, _opts: unknown, cb: (e: Error | null, a?: unknown[]) => void) =>
      cb(null, [{ address: '169.254.169.254', family: 4 }])
  });
  await new Promise<void>((resolve) => {
    lookup('rebind.attacker.example', { all: false }, (err: Error | null) => {
      assert.ok(err && /SSRF protection/i.test(err.message));
      resolve();
    });
  });

  const aiRes = await aiDetector.detectWebsiteAiAsync('http://127.0.0.1:1/test');
  assert.ok(aiRes.error && /loopback|private/i.test(aiRes.error));
  assert.strictEqual(common.getClientSessionId({ headers: { cookie: 'konoha_session=%ZZ' } }), null);

  const broadcasts: Array<{ ev: unknown; data: unknown }> = [];
  const broadcastEvent = (ev: unknown, data: unknown) => broadcasts.push({ ev, data });
  const secret = 'super-secret-webhook-tok-991';
  const createRes = createMockRes();
  await handleWebhookRoutes(
    createMockReq('POST', '/api/v1/webhooks', {
      name: 'prod-hook', url: 'https://example.com/webhook', auth_type: 'bearer', auth_token: secret
    }),
    createRes, '/api/v1/webhooks', 'POST', broadcastEvent
  );
  assert.strictEqual(createRes.statusCode, 201);
  const createdJson = createRes.jsonData() as { webhook: { auth_token: string; id: string } };
  assert.strictEqual(createdJson.webhook.auth_token, '******');
  assert.ok(!createRes.bodyText().includes(secret));
  assert.ok(!JSON.stringify(broadcasts).includes(secret));

  const hookId = createdJson.webhook.id;
  const getRes = createMockRes();
  await handleWebhookRoutes(createMockReq('GET', '/api/v1/webhooks'), getRes, '/api/v1/webhooks', 'GET', broadcastEvent);
  assert.strictEqual(getRes.statusCode, 200);
  assert.ok(!getRes.bodyText().includes(secret));

  const putRes = createMockRes();
  await handleWebhookRoutes(createMockReq('PUT', `/api/v1/webhooks/${hookId}`, { enabled: false }), putRes, `/api/v1/webhooks/${hookId}`, 'PUT', broadcastEvent);
  assert.strictEqual(putRes.statusCode, 200);
  assert.ok(!putRes.bodyText().includes(secret));
  assert.strictEqual(wm.getWebhook(hookId).auth_token, secret);

  assert.throws(() => wm.updateWebhook(hookId, { url: 'not-a-valid-url' }), /Invalid URL:/);
  const cleared = wm.updateWebhook(hookId, { auth_token: null });
  assert.strictEqual(cleared.auth_token, '');

  const blockedSend = await wm.sendWebhookPayload({
    id: hookId, name: 'x', url: 'http://127.0.0.1:9999/internal', enabled: true,
    auth_type: 'none', auth_token: '', auth_token_masked: '', custom_header: '',
    events: 'all', last_status: null, last_delivered_at: null, created_at: '', updated_at: ''
  }, { ping: true });
  assert.strictEqual(blockedSend.ok, false);
  assert.match(blockedSend.error, /loopback|private/i);

  process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS = '1';
  assert.strictEqual(wm.validateWebhookUrl('http://[::1]:8080/hook').ok, true);
  assert.strictEqual(wm.validateWebhookUrl('http://169.254.169.254/latest/meta-data/').ok, false);
  delete process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS;
  wm.deleteWebhook(hookId);

  // NEW-H7 & L5 SDLC/Skills routes containment
  const dorBadRes = createMockRes();
  await handleSdlcRoutes(
    createMockReq('POST', '/api/v1/sdlc/check-readiness', { task: 'Inspect /etc', project_path: '/etc' }),
    dorBadRes, { broadcastEvent }, new URL('http://localhost/api/v1/sdlc/check-readiness'),
    '/api/v1/sdlc/check-readiness', 'POST'
  );
  assert.strictEqual(dorBadRes.statusCode, 400);

  const projBadPost = createMockRes();
  await handleSkillsRoutes(
    createMockReq('POST', '/api/v1/projects', { projectPath: '/etc' }),
    projBadPost, { broadcastEvent }, new URL('http://localhost/api/v1/projects'),
    '/api/v1/projects', 'POST'
  );
  assert.strictEqual(projBadPost.statusCode, 400);

  const projBadGet = createMockRes();
  await handleSkillsRoutes(
    createMockReq('GET', '/api/v1/projects/current?path=/etc'),
    projBadGet, { broadcastEvent }, new URL('http://localhost/api/v1/projects/current?path=/etc'),
    '/api/v1/projects/current', 'GET'
  );
  assert.strictEqual(projBadGet.statusCode, 400);

  const malRes = createMockRes();
  await handleSdlcRoutes(
    createMockReq('GET', '/api/v1/sdlc/tasks/%ZZ'),
    malRes, { broadcastEvent }, new URL('http://localhost/api/v1/sdlc/tasks/%ZZ'),
    '/api/v1/sdlc/tasks/%ZZ', 'GET'
  );
  assert.strictEqual(malRes.statusCode, 400);

  sdlcManager.createTask({
    id: 'task_missing_gate_dir',
    description: 'Missing gate dir test',
    status: 'pending_human_signoff',
    evidence: { task_dir: path.join(ctx.tmpRoot, 'missing-gate-dir') },
    project_path: path.join(ctx.tmpRoot, 'missing-gate-dir')
  }, ctx.testDbPath);
  const approveMissingGate = createMockRes();
  await handleSdlcRoutes(
    createMockReq('POST', '/api/v1/sdlc/tasks/task_missing_gate_dir/approve', {}),
    approveMissingGate, { broadcastEvent }, new URL('http://localhost/api/v1/sdlc/tasks/task_missing_gate_dir/approve'),
    '/api/v1/sdlc/tasks/task_missing_gate_dir/approve', 'POST'
  );
  assert.strictEqual(approveMissingGate.statusCode, 409);

  sdlcManager.createTask({
    id: 'task_open_status',
    description: 'Status allowlist test',
    status: 'in_progress',
    project_path: ctx.tmpRoot
  }, ctx.testDbPath);
  const badStatusRes = createMockRes();
  await handleSdlcRoutes(
    createMockReq('POST', '/api/v1/sdlc/tasks/task_open_status/approve', { status: 'bogus_status' }),
    badStatusRes, { broadcastEvent }, new URL('http://localhost/api/v1/sdlc/tasks/task_open_status/approve'),
    '/api/v1/sdlc/tasks/task_open_status/approve', 'POST'
  );
  assert.strictEqual(badStatusRes.statusCode, 400);

  const delMissingPersona = createMockRes();
  await handleSkillsRoutes(
    createMockReq('DELETE', '/api/v1/persona/nonexistent-mem-999'),
    delMissingPersona, { broadcastEvent }, new URL('http://localhost/api/v1/persona/nonexistent-mem-999'),
    '/api/v1/persona/nonexistent-mem-999', 'DELETE'
  );
  assert.strictEqual(delMissingPersona.statusCode, 404);
}

async function runSecurityAuditWebCoreCases(): Promise<void> {
  await withIsolatedAuditEnv('konoha-sec-web-', async (ctx: AuditEnvContext) => {
    await testVaultAndSecretPreservation(ctx);
    await testWebBodiesStaticHealthAndBridges(ctx);
    await testWebhooksSdlcSkillsAndSsrf(ctx);
  });
  console.log('✓ Security audit web/vault/SSRF cases passed');
}

module.exports = { runSecurityAuditWebCoreCases };
