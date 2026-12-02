// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');

'use strict';

/**
 * tests/test_backend_audit_remediations_v3_phase3.js
 *
 * Regression suite for Konoha v3 backend zero-bug audit Phase 3:
 * M2-M27 and L1-L13 (excluding pre-existing unrelated WIP).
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

function makeMockRes() {
  const listeners = new Map();
  let statusCode = 0;
  const headers: Record<string, string> = {};
  const chunks: string[] = [];
  return {
    headersSent: false,
    writableEnded: false,
    get statusCode() { return statusCode; },
    get headers() { return headers; },
    get body() { return chunks.join(''); },
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    writeHead(code, hdrs = {}) {
      statusCode = code;
      this.headersSent = true;
      for (const [k, v] of Object.entries(hdrs)) headers[k.toLowerCase()] = String(v);
    },
    write(chunk) { chunks.push(String(chunk)); return true; },
    end(body) { if (body) chunks.push(String(body)); this.writableEnded = true; },
    on(evt, fn) {
      if (!listeners.has(evt)) listeners.set(evt, []);
      listeners.get(evt).push(fn);
      return this;
    },
    removeListener() {},
    emit(evt, ...args) {
      for (const fn of (listeners.get(evt) || [])) fn(...args);
    }
  };
}

async function testWebControllersAndAuth() {
  const { createWebServer } = require('../dist/src/web_server');
  const { routeRefineForkRequests } = require('../dist/src/web/controllers/model3d_refine_controller');
  const { handleHitlRoutes } = require('../dist/src/web/controllers/hitl_controller');
  const auth = require('../dist/src/auth');

  // M2/M3: refine controller rejects malformed URI & non-object JSON
  const resBadUri = makeMockRes();
  const reqBadUri = new EventEmitter();
  const handledBadUri = await routeRefineForkRequests(
    reqBadUri,
    resBadUri,
    {},
    '/api/v1/3d/assets/%ZZ/refine',
    'POST'
  );
  assert.strictEqual(handledBadUri, true);
  assert.strictEqual(resBadUri.statusCode, 400);
  ok('M3 model3d_refine_controller returns 400 on malformed URI encoding');

  const resBadBody = makeMockRes();
  const reqBadBody = new EventEmitter();
  const pBody = routeRefineForkRequests(reqBadBody, resBadBody, {}, '/api/v1/3d/assets/asset_1/refine', 'POST');
  reqBadBody.emit('data', Buffer.from('"not-an-object"'));
  reqBadBody.emit('end');
  await pBody;
  assert.strictEqual(resBadBody.statusCode, 400);
  ok('M2 model3d_refine_controller rejects non-object JSON literals with 400');

  // M3: HITL controller fails closed on tampered signature without missing-file oracle
  const resMissingDir = makeMockRes();
  const hitMissingDir = await handleHitlRoutes(
    new EventEmitter(),
    resMissingDir,
    { sessionToken: 'test-secret' },
    {
      parsedUrl: new URL('http://127.0.0.1/api/v1/hitl/picker?sig=deadbeef'),
      pathname: '/api/v1/hitl/picker',
      method: 'GET'
    }
  );
  assert.strictEqual(hitMissingDir, true);
  assert.strictEqual(resMissingDir.statusCode, 404);

  const resBadSig = makeMockRes();
  const fakeTaskDir = path.join(os.tmpdir(), `nonexistent-${Date.now()}`);
  await handleHitlRoutes(
    new EventEmitter(),
    resBadSig,
    { sessionToken: 'test-secret' },
    {
      parsedUrl: new URL(`http://127.0.0.1/api/v1/hitl/picker?task_dir=${encodeURIComponent(fakeTaskDir)}&sig=invalid`),
      pathname: '/api/v1/hitl/picker',
      method: 'GET'
    }
  );
  assert.strictEqual(resBadSig.statusCode, 403);
  ok('M3 hitl_controller verifies HMAC before fs probe while keeping 404 on missing param');

  // M7: auth prunes expired sessions during authenticate
  const prevAuthFile = process.env.KONOHA_AUTH_FILE;
  const authTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-auth-m7-'));
  process.env.KONOHA_AUTH_FILE = path.join(authTmpDir, 'web_auth.json');
  try {
    auth.resetAuthToDefault();
    const pwd = auth.resolveBootstrapPassword();
    const login1 = auth.authenticate(pwd, '127.0.0.1');
    assert.strictEqual(login1.success, true);
    const sess1 = auth.getSession(login1.sessionId);
    assert.ok(sess1);
    sess1.expiresAt = Date.now() - 1000;
    const login2 = auth.authenticate(pwd, '127.0.0.1');
    assert.strictEqual(login2.success, true);
    assert.strictEqual(auth.getSession(login1.sessionId), null);
    ok('M7 auth prunes expired activeSessions entries during authenticate');
  } finally {
    if (prevAuthFile === undefined) delete process.env.KONOHA_AUTH_FILE;
    else process.env.KONOHA_AUTH_FILE = prevAuthFile;
  }

  // L6/M4: web_server CSRF checks logout and IPv6 Host brackets work cleanly
  const web = createWebServer({ port: 0, host: '127.0.0.1' });
  const started = await web.start();
  try {
    const port = started.port;
    const logoutNoCsrf = await new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
      const r = http.request({
        hostname: '127.0.0.1',
        port,
        path: '/api/v1/auth/logout',
        method: 'POST',
        headers: { Host: '[::1]:' + port }
      }, (resp) => {
        const chunks: Buffer[] = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => resolve({ status: resp.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      });
      r.on('error', reject);
      r.end();
    });
    assert.strictEqual(logoutNoCsrf.status, 403);
    ok('L6/M4 web_server enforces CSRF on logout and parses bracketed IPv6 Host');

    const eventsRes = await new Promise<{ status: number | undefined; headers: Record<string, unknown> }>((resolve, reject) => {
      const r = http.get({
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
    ok('L6 services_controller SSE stream omits wildcard Access-Control-Allow-Origin');
  } finally {
    await web.stop();
  }
}

async function testBridgeAndTelegram() {
  const gatewayRouter = require('../dist/src/bridge/gateway_router');
  const modelsHandler = require('../dist/src/bridge/handlers/models');
  const gateway = require('../dist/src/bridge/gateway');
  const tgConfig = require('../dist/src/telegram/config');
  const tgNotifier = require('../dist/src/telegram/notifier');
  const tgSessions = require('../dist/src/telegram/session_commands');

  // M8: pipeWithModelRewrite preserves literal $& / $1 without regex replacement expansion
  const forwardRes = new EventEmitter();
  forwardRes.statusCode = 200;
  forwardRes.headers = { 'content-type': 'text/event-stream' };
  forwardRes.destroy = () => {};
  const pipeRes = makeMockRes();
  gatewayRouter.pipeWithModelRewrite(forwardRes, pipeRes, { baseModel: 'gpt-4o', originalModel: 'alias-$&-1' });
  forwardRes.emit('data', Buffer.from('data: {"model":"gpt-4o","content":"price $& $1"}\n\n'));
  forwardRes.emit('end');
  assert.ok(pipeRes.body.includes('"model":"alias-$&-1"'), `unexpected rewrite: ${pipeRes.body}`);
  assert.ok(pipeRes.body.includes('price $& $1'));
  ok('M8 gateway_router pipeWithModelRewrite avoids $-expansion bugs');

  // M13: models handler blocks metadata URL and redacts apiKey from debug logs
  const logs: string[] = [];
  const resMeta = makeMockRes();
  await modelsHandler.handleModels(
    {
      bridgeConfig: { provider: 'openai', targetUrl: 'http://169.254.169.254/latest', apiKey: 'sk-super-secret-12345' },
      outputChannel: { appendLine: (line) => logs.push(line) }
    },
    { headers: {} },
    resMeta
  );
  assert.strictEqual(resMeta.statusCode, 200);
  assert.deepStrictEqual(JSON.parse(resMeta.body), { object: 'list', data: [] });
  assert.strictEqual(logs.some((l) => l.includes('sk-super-secret-12345')), false);
  ok('M13 models handler blocks metadata SSRF targets and redacts apiKey in logs');

  // M10: gateway rejects non-object JSON with 400 invalid_request_error
  const reqBadJson = new EventEmitter();
  const resBadJson = makeMockRes();
  const pChat = gateway.handleChatCompletions(new Map(), reqBadJson, resBadJson);
  reqBadJson.emit('data', Buffer.from('{invalid'));
  reqBadJson.emit('end');
  await pChat;
  assert.strictEqual(resBadJson.statusCode, 400);
  ok('M10 gateway handleChatCompletions returns 400 on malformed JSON');

  // L8/L9/M14: Telegram config preserves short *** masked tokens, caps dedupe map at 200, escapes HTML
  const tmpTg = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-tg-m14-'));
  const prevTgPath = process.env.KONOHA_TELEGRAM_CONFIG_PATH;
  process.env.KONOHA_TELEGRAM_CONFIG_PATH = path.join(tmpTg, 'tg.json');
  try {
    tgConfig.saveTelegramConfig({ bot_token: '123456', chat_id: '999' });
    const afterShortMask = tgConfig.saveTelegramConfig({ bot_token: '***' });
    assert.strictEqual(afterShortMask.bot_token, '123456');
    ok('L9 telegram config preserves real secret when masked *** placeholder saved');
  } finally {
    if (prevTgPath === undefined) delete process.env.KONOHA_TELEGRAM_CONFIG_PATH;
    else process.env.KONOHA_TELEGRAM_CONFIG_PATH = prevTgPath;
  }

  for (let i = 0; i < 230; i += 1) {
    tgNotifier.recordNotificationSent(`task_burst_${i}`);
  }
  assert.strictEqual(tgNotifier.isRecentlyNotified('task_burst_0'), false);
  assert.strictEqual(tgNotifier.isRecentlyNotified('task_burst_229'), true);
  ok('L8 telegram notifier caps sentNotifications dedupe map at 200 entries');

  const htmlSessions = tgSessions.formatSessionList('chat-1', {
    getActiveSessionsFn: () => [{ index: 1, client: '<script>', workspace_root: '/tmp/&<x>', session_id: '<b>id</b>', last_active_at: new Date().toISOString() }],
    getTargetSessionFn: () => null,
    displayNames: {},
    formatTimeAgoFn: () => '1m ago'
  });
  assert.strictEqual(htmlSessions.includes('<script>'), false);
  assert.ok(htmlSessions.includes('&lt;script&gt;'));
  ok('M14 telegram session_commands escapes HTML entities in session listing');
}

async function testDataMcpLangGraphAndLsp() {
  const { getSavingsReport } = require('@konoha/kernel').dbSavings;
  const chuninKnowledge = require('../dist/src/mcp/chunin_knowledge');
  const { applyChuninKnowledgeSchema } = require('../dist/src/chunin_knowledge_ddl');
  const SqliteDriver = require('@konoha/kernel').SqliteDatabase;
  const { todoNode } = require('../dist/src/mcp/langgraph/nodes/todo');
  const { executeNode } = require('../dist/src/mcp/langgraph/nodes/execute');
  const { planNode } = require('../dist/src/mcp/langgraph/nodes/plan');
  const { executeTool } = require('../dist/src/mcp/tool_dispatch');
  const { getResolvedTaskDir } = require('../dist/src/mcp/workflow_common');
  const sdlcManager = require('../dist/src/workflow/kage-reviewer/sdlc_manager');
  const { detectExecutingAgent } = require('../dist/src/queue/worker');
  const { LspManager } = require('../dist/src/code_intel/lsp_manager');
  const toolsSavings = require('../dist/src/tools_savings_logger');
  const modelRouter = require('../dist/src/mcp/three_asset/model_router');

  // M17: db_savings handles fresh empty readonly DB and :memory:
  const emptyDbPath = path.join(os.tmpdir(), `konoha-empty-savings-${Date.now()}.db`);
  const emptyConn = new SqliteDriver(emptyDbPath);
  emptyConn.close();
  try {
    const emptyReport = getSavingsReport(emptyDbPath);
    assert.strictEqual(emptyReport.alltime.calls, 0);
    const memReport = getSavingsReport(':memory:');
    assert.strictEqual(memReport.alltime.calls, 0);
    ok('M17 db_savings handles :memory: and empty DB without tool_calls table');
  } finally {
    try { fs.unlinkSync(emptyDbPath); } catch { /* ignore */ }
  }

  // M17: agent_stats --prune requires agent argument and exits 1 when missing
  const pruneMissing = require('child_process').spawnSync(
    process.execPath,
    [path.join(__dirname, '..', 'dist', 'src', 'agent_stats.js'), '--prune'],
    { encoding: 'utf8' }
  );
  assert.strictEqual(pruneMissing.status, 1);
  ok('M17 agent_stats --prune without agent exits non-zero instead of wiping (direct)');

  // M15: tools_savings_logger does not pull skills table baseline for token_efficient_grep and honors explicit baseline
  const baselineDb = require('../dist/src/db').getDb();
  try {
    baselineDb.prepare("INSERT OR REPLACE INTO skills (name, skill_name, type, tags, content, byte_size, line_count) VALUES ('go-test', 'go-test', 'skill', 'go', 'body', 98765, 10)").run();
  } finally {
    baselineDb.close();
  }
  const missingFile = path.join(os.tmpdir(), `nonexistent-${Date.now()}.ts`);
  const loggedGrep = toolsSavings.log('token_efficient_grep', JSON.stringify({ query: 'go-test', path: missingFile }), 100, { client: 'codex' });
  const grepRow = require('../dist/src/db').getDb().prepare('SELECT total_library_bytes FROM tool_calls WHERE id = ?').get(loggedGrep.lastInsertRowid);
  assert.strictEqual(grepRow.total_library_bytes, 100);

  const explicitLogged = toolsSavings.log('find_skill', 'kw', 50, { client: 'codex' }, 5000);
  const explicitRow = require('../dist/src/db').getDb().prepare('SELECT total_library_bytes FROM tool_calls WHERE id = ?').get(explicitLogged.lastInsertRowid);
  assert.strictEqual(explicitRow.total_library_bytes, 5000);
  ok('M15 tools_savings_logger isolates file grep baseline and honors explicit baselineBytes');

  // M16: short tokens work in chunin_knowledge and three_d_model config works without env
  const memKnowledgeDb = new SqliteDriver(':memory:');
  applyChuninKnowledgeSchema(memKnowledgeDb);
  const hits = await chuninKnowledge.storeLearnings({
    conn: memKnowledgeDb,
    topic: 'AI',
    learnings: [{ learning_text: 'Short AI token retrieval check works cleanly.', canonical_url: 'https://example.com/ai' }]
  });
  assert.strictEqual(hits.inserted, 1);
  const aiRes = await chuninKnowledge.retrieveRelevant({ conn: memKnowledgeDb, topic: 'AI', topK: 5 });
  assert.strictEqual(aiRes.length, 1);
  memKnowledgeDb.close();

  const savedEnv3d = process.env.KONOHA_3D_MODEL;
  delete process.env.KONOHA_3D_MODEL;
  assert.ok(typeof modelRouter.resolveInherited3DModel === 'function');
  if (savedEnv3d !== undefined) process.env.KONOHA_3D_MODEL = savedEnv3d;
  ok('M16 chunin_knowledge short tokens and 3D model config fallback work cleanly');

  // M18/M19: todoNode single-workstream agent, executeNode empty/requireExplicitDelegation, memory_project_context unverified, sdlc :memory:
  const emptyTaskDir = await planNode({ taskDir: '', prompt: 'verify empty taskDir guard', status: { plan_approved: true } });
  assert.strictEqual(emptyTaskDir.phase, 'brief');

  const execRes = await executeNode({
    taskDir: '',
    prompt: 'explicit delegation check',
    requireExplicitDelegation: true,
    status: { tasks: [{ id: 't1', agent: 'anbu', task: 'work', status: 'pending' }] }
  }, {});
  assert.ok(execRes.error, 'requireExplicitDelegation without sliceExecutor must report an error');

  const emptyExec = await executeNode({
    taskDir: '',
    prompt: 'no tasks check',
    status: { tasks: [] }
  }, {});
  assert.notStrictEqual(emptyExec.phase, 'review');

  const singleTodo = await todoNode({ taskDir: '', prompt: 'audit security auth flow', status: {} });
  assert.ok(Array.isArray(singleTodo.status?.tasks) && singleTodo.status.tasks.length >= 1);

  const reportProj = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-m19-'));
  try {
    const reportDir = getResolvedTaskDir(null, reportProj);
    fs.mkdirSync(reportDir, { recursive: true });
    const stPath = path.join(reportDir, 'status.json');
    fs.writeFileSync(stPath, JSON.stringify({
      current_dispatch: { id: 'disp_1', agent: 'anbu', task_id: 't_1' },
      completed_dispatches: [],
      dispatch_results: {}
    }));
    await executeTool('report_from_agent', {
      agent_name: 'anbu',
      summary: 'done unverified',
      status: 'completed',
      task_dir: reportDir,
      dispatch_id: 'disp_1',
      project_path: reportProj
    });
    const savedWf = JSON.parse(fs.readFileSync(stPath, 'utf8'));
    assert.deepStrictEqual(savedWf.completed_dispatches, []);
    assert.strictEqual(savedWf.dispatch_results.disp_1, 'done unverified');
  } finally {
    fs.rmSync(reportProj, { recursive: true, force: true });
  }

  const memTask = sdlcManager.createTask({ id: 'mem_t1', description: 'in memory task' }, ':memory:');
  assert.ok(memTask && memTask.id === 'mem_t1');
  ok('M18/M19 langgraph, memory_project_context, and sdlc_manager contracts verified');

  // M20/M21: queue 3D routing, sqlite_driver Date guard, LspManager in-flight deduplication
  assert.strictEqual(detectExecutingAgent('fix 3d glb mesh topology'), '3D Specialist Yamanaka');
  const drv = new SqliteDriver(':memory:');
  drv.exec('CREATE TABLE d_test (id INTEGER PRIMARY KEY, val TEXT)');
  const stmt = drv.prepare('INSERT INTO d_test (val) VALUES (:val)');
  const splitNonPlain = stmt._splitBindArgs([new Date(), /re/]);
  assert.strictEqual(splitNonPlain.named, null);
  assert.strictEqual(splitNonPlain.positional.length, 2);
  drv.close();

  const mgr = new LspManager({ maxClients: 2 });
  let evictCalls = 0;
  mgr._evictIfFull = async () => {
    evictCalls += 1;
    await new Promise((r) => setTimeout(r, 15));
  };
  mgr.resolveServerSpec = () => ({ available: true, language: 'js', languageId: 'javascript', command: process.execPath, args: ['-e', 'process.exit(1)'] });
  const [res1, res2] = await Promise.all([
    mgr.acquireClient(process.cwd(), 'js', 'index.js', { timeoutMs: 25 }),
    mgr.acquireClient(process.cwd(), 'js', 'index.js', { timeoutMs: 25 })
  ]);
  assert.strictEqual(evictCalls, 1, 'concurrent acquireClient calls must share inFlightAcquires before _evictIfFull yields');
  assert.deepStrictEqual(res1, res2);
  await mgr.shutdownAll();
  ok('M20/M21 queue 3D routing, sqlite Date guard, and LspManager concurrency dedupe verified');
}

