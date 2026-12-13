#!/usr/bin/env node
// DB isolation: keep all test writes out of ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');
'use strict';

/**
 * Regression suite for realtime Agent Activity & specialist attribution:
 * - No false WORKING status from stale calls (>25s), idx<6/idx<3, or pending approval tasks
 * - Live in-flight MCP heartbeats (live_agents/) light up @chunin immediately without lighting @sannin
 * - Accurate specialist attribution + zero duplicate tool_calls rows for self-logging tools
 * - OpenBot ANTIGRAVITY_APP_DATA_DIR <agent_profile> parsing and non-hijacking guard
 * - Automatic SSE /api/v1/events push on live_agents and SQLite WAL mutations
 * - Real file_tools_mcp stdio child lifecycle writes & cleans up heartbeats
 */

const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const db = require('../dist/src/db');
const liveActivity = require('@konoha/kernel');
const clientDetection = require('../dist/src/client_detection');
const savingsLogger = require('../dist/src/tools_savings_logger');
const { getLiveActivitySnapshot } = require('../dist/src/web/controllers/activity_controller');
const { startWebServer } = require('../dist/src/web_server');

const REPO_ROOT = path.resolve(__dirname, '..');

function isoSecondsAgo(secondsAgo) {
  return new Date(Date.now() - secondsAgo * 1000).toISOString().replace('T', ' ').slice(0, 19);
}

function sendJsonRpcLines(entryPath, env, messages) {
  return new Promise<ReturnType<typeof JSON.parse>>((resolve, reject) => {
    const child = spawn(process.execPath, [entryPath], {
      cwd: REPO_ROOT,
      env,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    const responses: ReturnType<typeof JSON.parse>[] = [];
    let settled = false;
    let nextIdx = 0;

    const sendNextBatch = () => {
      while (nextIdx < messages.length) {
        const msg = messages[nextIdx++];
        child.stdin.write(JSON.stringify(msg) + '\n');
        // Wait for each request's response before dispatching the next request so
        // concurrent MCP handlers (e.g. async find_skill vs sync file_info) log in turn order.
        if (msg.id !== undefined) return;
      }
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      reject(new Error(`MCP stdio timeout. stderr=${stderr}`));
    }, 15000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      const lines = stdout.split('\n');
      stdout = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          responses.push(JSON.parse(line));
        } catch (err) {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            child.kill('SIGTERM');
            reject(new Error(`Invalid JSON line from MCP: ${line} (${(err instanceof Error ? err.message : String(err))})`));
          }
          return;
        }
        sendNextBatch();
      }
      if (responses.length >= messages.filter((m) => m.id !== undefined).length && !settled) {
        child.stdin.end();
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, responses, stderr });
    });

    sendNextBatch();
  });
}

function openSseClient(port, token) {
  return new Promise<ReturnType<typeof JSON.parse>>((resolve, reject) => {
    const events: ReturnType<typeof JSON.parse>[] = [];
    const waiters: ReturnType<typeof JSON.parse>[] = [];
    let buffer = '';
    let connectedResolved = false;

    const req = http.get({
      hostname: '127.0.0.1',
      port,
      path: '/api/v1/events',
      headers: {
        'X-Konoha-Web-Token': token,
        Accept: 'text/event-stream'
      }
    }, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`SSE expected 200, got ${res.statusCode}`));
        return;
      }
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buffer += chunk;
        let idx;
        while ((idx = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          let eventName = 'message';
          let dataRaw = '';
          for (const line of frame.split('\n')) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataRaw += line.slice(5).trim();
          }
          let parsed = dataRaw;
          try { parsed = JSON.parse(dataRaw); } catch (err) { parsed = dataRaw; }
          const ev = { event: eventName, data: parsed };
          events.push(ev);
          if (eventName === 'connected' && !connectedResolved) {
            connectedResolved = true;
            resolve({ req, res, events, waitFor: waitForEvent });
          }
          for (let i = waiters.length - 1; i >= 0; i--) {
            if (waiters[i].pred(ev)) {
              const w = waiters.splice(i, 1)[0];
              clearTimeout(w.timer);
              w.resolve(ev);
            }
          }
        }
      });
    });

    function waitForEvent(pred, timeoutMs = 4500) {
      const existing = events.find(pred);
      if (existing) return Promise.resolve(existing);
      return new Promise<ReturnType<typeof JSON.parse>>((resWait, rejWait) => {
        const entry = {
          pred,
          resolve: resWait,
          timer: setTimeout(() => {
            const idx = waiters.indexOf(entry);
            if (idx !== -1) waiters.splice(idx, 1);
            rejWait(new Error(`Timed out waiting for SSE event. Seen: ${JSON.stringify(events)}`));
          }, timeoutMs)
        };
        waiters.push(entry);
      });
    }

    req.on('error', (err) => {
      if (!connectedResolved) reject(err);
    });
  });
}

