#!/usr/bin/env node
require('./helpers/isolate_db.ts');
const assert = require('assert');
const path = require('path');
const { spawn } = require('child_process');

const serverPath = path.join(__dirname, '..', 'dist', 'src', 'file_tools_mcp.js');
const child = spawn(process.execPath, [serverPath], { stdio: ['pipe', 'pipe', 'pipe'] });
let stdout = '';
let stderr = '';
child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

function request(message) {
  return new Promise<ReturnType<typeof JSON.parse>>((resolve, reject) => {
    let pollTimer: ReturnType<typeof JSON.parse> = null;
    const deadline = setTimeout(() => {
      if (pollTimer) clearTimeout(pollTimer);
      reject(new Error(`Timed out waiting for ${message.method}`));
    }, 15000);
    const id = message.id;
    const poll = () => {
      const lines = stdout.split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        if (!lines[i].trim()) continue;
        let parsed;
        try { parsed = JSON.parse(lines[i]); } catch { continue; }
        if (parsed.id === id) {
          clearTimeout(deadline);
          if (pollTimer) clearTimeout(pollTimer);
          resolve(parsed);
          return;
        }
      }
      pollTimer = setTimeout(poll, 10);
    };
    child.stdin.write(`${JSON.stringify(message)}\n`);
    poll();
  });
}

