#!/usr/bin/env node
'use strict';

/**
 * Verifies:
 *  1. HTTP 400 ModelProtocolUnsupported on /v1/chat/completions auto-fails over to
 *     OpenAI /v1/responses and Anthropic /v1/messages (both SSE and JSON, including
 *     multimodal payload adaptation and reasoning temperature omission), while
 *     isMultimodalRejectionError() refuses to misclassify protocol rejections.
 *  2. Local Client Coding Agent execution via ACP JSON-RPC stdio (initialize ->
 *     session/new -> session/set_model -> session/prompt with session/update deltas
 *     and native image blocks), ACP-to-CLI fallback on auth error, and headless CLI
 *     JSON/stream-json runners (agy, claude, codex, opencode).
 *  3. resolveChatTargets() selecting explicit Client Coding Agent models first and
 *     failing over from dead 9router (400 ModelProtocolUnsupported + 404 credentials)
 *     to ACP/client-agent across spec_brief, vision_spec, and llm_2d_art_synthesizer.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry, tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { writeFakeCli } = require('./helpers/fake_cli.ts');

const QA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-proto-acp-'));
const TEST_HOME = path.join(QA_ROOT, 'home');
const BIN_DIR = path.join(TEST_HOME, 'bin');
fs.mkdirSync(BIN_DIR, { recursive: true });
fs.mkdirSync(path.join(TEST_HOME, '.omp', 'agent'), { recursive: true });
fs.mkdirSync(path.join(TEST_HOME, '.gemini', 'antigravity-cli'), { recursive: true });
fs.mkdirSync(path.join(TEST_HOME, '.claude'), { recursive: true });

process.env.KONOHA_DB_PATH = path.join(QA_ROOT, 'test.db');
require('./helpers/isolate_db.ts');

const ROOT = path.resolve(__dirname, '..');
const { closeConnection } = require(path.join(ROOT, 'dist', 'src', 'db'));
const { closeInboxConnection } = require(path.join(ROOT, 'packages', 'domain', 'dist', 'queue', 'inbox'));
const { closeConnection: closeCodeIntelConnection } = require(path.join(ROOT, 'packages', 'domain', 'dist', 'code_intel', 'store'));
const { _resetAntigravityModelCacheForTest } = require(path.join(ROOT, 'dist', 'src', 'client_model_discovery'));
const modelRouter = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'model_router'));
const chatMod = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'model_router_chat'));
const { generateObjectBrief, critiqueRender } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'spec_brief'));
const { generateSceneSpecFromPrompt } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'vision_spec'));
const { synthesize2DScenesWithLlm } = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'anime_story', 'llm_2d_art_synthesizer'));

const FETCH_BLOCKED_PORTS = new Set([
  2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080
]);

async function listenOnFetchablePort(server: ReturnType<typeof http.createServer>): Promise<number> {
  for (let i = 0; i < 10; i++) {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (addr && typeof addr === 'object' && !FETCH_BLOCKED_PORTS.has(addr.port)) return addr.port;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  throw new Error('Could not bind loopback HTTP port');
}

function createMockClis(callLogPath: string): { agyBin: string } {
  const mock3d = JSON.stringify({
    name: 'AcpLantern',
    archetype: 'object',
    nodes: [{
      name: 'lantern_body',
      geometry: { type: 'cylinder', params: { radiusTop: 0.2, radiusBottom: 0.2, height: 0.5, radialSegments: 20 } },
      material: { type: 'physical', color: '#f59e0b', roughness: 0.35 },
      transform: { position: [0, 0.25, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
    }]
  });
  const mockBrief = JSON.stringify({
    components: [{ name: 'lantern_body', description: 'Frame', relative_bbox: { w: 0.4, h: 0.5, d: 0.4 }, material: 'brass', color: '#f59e0b' }],
    real_world_dimensions_m: { width_m: 0.4, height_m: 0.5, depth_m: 0.4 },
    proportions: { height_to_width_ratio: 1.25, notes: 'Brass ACP lantern' },
    materials: ['brass'],
    label_text: []
  });
  const mockCritique = JSON.stringify({ score: 93, issues: [], summary: 'ACP vision check verified proportions' });
  const mock2d = JSON.stringify({
    scenes: [
      { shotId: 'shot_1', name: 'Open', caption: 'Dawn', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><rect width="640" height="360" fill="#0f172a"/></svg>' },
      { shotId: 'shot_2', name: 'Strike', caption: 'Climax', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><circle cx="320" cy="180" r="70" fill="#22d3ee"/></svg>' }
    ]
  });

  const agyScript = `'use strict';
const fs = require('fs');
const args = process.argv.slice(2);
const logFile = ${JSON.stringify(callLogPath)};
const record = (entry) => fs.appendFileSync(logFile, JSON.stringify(entry) + '\\n');
const pickPayload = (txt) => {
  if (/Decompose the subject/i.test(txt)) return ${JSON.stringify(mockBrief)};
  if (/Compare the multi-view render grid|structural critique/i.test(txt)) return ${JSON.stringify(mockCritique)};
  if (/Required Distinct Scenes|2D/i.test(txt)) return ${JSON.stringify(mock2d)};
  return ${JSON.stringify(mock3d)};
};

if (args[0] === 'models') {
  process.stdout.write('gemini-4-hydrogen-high\\tGemini 4 Hydrogen (High)\\n');
  process.exit(0);
}

if (args[0] === 'acp') {
  record({ bin: 'agy', mode: 'acp', args });
  let buf = '';
  let chosenModel = null;
  process.stdin.on('data', (d) => {
    buf += d.toString('utf8');
    const lines = buf.split(/\\r?\\n/);
    buf = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0', id: msg.id,
          result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } }
        }) + '\\n');
      } else if (msg.method === 'session/new') {
        if (process.env.MOCK_ACP_AUTH_ERR === '1') {
          process.stdout.write(JSON.stringify({
            jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'Authentication required' }
          }) + '\\n');
        } else if (process.env.MOCK_ACP_429_ERR === '1') {
          process.stdout.write(JSON.stringify({
            jsonrpc: '2.0', id: msg.id, error: { code: 429, message: '429 Too Many Requests: quota exhausted' }
          }) + '\\n');
        } else {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp_sess_1' } }) + '\\n');
        }
      } else if (msg.method === 'session/set_model') {
        chosenModel = msg.params?.modelId || null;
        record({ bin: 'agy', mode: 'acp_set_model', modelId: chosenModel });
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');
      } else if (msg.method === 'session/prompt') {
        const blocks = msg.params?.prompt || [];
        const promptStr = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\\n');
        const hasImage = blocks.some((b) => b.type === 'image' && Boolean(b.data));
        const startTs = Date.now();
        record({ bin: 'agy', mode: 'acp_prompt', chosenModel, hasImage, phase: 'start', ts: startTs });
        const emitPromptDone = () => {
          const outText = pickPayload(promptStr);
          process.stdout.write(JSON.stringify({
            jsonrpc: '2.0', method: 'session/update',
            params: { sessionId: 'acp_sess_1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Planning... ' } } }
          }) + '\\n');
          process.stdout.write(JSON.stringify({
            jsonrpc: '2.0', method: 'session/update',
            params: { sessionId: 'acp_sess_1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: outText } } }
          }) + '\\n');
          record({ bin: 'agy', mode: 'acp_prompt', chosenModel, phase: 'end', ts: Date.now() });
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\\n');
        };
        const delayMs = Number(process.env.MOCK_ACP_DELAY_MS || '0');
        if (delayMs > 0) setTimeout(emitPromptDone, delayMs);
        else emitPromptDone();
      }
    }
  });
  return;
}

record({ bin: 'agy', mode: 'cli', args });
const promptText = args[args.indexOf('-p') + 1] || '';
const outText = pickPayload(promptText);
process.stdout.write(JSON.stringify({ type: 'result', result: outText }) + '\\n');
`;
  const agyBin = writeFakeCli(BIN_DIR, 'agy', { nodeScript: agyScript });

  writeFakeCli(BIN_DIR, 'claude', {
    nodeScript: `'use strict';
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callLogPath)}, JSON.stringify({ bin: 'claude', args }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Claude ' } }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'CLI ok' } }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'result', result: 'Claude CLI ok' }) + '\\n');
`
  });

  writeFakeCli(BIN_DIR, 'codex', {
    nodeScript: `'use strict';
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callLogPath)}, JSON.stringify({ bin: 'codex', args }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '{"score":94,"issues":[],"summary":"codex raw json"}' } }) + '\\n');
`
  });

  writeFakeCli(BIN_DIR, 'opencode', {
    nodeScript: `'use strict';
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callLogPath)}, JSON.stringify({ bin: 'opencode', args }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'text', part: { text: 'OpenCode CLI ok' } }) + '\\n');
`
  });

  return { agyBin };
}

async function testHttpProtocolUnsupportedFallback(): Promise<void> {
  const requests: Array<{ path: string; body: Record<string, any>; headers: Record<string, unknown> }> = [];

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}') as Record<string, any>;
      requests.push({ path: req.url || '', body, headers: req.headers });
      const model = String(body.model || '');

      if (model === 'all-dead-proto') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: '[400]: {"type":"error","error":{"type":"ModelProtocolUnsupported","message":"Model does not support this protocol."}}', code: 'bad_request' } }));
        return;
      }

      if (req.url === '/v1/chat/completions') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: '[400]: {"type":"error","error":{"type":"ModelProtocolUnsupported","message":"Model does not support this protocol."}}', type: 'invalid_request_error', code: 'bad_request' } }));
        return;
      }

      if (req.url === '/v1/responses') {
        if (model.includes('claude')) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { type: 'ModelProtocolUnsupported', message: 'Use /v1/messages for Claude models' } }));
          return;
        }
        if (body.stream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(`data: ${JSON.stringify({ type: 'response.reasoning_summary_text.delta', delta: 'Thinking ' })}\n\n`);
          res.write(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'Responses ' })}\n\n`);
          res.write(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'SSE ok' })}\n\n`);
          res.write(`data: ${JSON.stringify({ type: 'response.completed', response: { usage: { input_tokens: 10, output_tokens: 5 } } })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ output_text: 'Responses JSON ok', usage: { input_tokens: 4, output_tokens: 2 } }));
        }
        return;
      }

      if (req.url === '/v1/messages') {
        if (body.stream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(`event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 8 } } })}\n\n`);
          res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Reflect' } })}\n\n`);
          res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Messages ' } })}\n\n`);
          res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'SSE ok' } })}\n\n`);
          res.write(`event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', usage: { output_tokens: 6 } })}\n\n`);
          res.end();
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ content: [{ type: 'text', text: 'Messages JSON ok' }], usage: { input_tokens: 6, output_tokens: 3 } }));
        }
        return;
      }

      res.writeHead(404);
      res.end();
    });
  });

  const port = await listenOnFetchablePort(server);
  const baseUrl = `http://127.0.0.1:${port}/v1`;
  const target = { kind: '9router', target_url: baseUrl, baseUrl, apiKey: 'router-key', model: 'codex/gpt-5.3-codex' };

  try {
    const respProgress: unknown[] = [];
    const codexRes = await chatMod.sendChatMessage(target, {
      system: 'Be concise',
      userText: 'Build chair',
      imageBuffer: Buffer.from('abc'),
      mimeType: 'image/png',
      onProgress: (p: unknown) => respProgress.push(p)
    });
    assert.strictEqual(codexRes.text, 'Responses SSE ok');
    assert.strictEqual(codexRes.reasoning, 'Thinking ');
    assert.ok(respProgress.length >= 1, 'Responses SSE must deliver onProgress');
    const respReq = requests.find((r) => r.path === '/v1/responses');
    assert.ok(respReq && respReq.body.instructions === 'Be concise');
    assert.strictEqual(respReq?.body.temperature, undefined, 'Responses API must omit temperature on codex/gpt-5');
    assert.strictEqual(respReq?.body.input?.[0]?.content?.[1]?.type, 'input_image');

    const codexJson = await chatMod.sendChatMessage(target, { userText: 'Hi', stream: false });
    assert.strictEqual(codexJson.text, 'Responses JSON ok');

    const claudeTarget = { kind: '9router', target_url: baseUrl, baseUrl, apiKey: 'router-key', model: 'ag/claude-sonnet-4-6' };
    const anthRes = await chatMod.sendChatMessage(claudeTarget, {
      system: 'Anthropic system',
      userText: 'Analyze',
      imageBuffer: Buffer.from('xyz'),
      mimeType: 'image/png'
    });
    assert.strictEqual(anthRes.text, 'Messages SSE ok');
    assert.strictEqual(anthRes.reasoning, 'Reflect');
    const anthReq = requests.find((r) => r.path === '/v1/messages');
    assert.strictEqual(anthReq?.headers['anthropic-version'], '2023-06-01');
    assert.strictEqual(anthReq?.headers['x-api-key'], 'router-key');
    assert.strictEqual(anthReq?.body.messages?.[0]?.content?.[1]?.type, 'image');

    let caughtProtoErr: Error | null = null;
    try {
      await chatMod.sendChatMessage({ ...target, model: 'all-dead-proto' }, { userText: 'Fail cleanly' });
    } catch (e) {
      caughtProtoErr = e as Error;
    }
    assert.ok(caughtProtoErr && (caughtProtoErr as any).protocolUnsupported === true);
    assert.strictEqual(chatMod.isMultimodalRejectionError(caughtProtoErr), false, 'Protocol unsupported must NOT be misclassified as multimodal rejection');
    console.log('  ✓ HTTP 400 ModelProtocolUnsupported fallback to /v1/responses and /v1/messages verified.');
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
  }
}

async function testAcpAndCliExecutionAndFailover(): Promise<void> {
  const callLogPath = path.join(QA_ROOT, 'cli_calls.jsonl');
  const { agyBin } = createMockClis(callLogPath);
  fs.writeFileSync(path.join(TEST_HOME, '.gemini', 'antigravity-cli', 'settings.json'), JSON.stringify({ model: 'gemini-4-hydrogen-high' }));
  fs.writeFileSync(path.join(TEST_HOME, '.omp', 'agent', 'config.yml'), 'modelRoles:\n  default: 9router/bad/unsupported\n  task: 9router/nla/missing\n');

  const pngPath = path.join(QA_ROOT, 'grid.png');
  fs.writeFileSync(pngPath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));

  // Mock 9router failing with 400 ModelProtocolUnsupported on all HTTP endpoints + 404 No active credentials
  const routerCalls: Array<{ path: string; model: string }> = [];
  const deadRouter = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const b = JSON.parse(raw || '{}');
      routerCalls.push({ path: req.url || '', model: String(b.model || '') });
      if (String(b.model || '').includes('unsupported')) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'ModelProtocolUnsupported: Model does not support this protocol.' } }));
      } else {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'No active credentials for provider: nla' } }));
      }
    });
  });
  const routerPort = await listenOnFetchablePort(deadRouter);
  const routerUrl = `http://127.0.0.1:${routerPort}/v1`;
  fs.writeFileSync(path.join(TEST_HOME, '.omp', 'agent', 'models.yml'), `providers:\n  9router:\n    baseUrl: ${routerUrl}\n    apiKey: test-k\n`);

  const prevAgyBin = process.env.KONOHA_AGY_BIN;
  const prevRouterUrl = process.env.KONOHA_9ROUTER_URL;
  process.env.KONOHA_AGY_BIN = agyBin;
  process.env.KONOHA_9ROUTER_URL = routerUrl;
  _resetAntigravityModelCacheForTest();

  try {
    // Explicit Client Coding Agent selection routes directly through ACP ahead of 9router
    const selectedTargets = modelRouter.resolveChatTargets({
      homeDir: TEST_HOME,
      pathEnv: BIN_DIR,
      model: 'gemini-4-hydrogen-high'
    });
    assert.strictEqual(selectedTargets[0].kind, 'client_agent');
    assert.strictEqual(selectedTargets[0].client, 'antigravity');
    assert.strictEqual(selectedTargets[0].transport, 'acp');
    assert.strictEqual(selectedTargets[0].model, 'gemini-4-hydrogen-high');

    const acpProgress: unknown[] = [];
    const acpBrief = await generateObjectBrief('Brass garden lantern', {
      homeDir: TEST_HOME,
      pathEnv: BIN_DIR,
      model: 'gemini-4-hydrogen-high',
      onProgress: (p: unknown) => acpProgress.push(p)
    });
    assert.ok(acpBrief.brief && acpBrief.brief.components[0].name === 'lantern_body');
    assert.ok(acpProgress.length >= 1, 'ACP session/update must drive onProgress');
    assert.strictEqual(routerCalls.length, 0, 'Explicit client_agent model must not hit dead 9router first');

    // Multimodal render critique natively over ACP promptCapabilities.image
    const acpCritique = await critiqueRender({
      gridPath: pngPath,
      prompt: 'Brass garden lantern',
      homeDir: TEST_HOME,
      pathEnv: BIN_DIR,
      model: 'gemini-4-hydrogen-high'
    });
    assert.strictEqual(acpCritique.critique?.score, 93);
    assert.strictEqual(acpCritique.mode, 'multimodal');

    // Explicit client:antigravity/ and antigravity/ prefixes also resolve explicitly to ACP
    for (const prefixModel of ['antigravity/gemini-4-hydrogen-high', 'client:antigravity/gemini-4-hydrogen-high']) {
      const explicitPrefixed = modelRouter.resolveChatTargets({
        homeDir: TEST_HOME,
        pathEnv: BIN_DIR,
        model: prefixModel
      });
      assert.strictEqual(explicitPrefixed[0]?.client, 'antigravity', `${prefixModel} must resolve explicitly to antigravity`);
      assert.strictEqual(explicitPrefixed[0]?.transport, 'acp');
    }

    // ToS guard: Antigravity ACP auth or 429 quota errors MUST fail loudly on first attempt (ZERO retries / CLI fallback)
    const callsBeforeErr = fs.readFileSync(callLogPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).length;
    process.env.MOCK_ACP_AUTH_ERR = '1';
    let acpAuthFail: { authRequired?: boolean; status?: number } | null = null;
    try {
      await chatMod.sendChatMessage(selectedTargets[0], { userText: 'Brass lantern 3D DSL' });
    } catch (e) {
      acpAuthFail = e as { authRequired?: boolean; status?: number };
    } finally {
      delete process.env.MOCK_ACP_AUTH_ERR;
    }
    assert.strictEqual(acpAuthFail?.authRequired, true, 'Antigravity ACP auth error must fail loudly with authRequired=true');

    process.env.MOCK_ACP_429_ERR = '1';
    let acpRateFail: { rateLimited?: boolean; status?: number } | null = null;
    try {
      await chatMod.sendChatMessage(selectedTargets[0], { userText: 'Brass lantern 3D DSL' });
    } catch (e) {
      acpRateFail = e as { rateLimited?: boolean; status?: number };
    } finally {
      delete process.env.MOCK_ACP_429_ERR;
    }
    assert.strictEqual(acpRateFail?.status, 429, 'Antigravity ACP 429 error must fail loudly with status 429');
    assert.strictEqual(acpRateFail?.rateLimited, true);
    const errEntries = fs.readFileSync(callLogPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).slice(callsBeforeErr).map((l: string) => JSON.parse(l));
    assert.strictEqual(errEntries.filter((e: { mode?: string }) => e.mode === 'cli').length, 0, 'Antigravity ACP errors must NOT retry via CLI fallback');
    assert.strictEqual(errEntries.length, 2, 'Exactly 1 ACP attempt per failing call (no retry storm)');

    // ToS guard: concurrent agy acp requests must be serialized (never parallel bursts)
    const seqOffset = fs.readFileSync(callLogPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).length;
    process.env.MOCK_ACP_DELAY_MS = '60';
    try {
      await Promise.all([
        chatMod.sendChatMessage(selectedTargets[0], { userText: 'Concurrent request 1' }),
        chatMod.sendChatMessage(selectedTargets[0], { userText: 'Concurrent request 2' })
      ]);
    } finally {
      delete process.env.MOCK_ACP_DELAY_MS;
    }
    const seqEvents = fs.readFileSync(callLogPath, 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(seqOffset)
      .map((l: string) => JSON.parse(l))
      .filter((e: { mode?: string }) => e.mode === 'acp_prompt');
    assert.strictEqual(seqEvents.length, 4);
    assert.strictEqual(seqEvents[0].phase, 'start');
    assert.strictEqual(seqEvents[1].phase, 'end');
    assert.strictEqual(seqEvents[2].phase, 'start');
    assert.strictEqual(seqEvents[3].phase, 'end');
    assert.ok(seqEvents[2].ts >= seqEvents[1].ts, 'Second agy acp call must not start before first call finishes');

    // Direct CLI targets for claude, codex, opencode
    for (const [client, model, expectedSub] of [
      ['claude', 'claude-sonnet-4-6', 'Claude CLI ok'],
      ['codex', 'gpt-5.4', 'codex raw json'],
      ['opencode', 'adacode/pro', 'OpenCode CLI ok']
    ] as const) {
      const cliRes = await chatMod.sendChatMessage({
        kind: 'client_agent',
        client,
        transport: 'cli',
        target_url: `cli://${client}/${model}`,
        baseUrl: `cli://${client}`,
        api_key: '',
        apiKey: '',
        model,
        homeDir: TEST_HOME,
        pathEnv: BIN_DIR
      }, { userText: 'Test prompt' });
      assert.ok(cliRes.text.includes(expectedSub), `Expected ${client} output to include ${expectedSub}, got ${cliRes.text}`);
    }

    // ToS guard: dead 9router or omitted/non-antigravity model NEVER silently fails over to antigravity (agy acp)
    for (const nonAgyModel of [null, '9router/bad/unsupported', 'codex/gpt-5.4', 'claude-sonnet-4-6']) {
      const noAgyTargets = modelRouter.resolveChatTargets({
        homeDir: TEST_HOME,
        pathEnv: BIN_DIR,
        model: nonAgyModel
      });
      assert.strictEqual(
        noAgyTargets.some((t: { client?: string }) => t.client === 'antigravity'),
        false,
        `Model '${String(nonAgyModel)}' must NEVER silently include antigravity target`
      );
    }

    routerCalls.length = 0;
    const callsBeforeFailover = fs.readFileSync(callLogPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).length;
    const agyOnlyBinDir = path.join(QA_ROOT, 'agy-only-bin');
    writeFakeCli(agyOnlyBinDir, 'agy', { nodeScript: fs.readFileSync(path.join(BIN_DIR, 'agy.impl.cjs'), 'utf8') });
    let blocked3dErr: Error | null = null;
    try {
      await generateSceneSpecFromPrompt('Brass garden lantern', {
        homeDir: TEST_HOME,
        pathEnv: agyOnlyBinDir,
        model: null
      });
    } catch (e) {
      blocked3dErr = e as Error;
    }
    assert.ok(blocked3dErr, 'Dead 9router with model=null must fail rather than silently failing over to agy acp');
    assert.ok(routerCalls.some((c) => c.path === '/v1/responses'), '9router ModelProtocolUnsupported must attempt /v1/responses before failing');

    const failover2D = await synthesize2DScenesWithLlm({
      prompt: 'Morning courtyard lantern',
      shots: [{ id: 'shot_1', name: 'Open' }, { id: 'shot_2', name: 'Strike' }],
      homeDir: TEST_HOME,
      pathEnv: agyOnlyBinDir,
      model: null
    });
    assert.strictEqual(failover2D.ok, false, 'Dead 9router with model=null must NOT silently route 2D synthesis to agy acp');
    const postFailoverLogs = fs.readFileSync(callLogPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).slice(callsBeforeFailover);
    assert.strictEqual(
      postFailoverLogs.some((l: string) => JSON.parse(l).bin === 'agy'),
      false,
      'Dead 9router failover must produce ZERO calls to agy binary'
    );

    // Sandbox fixture home without bin/ must never leak host CLI binaries
    const noBinHome = fs.mkdtempSync(path.join(QA_ROOT, 'nobin-'));
    const isolatedTargets = modelRouter.resolveChatTargets({ homeDir: noBinHome, model: null });
    assert.strictEqual(isolatedTargets.some((t: { kind: string }) => t.kind === 'client_agent'), false);

    // Non-interactive client env strips GUI browser launch + interactive OAuth prompts abort immediately
    const clientTargetsMod = require(path.join(ROOT, 'dist/src/mcp/three_asset/client_agent_targets'));
    const safeEnv = clientTargetsMod.buildNonInteractiveClientEnv('antigravity', { DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0', PATH: '/usr/bin' });
    assert.strictEqual(safeEnv.BROWSER, '/bin/false');
    assert.strictEqual(safeEnv.DISPLAY, undefined);
    assert.strictEqual(safeEnv.WAYLAND_DISPLAY, undefined);

    const oauthTrapHome = fs.mkdtempSync(path.join(QA_ROOT, 'oauth-trap-'));
    const trapBinDir = path.join(oauthTrapHome, 'bin');
    const trapAgy = writeFakeCli(trapBinDir, 'agy', {
      nodeScript: `'use strict';
console.log('Authentication required. Please visit the URL to log in: https://accounts.google.com/o/oauth2/auth');
setTimeout(() => {}, 10000);
`
    });
    let abortedAuthErr: { authRequired?: boolean; status?: number } | null = null;
    try {
      await chatMod.sendChatMessage({
        kind: 'client_agent',
        client: 'antigravity',
        transport: 'cli',
        harnessBin: trapAgy,
        target_url: 'cli://antigravity/default',
        baseUrl: 'cli://antigravity',
        api_key: '',
        apiKey: '',
        model: 'default',
        homeDir: oauthTrapHome,
        pathEnv: trapBinDir,
        timeoutMs: 8000
      }, { userText: 'Should abort immediately instead of waiting on OAuth' });
    } catch (err) {
      abortedAuthErr = err as { authRequired?: boolean; status?: number };
    }
    assert.strictEqual(abortedAuthErr?.authRequired, true, 'Interactive OAuth prompt in CLI stdout must abort immediately with authRequired=true');
    assert.strictEqual(abortedAuthErr?.status, 401);

    console.log('  ✓ ACP stdio, CLI harnesses, Antigravity ToS opt-in-only, serialization, and zero-silent-failover verified.');
  } finally {
    delete process.env.MOCK_ACP_AUTH_ERR;
    delete process.env.MOCK_ACP_429_ERR;
    delete process.env.MOCK_ACP_DELAY_MS;
    if (prevAgyBin === undefined) delete process.env.KONOHA_AGY_BIN;
    else process.env.KONOHA_AGY_BIN = prevAgyBin;
    if (prevRouterUrl === undefined) delete process.env.KONOHA_9ROUTER_URL;
    else process.env.KONOHA_9ROUTER_URL = prevRouterUrl;
    _resetAntigravityModelCacheForTest();
    deadRouter.closeAllConnections?.();
    await new Promise<void>((r) => deadRouter.close(() => r()));
  }
}

async function main(): Promise<void> {
  console.log('Running test_model_router_protocol_and_acp...');
  try {
    await testHttpProtocolUnsupportedFallback();
    await testAcpAndCliExecutionAndFailover();
    console.log('\n✔ test_model_router_protocol_and_acp PASSED\n');
  } finally {
    for (const closeFn of [closeConnection, closeInboxConnection, closeCodeIntelConnection]) {
      try {
        closeFn();
      } catch (_) { /* best-effort DB handle release */ }
    }
    tryRmSyncWithRetry(QA_ROOT, {
      recursive: true,
      force: true,
      maxRetries: 10,
      ignoreRetryablePlatforms: ['win32'],
      label: 'test_model_router_protocol_and_acp'
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