async function run() {
  console.log('Running test_realtime_activity_telemetry tests...');
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-rt-activity-'));
  const prevAppData = process.env.ANTIGRAVITY_APP_DATA_DIR;
  const prevConvId = process.env.ANTIGRAVITY_CONVERSATION_ID;
  const prevOpenBot = process.env.OPENBOT_AGENT_PROCESS;
  const prevAllowAppData = process.env.KONOHA_TEST_ALLOW_APPDATA;
  const prevClient = process.env.ACTIVE_CLIENT;
  const prevLiveDir = process.env.KONOHA_LIVE_AGENTS_DIR;
  const prevAgent = process.env.KONOHA_AGENT;
  const prevHome = process.env.HOME;

  let srv: ReturnType<typeof JSON.parse> = null;
  let sseConn: ReturnType<typeof JSON.parse> = null;

  try {
    process.env.KONOHA_LIVE_AGENTS_DIR = path.join(tempRoot, 'live_agents');
    liveActivity.clearSessionAgentOverride();
    liveActivity.clearLiveAgentPid(process.pid);

    const conn = db.getConnection();
    db.setupSchema(conn);
    conn.close();

    // Unit attribution & logger persistence
    assert.strictEqual(liveActivity.resolveAttributedAgent(null, 'web_search', 'query=docs'), 'chunin');
    assert.strictEqual(liveActivity.resolveAttributedAgent('unattributed', 'document_create', ''), 'tokubetsu-jonin');
    assert.strictEqual(liveActivity.resolveAttributedAgent('', 'anti_slop', ''), 'akatsuki');
    assert.strictEqual(liveActivity.resolveAttributedAgent(null, 'find_skill', '{"keyword":"chunin-skill"}'), 'chunin');
    assert.strictEqual(liveActivity.isSelfLoggingTool('web_search'), true);
    assert.strictEqual(liveActivity.isSelfLoggingTool('find_skill'), true);
    assert.strictEqual(liveActivity.isSelfLoggingTool('read_file_range'), false);

    savingsLogger.log('read_file_head', JSON.stringify({ path: 'README.md' }), 32, { client: 'antigravity', agent: 'chunin' });
    savingsLogger.log('web_search', JSON.stringify({ query: 'konoha sse' }), 64, { client: 'antigravity' });

    const checkConn = db.getConnection();
    try {
      const loggedRows = checkConn.prepare('SELECT tool, agent FROM tool_calls ORDER BY id ASC').all();
      assert.strictEqual(loggedRows[0].agent, 'chunin');
      assert.strictEqual(loggedRows[1].agent, 'chunin');
    } finally {
      checkConn.close();
    }
    console.log('  ✓ specialist tool attribution and logger persistence verified');

    // OpenBot ANTIGRAVITY_APP_DATA_DIR <agent_profile> detection & non-hijacking guard
    const fakeHome = path.join(tempRoot, 'home');
    const staleIdeDir = path.join(fakeHome, '.gemini', 'antigravity-ide', 'brain', 'stale-conv', '.system_generated', 'logs');
    const appDataDir = path.join(tempRoot, 'openbot-app-data');
    const chuninConvDir = path.join(appDataDir, 'brain', 'conv-chunin-1', '.system_generated', 'logs');
    fs.mkdirSync(staleIdeDir, { recursive: true });
    fs.mkdirSync(chuninConvDir, { recursive: true });

    fs.writeFileSync(
      path.join(staleIdeDir, 'transcript.jsonl'),
      JSON.stringify({ content: 'Calling @genin to scout codebase.' }) + '\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(chuninConvDir, 'transcript_full.jsonl'),
      JSON.stringify({
        step_index: 0,
        content: '<USER_REQUEST>\n<agent_profile>\n{"id":"agent-ed643963","name":"Chunin","title":"Research"}\n</agent_profile>\n</USER_REQUEST>'
      }) + '\n',
      'utf8'
    );

    process.env.HOME = fakeHome;
    process.env.ACTIVE_CLIENT = 'antigravity';
    process.env.ANTIGRAVITY_APP_DATA_DIR = appDataDir;
    process.env.KONOHA_TEST_ALLOW_APPDATA = '1';
    delete process.env.KONOHA_AGENT;

    process.env.OPENBOT_AGENT_PROCESS = '1';
    delete process.env.ANTIGRAVITY_CONVERSATION_ID;
    liveActivity.clearSessionAgentOverride();
    assert.strictEqual(clientDetection.detectActiveAgent(), null,
      'OpenBot agent process without convId must not hijack to stale ~/.gemini genin transcript');

    process.env.ANTIGRAVITY_CONVERSATION_ID = 'conv-chunin-1';
    assert.strictEqual(clientDetection.detectActiveAgent(), 'chunin',
      'detectActiveAgent must resolve Chunin from OpenBot ANTIGRAVITY_APP_DATA_DIR <agent_profile>');

    delete process.env.ANTIGRAVITY_CONVERSATION_ID;
    liveActivity.setSessionAgentOverride('chunin');
    assert.strictEqual(clientDetection.detectActiveAgent(), 'chunin',
      'in-process session override must resolve when OPENBOT_AGENT_PROCESS=1 omits convId');
    liveActivity.clearSessionAgentOverride();
    console.log('  ✓ OpenBot profile detection & non-hijacking verified');

    // Stale activity must stay standby; pending_plan_approval must NOT force combat mode
    const dbConn = db.getConnection();
    const staleTs = isoSecondsAgo(1200);
    try {
      dbConn.prepare('DELETE FROM tool_calls').run();
      for (let i = 0; i < 8; i++) {
        dbConn.prepare(`
          INSERT INTO tool_calls (tool, query, returned_bytes, total_library_bytes, bytes_saved, tokens_saved, agent, client, timestamp)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(i % 2 === 0 ? 'web_search' : 'docs_ai_detector', 'q', 50, 250, 200, 50, null, 'antigravity', staleTs);
      }
      dbConn.prepare(`
        INSERT OR REPLACE INTO sdlc_tasks (id, description, status, project_path, evidence, client, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run('task-awaiting-g1', 'Pending plan', 'pending_plan_approval', tempRoot, JSON.stringify({ agent: 'sannin', phase: 'self' }), 'antigravity', staleTs, staleTs);
    } finally {
      dbConn.close();
    }

    const staleSnap = getLiveActivitySnapshot({ windowMinutes: 60, limit: 60 });
    assert.strictEqual(staleSnap.summary.active_agents, 0, 'Stale calls + pending_plan_approval must not set active_agents > 0');
    assert.strictEqual(staleSnap.summary.runtime_state, 'standby');
    const sanninStale = staleSnap.graph.nodes.find((n) => n.id === 'agent:sannin');
    assert.strictEqual(sanninStale.active, false);
    assert.strictEqual(sanninStale.execution_status, 'awaiting-approval');
    const chuninStale = staleSnap.graph.nodes.find((n) => n.id === 'agent:chunin');
    assert.strictEqual(chuninStale.call_count, 4, 'Null-agent web_search rows must attribute to chunin');
    assert.strictEqual(chuninStale.active, false);

    // Live execution heartbeat lights @chunin immediately without lighting @sannin
    const tok = liveActivity.beginLiveToolExecution({
      agent: 'chunin',
      client: 'antigravity',
      sessionId: 'sess-chunin-live',
      tool: 'web_search',
      source: 'openbot_mcp'
    });
    const liveSnap = getLiveActivitySnapshot({ windowMinutes: 60, limit: 60 });
    const chuninLive = liveSnap.graph.nodes.find((n) => n.id === 'agent:chunin');
    const sanninLive = liveSnap.graph.nodes.find((n) => n.id === 'agent:sannin');
    const agyLive = liveSnap.graph.nodes.find((n) => n.id === 'client:antigravity');
    assert.strictEqual(chuninLive.active, true);
    assert.strictEqual(chuninLive.working, true);
    assert.strictEqual(chuninLive.status, 'executing');
    assert.strictEqual(chuninLive.execution_status, 'running');
    assert.strictEqual(sanninLive.active, false, 'Direct OpenBot Chunin work must not falsely put Sannin into combat mode');
    assert.strictEqual(agyLive.active, true);
    assert.ok(liveSnap.summary.live_agents.includes('chunin'));
    assert.strictEqual(liveSnap.summary.runtime_state, 'executing');

    liveActivity.endLiveToolExecution(tok, false);
    const afterIdle = getLiveActivitySnapshot({ windowMinutes: 60, limit: 60 });
    assert.strictEqual(afterIdle.summary.active_agents, 0);
    assert.strictEqual(afterIdle.summary.runtime_state, 'standby');
    console.log('  ✓ realtime combat vs standby transitions verified');

    // Auto SSE broadcast over /api/v1/events on live heartbeat + SQLite mutation
    srv = await startWebServer({ port: 0, host: '127.0.0.1' });
    const actualPort = srv!.server.address().port;
    sseConn = await openSseClient(actualPort, srv!.token);

    const sseTok = liveActivity.beginLiveToolExecution({
      agent: 'chunin',
      client: 'antigravity',
      tool: 'web_search',
      source: 'sse_test'
    });
    const pushStart = await sseConn.waitFor(
      (ev) => ev.event === 'agent_activity_updated' && Array.isArray(ev.data?.live_agents) && ev.data.live_agents.includes('chunin')
    );
    assert.strictEqual(pushStart.event, 'agent_activity_updated');

    liveActivity.endLiveToolExecution(sseTok, false);
    const pushStop = await sseConn.waitFor(
      (ev) => ev.event === 'agent_activity_updated' && ev.data?.active_count === 0
    );
    assert.strictEqual(pushStop.data.active_count, 0);

    // SQLite insert without touching live_agents also triggers SSE push
    const walConn = db.getConnection();
    try {
      walConn.prepare(`
        INSERT INTO tool_calls (tool, query, returned_bytes, total_library_bytes, bytes_saved, tokens_saved, agent, client)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run('web_search', 'live burst', 20, 120, 100, 25, 'chunin', 'antigravity');
    } finally {
      walConn.close();
    }
    const walPush = await sseConn.waitFor(
      (ev) => ev.event === 'agent_activity_updated' && ev !== pushStart && ev !== pushStop
    );
    assert.strictEqual(walPush.event, 'agent_activity_updated');
    console.log('  ✓ automatic SSE /api/v1/events broadcasts verified');

    // Real file_tools_mcp stdio child attributes calls accurately with zero duplicate rows and cleans up heartbeats on exit
    const targetFile = path.join(REPO_ROOT, 'package.json');
    const cleanCountBefore = (() => {
      const c = db.getConnection();
      try {
        c.prepare('DELETE FROM tool_calls').run();
        return c.prepare('SELECT COUNT(*) AS cnt FROM tool_calls').get().cnt;
      } finally {
        c.close();
      }
    })();
    assert.strictEqual(cleanCountBefore, 0);

    const mcpEntry = path.join(REPO_ROOT, 'dist', 'src', 'file_tools_mcp.js');
    const mcpEnv = {
      ...process.env,
      OPENBOT_AGENT_PROCESS: '1',
      KONOHA_DB_PATH: process.env.KONOHA_DB_PATH,
      KONOHA_LIVE_AGENTS_DIR: process.env.KONOHA_LIVE_AGENTS_DIR
    };
    delete (mcpEnv as Record<string, string | undefined>).ANTIGRAVITY_CONVERSATION_ID;

    const mcpRun = await sendJsonRpcLines(mcpEntry, mcpEnv, [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          clientInfo: { name: 'antigravity', version: '1.0' },
          capabilities: {},
          rootUri: `file://${REPO_ROOT}`
        }
      },
      { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'find_skill', arguments: { keyword: 'chunin-skill' } } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'file_info', arguments: { path: targetFile } } }
    ]);
    assert.strictEqual(mcpRun.code, 0, `file_tools_mcp exited non-zero: ${mcpRun.stderr}`);

    const afterMcp = (() => {
      const c = db.getConnection();
      try {
        return c.prepare('SELECT tool, agent FROM tool_calls ORDER BY id ASC').all();
      } finally {
        c.close();
      }
    })();
    assert.strictEqual(afterMcp.length, 2, `Expected 2 rows (no duplicate find_skill), got ${JSON.stringify(afterMcp)}`);
    assert.strictEqual(afterMcp[0].tool, 'find_skill');
    assert.strictEqual(afterMcp[0].agent, 'chunin');
    assert.strictEqual(afterMcp[1].tool, 'file_info');
    assert.strictEqual(afterMcp[1].agent, 'chunin');
    assert.strictEqual(liveActivity.readLiveAgentStates().length, 0, 'MCP child exit must clear its live_agents heartbeat');
    console.log('  ✓ file_tools_mcp stdio lifecycle, single-row logging, and exit cleanup verified');

    console.log('All test_realtime_activity_telemetry tests passed!');
  } finally {
    liveActivity.clearSessionAgentOverride();
    liveActivity.clearLiveAgentPid(process.pid);
    if (sseConn && sseConn.req) sseConn.req.destroy();
    if (srv) await srv.stop();

    const restore = {
      ANTIGRAVITY_APP_DATA_DIR: prevAppData,
      ANTIGRAVITY_CONVERSATION_ID: prevConvId,
      OPENBOT_AGENT_PROCESS: prevOpenBot,
      KONOHA_TEST_ALLOW_APPDATA: prevAllowAppData,
      ACTIVE_CLIENT: prevClient,
      KONOHA_LIVE_AGENTS_DIR: prevLiveDir,
      KONOHA_AGENT: prevAgent,
      HOME: prevHome
    };
    for (const [k, v] of Object.entries(restore)) {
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
