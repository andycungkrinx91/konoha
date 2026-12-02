#!/usr/bin/env node
/**
 * Integration tests for the Konoha Realtime Agent Harness, Squads/Handoffs,
 * Server Telemetry (monitorEventLoopDelay/CPU/mem), Coalesced Disk Sync,
 * OpenBot Workspace Agent Attribution, and Rich SSE Push (/api/v1/events).
 */
'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');

function openSseClient(port, token) {
  return new Promise<ReturnType<typeof JSON.parse>>((resolve, reject) => {
    const events: Record<string, unknown>[] = [];
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: '/api/v1/events',
      method: 'GET',
      headers: { 'x-konoha-web-token': token }
    }, (res) => {
      let buffer = '';
      let currentEvent = 'message';
      let currentData = '';
      let connected = false;

      const flushFrame = () => {
        if (!currentData) {
          currentEvent = 'message';
          return;
        }
        let parsed = currentData;
        try { parsed = JSON.parse(currentData); } catch (_) { /* raw text frame */ }
        const frame = { event: currentEvent, data: parsed };
        events.push(frame);
        if (!connected && currentEvent === 'connected') {
          connected = true;
          resolve({
            req,
            res,
            events,
            waitFor: (predicate, timeoutMs = 4000) => new Promise<ReturnType<typeof JSON.parse>>((resWait, rejWait) => {
              const existing = events.find(predicate);
              if (existing) { resWait(existing); return; }
              const start = Date.now();
              const timer = setInterval(() => {
                const match = events.find(predicate);
                if (match) { clearInterval(timer); resWait(match); return; }
                if (Date.now() - start > timeoutMs) {
                  clearInterval(timer);
                  rejWait(new Error(`Timed out waiting for SSE frame. Received: ${JSON.stringify(events.slice(-6))}`));
                }
              }, 25);
            })
          });
        }
        currentEvent = 'message';
        currentData = '';
      };

      res.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        let nlIdx = buffer.indexOf('\n');
        while (nlIdx !== -1) {
          const rawLine = buffer.slice(0, nlIdx).replace(/\r$/, '');
          buffer = buffer.slice(nlIdx + 1);
          if (rawLine === '') {
            flushFrame();
          } else if (rawLine.startsWith('event:')) {
            currentEvent = rawLine.slice(6).trim();
          } else if (rawLine.startsWith('data:')) {
            const payload = rawLine.slice(5).trim();
            currentData = currentData ? `${currentData}\n${payload}` : payload;
          }
          nlIdx = buffer.indexOf('\n');
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function getJson(port, token, reqPath) {
  return new Promise<ReturnType<typeof JSON.parse>>((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method: 'GET',
      headers: { 'x-konoha-web-token': token }
    }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c.toString('utf8'); });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(body) }); }
        catch (err) { reject(new Error(`Invalid JSON (${res.statusCode}): ${body} (${(err instanceof Error ? err.message : String(err))})`)); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function sendJsonRpcLines(entryPath, env, messages, timeoutMs = 15000) {
  return new Promise<ReturnType<typeof JSON.parse>>((resolve, reject) => {
    const child = spawn(process.execPath, [entryPath], { cwd: REPO_ROOT, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Timed out waiting for ${entryPath}. stderr=${stderr}`));
    }, timeoutMs);
    child.stdout.on('data', (c) => { stdout += c.toString('utf8'); });
    child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    for (const msg of messages) child.stdin.write(`${JSON.stringify(msg)}\n`);
    child.stdin.end();
  });
}

async function run() {
  const prevEnv = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    KONOHA_DB_PATH: process.env.KONOHA_DB_PATH,
    KONOHA_LIVE_AGENTS_DIR: process.env.KONOHA_LIVE_AGENTS_DIR,
    ANTIGRAVITY_APP_DATA_DIR: process.env.ANTIGRAVITY_APP_DATA_DIR,
    ANTIGRAVITY_CONVERSATION_ID: process.env.ANTIGRAVITY_CONVERSATION_ID,
    OPENBOT_AGENT_PROCESS: process.env.OPENBOT_AGENT_PROCESS,
    KONOHA_TEST_ALLOW_APPDATA: process.env.KONOHA_TEST_ALLOW_APPDATA,
    KONOHA_AGENT: process.env.KONOHA_AGENT,
    OPENBOT_AGENT_NAME: process.env.OPENBOT_AGENT_NAME,
    ACTIVE_CLIENT: process.env.ACTIVE_CLIENT
  };

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_harness_test_'));
  const dbPath = path.join(tempRoot, 'konoha.db');
  const liveDir = path.join(tempRoot, 'live_agents');
  const appDataDir = path.join(tempRoot, 'antigravity-acp');
  const anbuWs = path.join(tempRoot, 'OpenBot', 'Agents', 'agent-3c9d97a7-9c0c-4f8a-8b25-ba7893df3ffd');
  const kageWs = path.join(tempRoot, 'OpenBot', 'Agents', 'agent-20d9ccca-b3b2-4496-a725-71da43fd0f15');
  fs.mkdirSync(anbuWs, { recursive: true });
  fs.mkdirSync(kageWs, { recursive: true });

  const writeAcpTranscript = (convId, agentUuid, agentName) => {
    const logsDir = path.join(appDataDir, 'brain', convId, '.system_generated', 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    fs.writeFileSync(path.join(logsDir, 'transcript_full.jsonl'), JSON.stringify({
      type: 'USER_INPUT',
      content: `<agent_profile>\n{"id":"${agentUuid}","name":"${agentName}"}\n</agent_profile>\n`
    }) + '\n', 'utf8');
  };
  writeAcpTranscript('conv-anbu', 'agent-3c9d97a7-9c0c-4f8a-8b25-ba7893df3ffd', 'Anbu');
  writeAcpTranscript('conv-kage', 'agent-20d9ccca-b3b2-4496-a725-71da43fd0f15', 'Kage');

  process.env.HOME = tempRoot;
  process.env.USERPROFILE = tempRoot;
  process.env.KONOHA_DB_PATH = dbPath;
  process.env.KONOHA_LIVE_AGENTS_DIR = liveDir;
  process.env.ANTIGRAVITY_APP_DATA_DIR = appDataDir;
  process.env.KONOHA_TEST_ALLOW_APPDATA = '1';
  delete process.env.ANTIGRAVITY_CONVERSATION_ID;
  delete process.env.KONOHA_AGENT;
  delete process.env.OPENBOT_AGENT_NAME;
  process.env.ACTIVE_CLIENT = 'antigravity';

  const db = require('../dist/src/db');
  const initConn = db.getConnection();
  db.setupSchema(initConn);
  initConn.close();
  const runtimeState = require('@konoha/kernel').runtimeState;
  const profiles = require('../dist/src/client_detection_profiles');
  const clientDetection = require('../dist/src/client_detection');
  const liveActivity = require('../dist/src/live_activity_state');
  const toolDispatch = require('../dist/src/mcp/tool_dispatch');
  const activityCtrl = require('../dist/src/web/controllers/activity_controller');
  const activityTelemetry = require('../dist/src/web/controllers/activity_telemetry');
  const { createActivitySseWatcher } = require('../dist/src/web/activity_sse_watcher');
  const { startWebServer } = require('../dist/src/web_server');

  let srv: ReturnType<typeof JSON.parse> = null;
  let sseConn: ReturnType<typeof JSON.parse> = null;

  try {
    console.log('Running realtime activity harness tests...');

    // OpenBot workspace agent-<uuid> detection and MCP stdio attribution without ANTIGRAVITY_CONVERSATION_ID
    profiles.resetOpenBotProfileCache();
    liveActivity.resetLiveActivityMemory();
    process.env.OPENBOT_AGENT_PROCESS = '1';
    runtimeState.setWorkspaceRoot(anbuWs);
    assert.strictEqual(clientDetection.detectActiveAgent(), 'anbu', 'Anbu OpenBot workspace must resolve to anbu');

    runtimeState.setWorkspaceRoot(kageWs);
    assert.strictEqual(clientDetection.detectActiveAgent(), 'kage', 'Kage OpenBot workspace must resolve to kage without cross-hijack');

    runtimeState.setWorkspaceRoot(tempRoot);
    assert.strictEqual(clientDetection.detectActiveAgent(), null, 'Generic workspace without convId must still stay null');

    const mcpEntry = path.join(REPO_ROOT, 'dist', 'src', 'file_tools_mcp.js');
    const mcpRes = await sendJsonRpcLines(mcpEntry, {
      ...process.env,
      OPENBOT_AGENT_PROCESS: '1',
      KONOHA_DB_PATH: dbPath,
      KONOHA_LIVE_AGENTS_DIR: liveDir,
      ANTIGRAVITY_APP_DATA_DIR: appDataDir,
      KONOHA_TEST_ALLOW_APPDATA: '1'
    }, [
      {
        jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: '2024-11-05', clientInfo: { name: 'antigravity', version: '1.0' }, capabilities: {}, rootUri: `file://${anbuWs}` }
      },
      { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'find_skill', arguments: { keyword: 'nonexistent-topic-xyz' } } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'file_info', arguments: { path: path.join(REPO_ROOT, 'package.json') } } }
    ]);
    assert.strictEqual(mcpRes.code, 0, `MCP exit=${mcpRes.code}: ${mcpRes.stderr}`);

    const mcpRows = (() => {
      const c = db.getConnection();
      try {
        return c.prepare('SELECT tool, agent FROM tool_calls ORDER BY id ASC').all();
      } finally {
        c.close();
      }
    })();
    assert.strictEqual(mcpRows.length, 2, `Expected 2 MCP calls logged, got ${JSON.stringify(mcpRows)}`);
    assert.strictEqual(mcpRows[0].agent, 'anbu', 'Self-logging find_skill must resolve to OpenBot caller anbu, never empty string');
    assert.strictEqual(mcpRows[1].agent, 'anbu', 'file_info in Anbu OpenBot workspace must attribute to anbu, not default genin');
    console.log('  ✓ OpenBot workspace agent attribution & MCP stdio zero-empty-agent verified');

    // In-process liveActivityEvents bus and coalesced disk writes
    liveActivity.resetLiveActivityMemory();
    const emitted: unknown[] = [];
    const onBus = (ev) => emitted.push(ev);
    liveActivity.liveActivityEvents.on('activity', onBus);

    const origWriteFileSync = fs.writeFileSync;
    let writeCount = 0;
    fs.writeFileSync = function patchedWrite(...args) {
      if (typeof args[0] === 'string' && args[0].startsWith(liveDir)) writeCount += 1;
      return origWriteFileSync.apply(this, args);
    };
    try {
      for (let i = 0; i < 40; i++) {
        const tok = liveActivity.beginLiveToolExecution({ agent: 'anbu', tool: 'code_search', sessionId: 'sess-loop' });
        liveActivity.endLiveToolExecution(tok, true);
      }
    } finally {
      fs.writeFileSync = origWriteFileSync;
    }
    assert.ok(emitted.length >= 80, `Expected immediate in-process events for loop (${emitted.length})`);
    assert.ok(writeCount <= 4, `Expected coalesced disk writes <= 4 for rapid burst, got ${writeCount}`);
    liveActivity.flushPendingDiskWrites();
    liveActivity.liveActivityEvents.off('activity', onBus);
    liveActivity.resetLiveActivityMemory();
    console.log('  ✓ in-process EventEmitter bus & coalesced disk writes verified');

    // Squad mapping for all 9 ninjas, harness states, operations counts, and direct handoffs
    assert.strictEqual(activityTelemetry.resolveNinjaSquad('tokubetsu').squad, 'command');
    assert.strictEqual(liveActivity.recordLiveAgentState('anbu', 'working', { tool: 'code_search', sessionId: 's1' }), true);
    assert.strictEqual(liveActivity.recordLiveAgentState('sannin', 'waiting_for_user', { tool: 'sannin', detail: 'Gate 1 approval' }), true);
    assert.strictEqual(liveActivity.recordLiveAgentState('jonin', 'needs_look', { tool: 'qa_e2e_run', reason: 'E2E assertion' }), true);
    const handoff = liveActivity.recordLiveAgentHandoff('sannin', 'anbu', { tool: 'anbu', detail: 'Fix SSE telemetry' });
    assert.ok(handoff && handoff.from_agent === 'sannin' && handoff.to_agent === 'anbu');

    // Negative / invalid input paths
    assert.strictEqual(liveActivity.recordLiveAgentState('rogue_ninja', 'working'), false, 'Unknown agent must be rejected');
    assert.strictEqual(liveActivity.recordLiveAgentState('anbu', 'totally_invalid_state'), false, 'Invalid state must be rejected');
    assert.strictEqual(liveActivity.recordLiveAgentHandoff('anbu', 'anbu', 'self'), null, 'Self-handoff must be rejected');
    assert.strictEqual(liveActivity.recordLiveAgentHandoff('unknown', 'anbu', 'bad'), null, 'Unknown source handoff must be rejected');

    const snap = activityCtrl.getLiveActivitySnapshot({ windowMinutes: 60, limit: 60 });
    const agentNodes = snap.graph.nodes.filter((n) => n.type === 'agent');
    const expectedSquads = {
      sannin: 'command', kage: 'command', 'tokubetsu-jonin': 'command',
      anbu: 'engineering', jonin: 'engineering', yamanaka: 'engineering',
      chunin: 'intel', genin: 'intel',
      akatsuki: 'security'
    };
    for (const [id, expectedSquad] of Object.entries(expectedSquads)) {
      const node = agentNodes.find((n) => n.key === id);
      assert.ok(node, `Missing canonical ninja node: ${id}`);
      assert.strictEqual(node.squad, expectedSquad, `${id} must map to squad ${expectedSquad}`);
      assert.strictEqual(node.island, expectedSquad, `${id} island must match ${expectedSquad}`);
    }
    assert.strictEqual(snap.operations.working, 1);
    assert.strictEqual(snap.operations.waiting_for_user, 1);
    assert.strictEqual(snap.operations.needs_look, 1);
    assert.strictEqual(snap.operations.team_load, 3);
    assert.strictEqual(snap.operations.total_agents, 9);
    assert.strictEqual(snap.operations.standby, 6);
    assert.ok(snap.handoffs.some((h) => h.from_agent === 'sannin' && h.to_agent === 'anbu' && h.active));
    assert.ok(snap.graph.edges.some((e) => e.kind === 'handoff' && e.source === 'agent:sannin' && e.target === 'agent:anbu' && e.active));
    assert.strictEqual(liveActivity.recordLiveAgentState('anbu', 'standby'), true);
    assert.strictEqual(liveActivity.recordLiveAgentState('sannin', 'standby'), true);
    assert.strictEqual(liveActivity.recordLiveAgentState('jonin', 'standby'), true);
    liveActivity.clearLiveAgentHandoffs();

    // Error tool execution marks needs_look (both direct lifecycle and tool_dispatch structured error)
    const errTok = liveActivity.beginLiveToolExecution({ agent: 'anbu', tool: 'tool_dispatch_err', sessionId: 's-err' });
    liveActivity.endLiveToolExecution(errTok, true, { needsLook: true, detail: 'Missing task_id' });
    const errSnap = activityCtrl.getLiveActivitySnapshot({ windowMinutes: 60, limit: 60 });
    const anbuErrNode = errSnap.graph.nodes.find((n) => n.key === 'anbu');
    assert.strictEqual(anbuErrNode.harness_state, 'needs_look');
    assert.strictEqual(errSnap.operations.needs_look, 1);
    liveActivity.recordLiveAgentState('anbu', 'standby');

    runtimeState.setWorkspaceRoot(anbuWs);
    const dispatchErrRaw = await toolDispatch.executeTool('get_task_evidence', {});
    const dispatchErrParsed = JSON.parse(dispatchErrRaw);
    assert.ok(dispatchErrParsed.error, 'get_task_evidence without task_id must return structured error');
    const errSnap2 = activityCtrl.getLiveActivitySnapshot({ windowMinutes: 60, limit: 60 });
    const anbuErrNode2 = errSnap2.graph.nodes.find((n) => n.key === 'anbu');
    assert.strictEqual(anbuErrNode2.harness_state, 'needs_look', 'Structured error in tool_dispatch must transition caller to needs_look');
    liveActivity.recordLiveAgentState('anbu', 'standby');
    runtimeState.setWorkspaceRoot(REPO_ROOT);

    // SDLC waiting gate and recent error task classification
    const gateConn = db.getConnection();
    const recentIso = new Date().toISOString().replace('T', ' ').slice(0, 19);
    const oldIso = new Date(Date.now() - 45 * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19);
    try {
      gateConn.prepare(`
        INSERT OR REPLACE INTO sdlc_tasks (id, description, status, project_path, evidence, client, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run('task-gate2', 'Awaiting signoff', 'pending_human_signoff', tempRoot, JSON.stringify({ agent: 'kage' }), 'antigravity', recentIso, recentIso);
      gateConn.prepare(`
        INSERT OR REPLACE INTO sdlc_tasks (id, description, status, project_path, evidence, client, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run('task-stale-fail', 'Old failure', 'failed', tempRoot, JSON.stringify({ agent: 'genin' }), 'antigravity', oldIso, oldIso);
    } finally {
      gateConn.close();
    }
    const gateSnap = activityCtrl.getLiveActivitySnapshot({ windowMinutes: 60, limit: 60 });
    const kageGateNode = gateSnap.graph.nodes.find((n) => n.key === 'kage');
    const geninStaleFailNode = gateSnap.graph.nodes.find((n) => n.key === 'genin');
    assert.strictEqual(kageGateNode.harness_state, 'waiting_for_user');
    assert.strictEqual(kageGateNode.active, false);
    assert.strictEqual(gateSnap.operations.waiting_for_user, 1);
    assert.strictEqual(geninStaleFailNode.harness_state, 'standby', 'Stale >30m failed SDLC task must remain standby');
    console.log('  ✓ squads, harness states, operations counts, handoffs, and negative guards verified');

    // Rich SSE /api/v1/events push, server metrics telemetry, active_sessions propagation, and clean watcher shutdown
    srv = await startWebServer({ port: 0, host: '127.0.0.1' });
    const actualPort = srv!.server.address().port;
    sseConn = await openSseClient(actualPort, srv!.token);
    const connectedEv = sseConn.events.find((e) => e.event === 'connected');
    assert.ok(connectedEv && connectedEv.data && connectedEv.data.server, 'connected frame must include server metrics');
    assert.strictEqual(typeof connectedEv.data.server.rss_mb, 'number');

    liveActivity.recordLiveAgentState('chunin', 'working', { tool: 'web_search', sessionId: 's-sse' });
    liveActivity.recordLiveAgentHandoff('sannin', 'chunin', { tool: 'chunin', detail: 'Research' });

    const activityEv = await sseConn.waitFor(
      (e) => e.event === 'agent_activity_updated' && Array.isArray(e.data?.live_agents) && e.data.live_agents.includes('chunin')
    );
    assert.ok(Number.isInteger(activityEv.data.seq) && activityEv.data.seq >= 1, 'SSE activity payload must include seq');
    assert.ok(activityEv.data.operations && activityEv.data.operations.working >= 1, 'SSE payload must include operations');
    assert.ok(activityEv.data.server && typeof activityEv.data.server.delay_ms === 'number', 'SSE payload must include server metrics');
    assert.ok(Array.isArray(activityEv.data.handoffs) && activityEv.data.handoffs.length >= 1, 'SSE payload must include handoffs');

    const metricsEv = await sseConn.waitFor((e) => e.event === 'server_metrics_updated', 4500);
    assert.ok(metricsEv.data && typeof metricsEv.data.server?.cpu_pct === 'number');
    assert.ok(metricsEv.data.server.heap_mb > 0 && metricsEv.data.server.rss_mb > 0);
    assert.ok(metricsEv.data.server.delay_ms >= 0 && metricsEv.data.server.active_connections >= 1);

    // SQLite active_sessions change also triggers an SSE activity push
    const countBeforeSess = sseConn.events.length;
    const sessConn = db.getConnection();
    try {
      sessConn.prepare(`
        INSERT OR REPLACE INTO active_sessions (client, workspace_root, session_id, project_hash, last_active_at)
        VALUES ('antigravity', ?, 'sess-sse-watch-check', 'hash1', datetime('now'))
      `).run(anbuWs);
    } finally {
      sessConn.close();
    }
    const sessPush = await sseConn.waitFor(
      (e) => e.event === 'agent_activity_updated' && sseConn.events.indexOf(e) >= countBeforeSess,
      3500
    );
    assert.strictEqual(sessPush.event, 'agent_activity_updated');

    const apiRes = await getJson(actualPort, srv!.token, '/api/v1/activity/live?window=60&limit=60');
    assert.strictEqual(apiRes.status, 200);
    assert.ok(apiRes.data.server && apiRes.data.operations && Array.isArray(apiRes.data.handoffs));

    // Clean standalone watcher shutdown leaves zero leaked liveActivityEvents listeners
    const listenersBefore = liveActivity.liveActivityEvents.listenerCount('activity');
    const isolatedWatcher = createActivitySseWatcher({ sseClients: new Set(), broadcastEvent: () => {} }, 500, 1000);
    isolatedWatcher.start();
    assert.strictEqual(liveActivity.liveActivityEvents.listenerCount('activity'), listenersBefore + 1);
    isolatedWatcher.stop();
    assert.strictEqual(liveActivity.liveActivityEvents.listenerCount('activity'), listenersBefore, 'watcher.stop must remove listener cleanly');
    console.log('  ✓ rich SSE push, server telemetry heartbeat, REST contract, and watcher cleanup verified');

    console.log('All test_realtime_activity_harness tests passed!');
  } finally {
    liveActivity.resetLiveActivityMemory();
    liveActivity.clearSessionAgentOverride();
    liveActivity.clearLiveAgentPid(process.pid);
    activityTelemetry.stopServerTelemetryMonitor();
    if (sseConn && sseConn.req) sseConn.req.destroy();
    if (srv) await srv.stop();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
