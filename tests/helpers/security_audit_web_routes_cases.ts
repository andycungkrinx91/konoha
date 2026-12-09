'use strict';

const { EventEmitter } = require('events');
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const {
  auditHttpRequest,
  createMockRes,
  withIsolatedAuditEnv
} = require('./security_audit_shared.ts');
import type { AuditEnvContext } from './security_audit_shared.ts';
const { tryRmSyncWithRetry } = require('./fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..', '..');

async function testLiveWebServerAndSdlcContainment(): Promise<void> {
  const { startWebServer } = require('../../dist/src/web_server');
  const sdlcManager = require('../../dist/src/workflow/kage-reviewer/sdlc_manager');
  const srv = await startWebServer({ port: 0, host: '127.0.0.1' });
  const port = srv.port;
  const authHeaders = { 'X-Konoha-Web-Token': srv.token, 'Content-Type': 'application/json' };
  const tmpHomeDir = fs.mkdtempSync(path.join(os.homedir(), '.konoha-v3-web-'));
  try {
    const health = await auditHttpRequest(port, { path: '/api/v1/health', method: 'GET', headers: { Cookie: 'konoha_session=%ZZ' } });
    assert.strictEqual(health.status, 200);

    const badDocs = await auditHttpRequest(port, { path: '/api/v1/detect-docs?file_path=/etc/passwd', method: 'GET', headers: authHeaders });
    assert.strictEqual(badDocs.status, 400);
    const badAiPath = await auditHttpRequest(port, { path: '/api/v1/detect-ai?target=/etc', method: 'GET', headers: authHeaders });
    assert.strictEqual(badAiPath.status, 400);
    const badAiUrl = await auditHttpRequest(
      port,
      { path: '/api/v1/detect-ai?target=' + encodeURIComponent('http://169.254.169.254/latest/meta-data/'), method: 'GET', headers: authHeaders }
    );
    assert.strictEqual(badAiUrl.status, 400);

    const badQueue = await auditHttpRequest(port, { path: '/api/v1/queue/prompts', method: 'POST', headers: authHeaders }, {
      prompt: 'test', session_id: '../../web_auth'
    });
    assert.strictEqual(badQueue.status, 400);

    const badSoul = await auditHttpRequest(port, { path: '/api/v1/soul?project=/etc', method: 'GET', headers: authHeaders });
    assert.strictEqual(badSoul.status, 400);
    const badPersona = await auditHttpRequest(port, { path: '/api/v1/persona', method: 'POST', headers: authHeaders }, {
      agentName: 'anbu', content: 'rule', projectPath: '/etc'
    });
    assert.strictEqual(badPersona.status, 400);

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
    const detail = await auditHttpRequest(port, { path: '/api/v1/sdlc/tasks/task_v3_gate_1', method: 'GET', headers: authHeaders });
    assert.strictEqual(detail.status, 200);
    assert.strictEqual(detail.json?.gate?.gate, 'gate_1');

    const missingWfDir = path.join(tmpHomeDir, 'scratch', 'tasks', 'task_v3_missing');
    sdlcManager.createTask({
      id: 'task_v3_missing',
      description: 'Missing workflow status',
      status: 'pending_human_signoff',
      project_path: missingWfDir
    });
    const denyMissing = await auditHttpRequest(port, { path: '/api/v1/sdlc/tasks/task_v3_missing/approve', method: 'POST', headers: authHeaders }, {});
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
      const denyOutside = await auditHttpRequest(
        port,
        { path: '/api/v1/sdlc/tasks/task_v3_outside_gate/approve', method: 'POST', headers: authHeaders },
        { action: 'approve' }
      );
      assert.strictEqual(denyOutside.status, 409);
    } finally {
      tryRmSyncWithRetry(outOfHomeGateDir, { label: 'outside_gate' });
    }
  } finally {
    await srv.instance.stop();
    tryRmSyncWithRetry(tmpHomeDir, { label: 'v3_web_home' });
  }
}

