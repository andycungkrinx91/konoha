#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

async function main() {
  console.log('Running test_core_ts_batch19.js...');
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-b19-'));
  const homeDir = path.join(tempRoot, 'home');
  const konohaDir = path.join(homeDir, '.konoha');
  const repoDir = path.join(tempRoot, 'repo');
  fs.mkdirSync(konohaDir, { recursive: true });
  fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });

  const prevHome = process.env.HOME;
  const prevDb = process.env.KONOHA_DB_PATH;
  const dbPath = path.join(konohaDir, 'konoha.db');
  process.env.HOME = homeDir;
  process.env.KONOHA_DB_PATH = dbPath;

  let srvCtx: { server?: unknown; bridgeConfig: { port: number }; chatRequestsInFlight: number; MAX_CONCURRENT_REQUESTS: number } | null = null;
  try {
    const db = require('../dist/src/db');
    const conn = db.getConnection(dbPath);
    db.setupSchema(conn);
    conn.close();

    // Baseline and savings logger
    const sampleFile = path.join(repoDir, 'src', 'sample.js');
    fs.writeFileSync(sampleFile, 'function helloWidget(x) { return x + 1; }\nmodule.exports = { helloWidget };\n', 'utf8');
    const router = require('../dist/src/file_tools_router');
    router.setWorkspaceRoot(repoDir);

    const baseline = require('../dist/src/file_tools_savings_baseline');
    const bytes = baseline.getBaselineBytesForTool('read_file_head', { path: sampleFile });
    assert.ok(bytes > 0);
    assert.strictEqual(baseline.getBaselineBytesForTool('read_file_head', {}), 0);

    const logger = require('../dist/src/tools_savings_logger');
    const info = logger.log('read_file_head', JSON.stringify({ path: sampleFile }), 12, { client: 'codex' });
    assert.ok(info);
    const pruned = logger.pruneToolCalls(90, dbPath);
    assert.strictEqual(typeof pruned.deleted, 'number');

    // code_intel tools
    const ciTools = require('../dist/src/code_intel/tools');
    const idx = ciTools.code_index({ root: repoDir, embed: false });
    assert.strictEqual(idx.files, 1);
    const sym = ciTools.code_symbol({ root: repoDir, name: 'helloWidget' });
    assert.ok(sym.symbols.length >= 1);
    const status = ciTools.code_status({ root: repoDir });
    assert.strictEqual(status.roots.length, 1);

    // Bridge server, manager, adapters, gateway, anthropic handler
    const bridgeServer = require('../dist/src/bridge/server');
    assert.strictEqual(bridgeServer.isLocalhostOrigin('http://localhost:3000'), true);
    assert.strictEqual(bridgeServer.isLocalhostOrigin('https://evil.example.com'), false);

    const bridgeCtx = require('../dist/src/bridge/context').createContext();
    const activeCtx = { ...bridgeCtx, bridgeConfig: { port: 19881 }, chatRequestsInFlight: 0, MAX_CONCURRENT_REQUESTS: 4 };
    srvCtx = activeCtx;
    await bridgeServer.startServer(activeCtx);
    assert.ok(activeCtx.server && activeCtx.server.listening);
    await bridgeServer.stopServer(activeCtx);
    srvCtx = null;

    const bridgeMgr = require('../dist/src/bridge/manager');
    assert.strictEqual(bridgeMgr.isGatewayRunning(), false);
    assert.strictEqual(bridgeMgr.isBridgeRunning('missing'), false);

    const adapters = require('../dist/src/bridge/gateway_adapters');
    const converted = adapters.anthropicMessagesToOpenAi('Sys prompt', [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }]);
    assert.strictEqual(converted.length, 2);
    assert.strictEqual(adapters.completeAnthropicUsage({ usage: { prompt_tokens: 3, completion_tokens: 4 } }).input_tokens, 3);
    assert.strictEqual(adapters.completeAnthropicUsage({ usage: {} }), null);

    const anthropicHandler = require('../dist/src/bridge/handlers/anthropic');
    let sentStatus = 0;
    const fakeReq = { on: (ev, cb) => { if (ev === 'end') cb(); }, destroy: () => {} };
    const fakeRes = {
      setHeader: () => {},
      writeHead: (code) => { sentStatus = code; },
      end: () => {}
    };
    await anthropicHandler.handleCountTokens(bridgeCtx, fakeReq, fakeRes);
    assert.strictEqual(sentStatus, 200);

    // MCP client managers (common, claude_agent_files, claude_code_hooks, command_code)
    const common = require('../dist/src/mcp_clients/common');
    assert.strictEqual(common.validateAgentName('anbu', path.join(homeDir, '.claude', 'agents')), true);
    assert.strictEqual(common.isWildcardGrant('mcp__konoha__*'), true);
    assert.strictEqual(common.isWildcardGrant('mcp__konoha__sannin'), false);

    const claudeFiles = require('../dist/src/mcp_clients/claude_agent_files');
    const md = claudeFiles.generateClaudeCodeSubagent({
      name: 'genin',
      purpose: 'Explore repo',
      instructions: 'Read carefully.',
      skills: ['genin-skill']
    });
    assert.ok(md.includes('generated_by: konoha'));
    assert.ok(md.includes('mcp__konoha__get_skill'));

    const claudeHooks = require('../dist/src/mcp_clients/claude_code_hooks');
    assert.ok(claudeHooks.buildClaudeCodeBashGuardSource().includes('checkCommandGuardrails'));

    const cmdCode = require('../dist/src/mcp_clients/command_code');
    const fakeServerPath = path.join(konohaDir, 'server.js');
    fs.writeFileSync(fakeServerPath, '// mock server\n', 'utf8');
    const mcpOk = cmdCode.registerCommandCodeGlobalMcp('python3', fakeServerPath, true, { home: homeDir });
    assert.strictEqual(mcpOk, true);
    const permOk = cmdCode.registerCommandCodePermissions(true, { home: homeDir });
    assert.strictEqual(permOk, true);
    const blkRes = cmdCode.registerCommandCodeNativeBlocker(true, { home: homeDir });
    assert.strictEqual(blkRes.ok, true);

    console.log('✓ All test_core_ts_batch19 checks passed cleanly!');
  } finally {
    if (srvCtx && srvCtx.server) {
      await require('../dist/src/bridge/server').stopServer(srvCtx);
    }
    try {
      require('../dist/src/code_intel/store').closeConnection();
    } catch (_) { /* ignore if not opened */ }
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevDb === undefined) delete process.env.KONOHA_DB_PATH;
    else process.env.KONOHA_DB_PATH = prevDb;
    rmSyncWithRetry(tempRoot, { maxRetries: 20, retryDelayMs: 250 });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