(async () => {
  const preInit = await request({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.strictEqual(preInit.error.code, -32002);
  const badVersion = await request({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '9999-01-01' } });
  assert.strictEqual(badVersion.error.code, -32602);
  const init = await request({ jsonrpc: '2.0', id: 3, method: 'initialize', params: { protocolVersion: '2024-11-05', clientInfo: { name: 'protocol-test' } } });
  assert.strictEqual(init.result.protocolVersion, '2024-11-05');
  const listed = await request({ jsonrpc: '2.0', id: 4, method: 'tools/list' });
  assert.ok(listed.result.tools.length >= 30);
  const unknown = await request({ jsonrpc: '2.0', id: 5, method: 'does/not/exist' });
  assert.strictEqual(unknown.error.code, -32601);
  child.stdin.end();
  await new Promise<ReturnType<typeof JSON.parse>>((resolve) => child.once('exit', resolve));
  assert.ok(!stdout.split('\n').some((line) => line.trim() && !JSON.parse(line)));
  assert.ok(!stderr.includes('uncaughtException'));
  console.log(`MCP protocol subprocess passed with ${listed.result.tools.length} tools`);

  // Verify Issue #54 unified client identity resolution, session-ID non-leakage, and concurrent session isolation
  const kernel = require('@konoha/kernel');
  const { createProtocolSession } = require(path.join(__dirname, '..', 'dist', 'src', 'mcp', 'protocol.js'));
  const { createMcpSession } = require(path.join(__dirname, '..', 'dist', 'src', 'file_tools_mcp.js'));

  const harnessCases: Array<[string, string]> = [
    ['antigravity', 'antigravity'],
    ['cursor', 'cursor'],
    ['claude-code', 'claudecode'],
    ['opencode', 'opencode'],
    ['commandcode', 'commandcode'],
    ['codex-mcp-client', 'codex'],
    ['pi', 'pi'],
    ['oh-my-pi', 'omp'],
    ['zeta-editor-mcp', 'zeta-editor-mcp']
  ];
  for (const [rawInfo, expectedClient] of harnessCases) {
    assert.strictEqual(
      kernel.resolveClientIdentity({ clientInfo: { name: rawInfo }, env: { ACTIVE_CLIENT: 'antigravity', ANTIGRAVITY_CONVERSATION_ID: 'agy-contradict' } }),
      expectedClient,
      `clientInfo.name "${rawInfo}" must override contradictory ACTIVE_CLIENT env`
    );
  }
  for (const emptyName of ['', 'unknown', 'default', null, undefined]) {
    assert.strictEqual(
      kernel.resolveClientIdentity({ clientInfo: emptyName === undefined ? undefined : { name: emptyName }, env: {} }),
      'unattributed',
      `Missing/generic clientInfo (${String(emptyName)}) with empty env must resolve to "unattributed", never "antigravity"`
    );
  }
  assert.strictEqual(
    kernel.resolveClientIdentity({ env: { PI_CODING_AGENT_DIR: '/tmp/home/.omp/agent', KONOHA_TOOL_CLIENT: '' } }),
    'omp',
    'omp state dir must take precedence over pi env heuristics'
  );

  const codexSessId = kernel.resolveSessionIdForClientEnv('codex', {
    ANTIGRAVITY_CONVERSATION_ID: 'agy-leak-999',
    CODEX_THREAD_ID: ''
  });
  assert.ok(!codexSessId.includes('agy-leak'), `Codex session must never inherit ANTIGRAVITY_CONVERSATION_ID, got ${codexSessId}`);

  const prevEnv = { ...process.env };
  try {
    process.env.ACTIVE_CLIENT = 'antigravity';
    process.env.ANTIGRAVITY_CONVERSATION_ID = 'agy-shared-env';

    const pCursor = createProtocolSession({ syncGlobals: false });
    const pCodex = createProtocolSession({ syncGlobals: false });
    const pRaw = createProtocolSession({ syncGlobals: false });
    const pEmpty = createProtocolSession({ syncGlobals: false });
    delete process.env.ACTIVE_CLIENT;

    await pCursor.handleRequest({ jsonrpc: '2.0', id: 10, method: 'initialize', params: { protocolVersion: '2024-11-05', clientInfo: { name: 'cursor' } } });
    await pCodex.handleRequest({ jsonrpc: '2.0', id: 11, method: 'initialize', params: { protocolVersion: '2024-11-05', clientInfo: { name: 'codex-mcp-client' } } });
    await pRaw.handleRequest({ jsonrpc: '2.0', id: 12, method: 'initialize', params: { protocolVersion: '2024-11-05', clientInfo: { name: 'custom-ide-client' } } });
    for (const k of Object.keys(process.env)) {
      if (/^(ACTIVE_CLIENT|KONOHA_CLIENT|ANTIGRAVITY_|AGY_|CLAUDE|CURSOR_|CODEX_|PI_|OMP_|OPENCODE_|COMMANDCODE_)/.test(k)) {
        delete process.env[k];
      }
    }
    await pEmpty.handleRequest({ jsonrpc: '2.0', id: 13, method: 'initialize', params: { protocolVersion: '2024-11-05', clientInfo: {} } });

    assert.strictEqual(pCursor.getClient(), 'cursor');
    assert.strictEqual(pCodex.getClient(), 'codex');
    assert.strictEqual(pRaw.getClient(), 'custom-ide-client');
    assert.strictEqual(pEmpty.getClient(), 'unattributed');
    assert.ok(!String(pCodex.getSessionId()).includes('agy-shared-env'), 'Protocol codex session must not use ANTIGRAVITY_CONVERSATION_ID');

    process.env.ACTIVE_CLIENT = 'antigravity';
    const mCursor = createMcpSession({ syncGlobals: false });
    const mCodex = createMcpSession({ syncGlobals: false });
    const mAgy = createMcpSession({ syncGlobals: false });
    await mCursor.handleRequest({ jsonrpc: '2.0', id: 20, method: 'initialize', params: { protocolVersion: '2024-11-05', clientInfo: { name: 'cursor' } } });
    await mCodex.handleRequest({ jsonrpc: '2.0', id: 21, method: 'initialize', params: { protocolVersion: '2024-11-05', clientInfo: { name: 'codex-mcp-client' } } });
    await mAgy.handleRequest({ jsonrpc: '2.0', id: 22, method: 'initialize', params: { protocolVersion: '2024-11-05', clientInfo: { name: 'antigravity' } } });

    assert.strictEqual(mCursor.getConnectionState().activeClient, 'cursor');
    assert.strictEqual(mCodex.getConnectionState().activeClient, 'codex');
    assert.strictEqual(mAgy.getConnectionState().activeClient, 'antigravity');
  } finally {
    for (const k of Object.keys(process.env)) {
      if (!(k in prevEnv)) delete process.env[k];
    }
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v !== undefined) process.env[k] = v;
    }
  }
  console.log('✓ Issue #54 unified client identity, session non-leakage, and concurrent session isolation passed');
})().catch((error) => {
  child.kill();
  console.error(error.message);
  process.exitCode = 1;
});