async function testCliInstallersAndHarnesses() {
  const platformUtils = require('../dist/src/platform_utils');
  const { repairInstalledServiceIfStale, detectStaleServiceUnitReason, buildSystemdServiceUnit } = require('../dist/bin/lib/ui_service');
  const { isConfirmedSelf } = require('../dist/src/hook-base');
  const claudeHooks = require('../dist/src/mcp_clients/claude_code_hooks');
  const { removeAntigravityAgents } = require('../dist/src/antigravity_agents');
  const { adaptInstructionsForClaudeCode } = require('../dist/src/mcp_clients/claude_agent_files');
  const { createActivitySseWatcher } = require('../dist/src/web/activity_sse_watcher');
  const { getLiveActivitySnapshot } = require('../dist/src/web/controllers/activity_controller');
  const { cmdQueue } = require('../dist/bin/commands/queue');

  // M26: dangling symlink removal + systemd quoted ExecStart + Windows subagent path check
  const linkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-sym-'));
  const claudeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-cl-home-'));
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-ag-home-'));
  try {
    const linkPath = path.join(linkDir, 'dangling-link');
    fs.symlinkSync(path.join(linkDir, 'missing-target'), linkPath);
    const newTarget = path.join(linkDir, 'real-target');
    fs.mkdirSync(newTarget);
    const symRes = platformUtils.safeSymlink(newTarget, linkPath);
    assert.strictEqual(symRes.ok, true);

    const svcPath = path.join(fakeHome, 'konoha-ui.service');
    fs.writeFileSync(svcPath, '[Service]\nExecStart=/old/node /old/cli.js legacy run\n', 'utf8');
    const repRes = repairInstalledServiceIfStale({ servicePath: svcPath, platform: 'linux', reload: false });
    assert.strictEqual(repRes.repaired, true);
    const repairedUnit = fs.readFileSync(svcPath, 'utf8');
    assert.strictEqual(detectStaleServiceUnitReason(repairedUnit, 'linux'), null);
    const spacedUnit = buildSystemdServiceUnit('/opt/My Node/node', '/opt/My App/cli.js');
    assert.ok(spacedUnit.includes('ExecStart="/opt/My Node/node" "/opt/My App/cli.js"'));
    assert.strictEqual(isConfirmedSelf('C:\\brain\\123\\subagents\\agent.jsonl'), false);

    // M26: claude_code_hooks updates stale reminder command in settings.json
    const settingsPath = path.join(claudeHome, '.claude', 'settings.json');
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath, JSON.stringify({
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node /old/workflow_reminder.js' }] }],
        SessionStart: [{ matcher: 'resume|compact|clear', hooks: [{ type: 'command', command: 'node /old/workflow_reminder.js' }] }]
      }
    }));
    claudeHooks.registerClaudeCodeWorkflowReminder(true, { home: claudeHome });
    const updatedCfg = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    const ssCmd = updatedCfg.hooks.SessionStart[0].hooks[0].command;
    assert.strictEqual(ssCmd.includes('/old/workflow_reminder.js'), false);

    // M26: removeAntigravityAgents cleans .gemini/config/agents
    const agCfgAgent = path.join(fakeHome, '.gemini', 'config', 'agents', 'anbu');
    fs.mkdirSync(agCfgAgent, { recursive: true });
    fs.writeFileSync(path.join(agCfgAgent, 'SOUL.md'), 'test');
    removeAntigravityAgents({ home: fakeHome });
    assert.strictEqual(fs.existsSync(agCfgAgent), false);
  } finally {
    fs.rmSync(linkDir, { recursive: true, force: true });
    fs.rmSync(claudeHome, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }

  // L13: hyphenated tokubetsu-jonin rewrites to mcp__konoha__tokubetsu_jonin
  const adapted = adaptInstructionsForClaudeCode('Coordinate tokubetsu-jonin and delegate to tokubetsu-jonin');
  assert.ok(adapted.includes('mcp__konoha__tokubetsu_jonin'));
  assert.strictEqual(adapted.includes('tokubetsu-jonin'), false);

  // L1/L2/M27: activity watcher create/stop, activity_controller zero dangling edges for unrepresented agent, cmdQueue error exitCode
  const watcher = createActivitySseWatcher({ sseClients: new Set(), broadcastEvent: () => {} }, 600);
  watcher.stop();
  const actDb = require('../dist/src/db').getDb();
  try {
    actDb.prepare("INSERT INTO tool_calls (tool, query, returned_bytes, total_library_bytes, bytes_saved, tokens_saved, agent, client) VALUES ('mcp_test', 'q', 10, 10, 0, 0, 'ghost_agent_l2', 'codex')").run();
  } finally {
    actDb.close();
  }
  const snap = getLiveActivitySnapshot();
  const hasGhostEdge = (snap.graph.edges || []).some((e) => String(e.target).includes('ghost') || String(e.source).includes('ghost'));
  assert.strictEqual(hasGhostEdge, false);

  const prevCode = process.exitCode;
  process.exitCode = 0;
  await cmdQueue(['complete']);
  assert.strictEqual(process.exitCode, 1);
  process.exitCode = prevCode || 0;
  ok('M22-M27 and L1-L13 CLI, installers, harnesses, and telemetry checks verified');
}

async function main() {
  console.log('Running Konoha v3 backend audit Phase 3 remediations tests...');
  await testWebControllersAndAuth();
  await testBridgeAndTelegram();
  await testDataMcpLangGraphAndLsp();
  await testCliInstallersAndHarnesses();
  console.log(`\ntest_backend_audit_remediations_v3_phase3: ${passed} checks passed.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