async function testPhase3ControllersTelegramAndActivity(ctx: AuditEnvContext): Promise<void> {
  const { createWebServer } = require('../../dist/src/web_server');
  const { routeRefineForkRequests } = require('../../dist/src/web/controllers/model3d_refine_controller');
  const { handleHitlRoutes } = require('../../dist/src/web/controllers/hitl_controller');
  const { createActivitySseWatcher } = require('../../dist/src/web/activity_sse_watcher');
  const { getLiveActivitySnapshot } = require('../../dist/src/web/controllers/activity_controller');
  const tgConfig = require('../../dist/src/telegram/config');
  const tgNotifier = require('../../dist/src/telegram/notifier');
  const tgSessions = require('../../dist/src/telegram/session_commands');
  const { isGatedWorkflowTask, tryApplyWorkflowGateVerdict } = require('../../dist/src/telegram/poller_gates');
  const { cmdQueue } = require('../../dist/bin/commands/queue');

  // M2/M3 refine + HITL controllers
  const resBadUri = createMockRes();
  const handledBadUri = await routeRefineForkRequests(new EventEmitter(), resBadUri, {}, '/api/v1/3d/assets/%ZZ/refine', 'POST');
  assert.strictEqual(handledBadUri, true);
  assert.strictEqual(resBadUri.statusCode, 400);

  const resBadBody = createMockRes();
  const reqBadBody = new EventEmitter();
  const pBody = routeRefineForkRequests(reqBadBody, resBadBody, {}, '/api/v1/3d/assets/asset_1/refine', 'POST');
  reqBadBody.emit('data', Buffer.from('"not-an-object"'));
  reqBadBody.emit('end');
  await pBody;
  assert.strictEqual(resBadBody.statusCode, 400);

  const resMissingDir = createMockRes();
  const hitMissingDir = await handleHitlRoutes(
    new EventEmitter(),
    resMissingDir,
    { sessionToken: 'test-secret' },
    { parsedUrl: new URL('http://127.0.0.1/api/v1/hitl/picker?sig=deadbeef'), pathname: '/api/v1/hitl/picker', method: 'GET' }
  );
  assert.strictEqual(hitMissingDir, true);
  assert.strictEqual(resMissingDir.statusCode, 404);

  const resBadSig = createMockRes();
  const fakeTaskDir = path.join(os.tmpdir(), `nonexistent-${Date.now()}`);
  await handleHitlRoutes(
    new EventEmitter(),
    resBadSig,
    { sessionToken: 'test-secret' },
    { parsedUrl: new URL(`http://127.0.0.1/api/v1/hitl/picker?task_dir=${encodeURIComponent(fakeTaskDir)}&sig=invalid`), pathname: '/api/v1/hitl/picker', method: 'GET' }
  );
  assert.strictEqual(resBadSig.statusCode, 403);

  // L6/M4 createWebServer CSRF + SSE no wildcard ACAO
  const web = createWebServer({ port: 0, host: '127.0.0.1' });
  const started = await web.start();
  try {
    const port = started.port;
    const logoutNoCsrf = await new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
      const r = http.request({
        agent: false,
        hostname: '127.0.0.1',
        port,
        path: '/api/v1/auth/logout',
        method: 'POST',
        headers: { Connection: 'close', Host: '[::1]:' + port }
      }, (resp) => {
        const chunks: Buffer[] = [];
        resp.on('data', (c: Buffer) => chunks.push(c));
        resp.on('end', () => resolve({ status: resp.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      });
      r.on('error', reject);
      r.end();
    });
    assert.strictEqual(logoutNoCsrf.status, 403);

    const eventsRes = await new Promise<{ status: number | undefined; headers: Record<string, unknown> }>((resolve, reject) => {
      const r = http.get({
        agent: false,
        hostname: '127.0.0.1',
        port,
        path: '/api/v1/events',
        headers: { 'X-Konoha-Web-Token': web.getToken() }
      }, (resp) => {
        resolve({ status: resp.statusCode, headers: resp.headers });
        resp.destroy();
      });
      r.on('error', reject);
    });
    assert.strictEqual(eventsRes.status, 200);
    assert.strictEqual(eventsRes.headers['access-control-allow-origin'], undefined);
  } finally {
    await web.stop();
  }

  // L8/L9/M14/H12 Telegram hardening
  process.env.KONOHA_TELEGRAM_CONFIG_PATH = path.join(ctx.tmpRoot, 'tg.json');
  tgConfig.saveTelegramConfig({ bot_token: '123456', chat_id: '999' });
  const afterShortMask = tgConfig.saveTelegramConfig({ bot_token: '***' });
  assert.strictEqual(afterShortMask.bot_token, '123456');

  for (let i = 0; i < 230; i += 1) tgNotifier.recordNotificationSent(`task_burst_${i}`);
  assert.strictEqual(tgNotifier.isRecentlyNotified('task_burst_0'), false);
  assert.strictEqual(tgNotifier.isRecentlyNotified('task_burst_229'), true);

  const htmlSessions = tgSessions.formatSessionList('chat-1', {
    getActiveSessionsFn: () => [{ index: 1, client: '<script>', workspace_root: '/tmp/&<x>', session_id: '<b>id</b>', last_active_at: new Date().toISOString() }],
    getTargetSessionFn: () => null,
    displayNames: {},
    formatTimeAgoFn: () => '1m ago'
  });
  assert.strictEqual(htmlSessions.includes('<script>'), false);
  assert.ok(htmlSessions.includes('&lt;script&gt;'));

  // Make sure directory sits outside os.homedir() for poller_gates out-of-home check
  const trueOutsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-h12-out-'));
  try {
    fs.writeFileSync(path.join(trueOutsideDir, 'status.json'), JSON.stringify({ hitl_gate: 'pending_plan_approval', phase: 'plan_approval', plan: 'p' }));
    const outVerdict = tryApplyWorkflowGateVerdict({ id: 't_out', status: 'pending_plan_approval', project_path: trueOutsideDir }, true);
    assert.strictEqual(outVerdict.handled, true);
    assert.strictEqual(outVerdict.ok, false);
    assert.strictEqual(
      isGatedWorkflowTask({ id: 't_wf', status: 'pending_plan_approval', project_path: '/tmp/scratch/tasks/task_x' }),
      true
    );
  } finally {
    tryRmSyncWithRetry(trueOutsideDir, { label: 'h12_out' });
  }

  // NEW-H4 & L1/L2/M27 activity watcher, ghost edge filter, cmdQueue exitCode
  fs.mkdirSync(process.env.KONOHA_LIVE_AGENTS_DIR!, { recursive: true });
  const w1 = createActivitySseWatcher({ sseClients: new Set([{}]), broadcastEvent: () => {} });
  w1.start();
  w1.stop();
  const watcherSrc = fs.readFileSync(
    path.join(ROOT, 'packages', 'adapters', 'src', 'http', 'web', 'activity_sse_watcher.ts'),
    'utf8'
  );
  assert.ok(watcherSrc.includes("dirWatcher.on('error'"), 'NEW-H4: dirWatcher error listener must be attached');

  const w2 = createActivitySseWatcher({ sseClients: new Set(), broadcastEvent: () => {} }, 600);
  w2.stop();
  const actDb = require('../../dist/src/db').getDb();
  try {
    actDb.prepare("INSERT INTO tool_calls (tool, query, returned_bytes, total_library_bytes, bytes_saved, tokens_saved, agent, client) VALUES ('mcp_test', 'q', 10, 10, 0, 0, 'ghost_agent_l2', 'codex')").run();
  } finally {
    actDb.close();
  }
  const snap = getLiveActivitySnapshot();
  const hasGhostEdge = (snap.graph.edges || []).some(
    (e: { target: string; source: string }) => String(e.target).includes('ghost') || String(e.source).includes('ghost')
  );
  assert.strictEqual(hasGhostEdge, false);

  const prevCode = process.exitCode;
  process.exitCode = 0;
  await cmdQueue(['complete']);
  assert.strictEqual(process.exitCode, 1);
  process.exitCode = prevCode || 0;
}

async function runSecurityAuditWebRoutesCases(): Promise<void> {
  await withIsolatedAuditEnv('konoha-sec-routes-', async (ctx: AuditEnvContext) => {
    await testLiveWebServerAndSdlcContainment();
    await testPhase3ControllersTelegramAndActivity(ctx);
  });
  console.log('✓ Security audit web routes, Telegram, and activity cases passed');
}

module.exports = { runSecurityAuditWebRoutesCases };
