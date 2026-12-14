'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { withIsolatedAuditEnv } = require('./security_audit_shared.ts');
import type { AuditEnvContext } from './security_audit_shared.ts';

async function testRouterProtocolInboxWorkerAndVault(ctx: AuditEnvContext): Promise<void> {
  const { handleRequest } = require('../../dist/src/mcp/protocol');
  const { validateSchemaValue } = require('../../dist/src/mcp/arg_validation');
  const router = require('../../dist/src/file_tools_router');
  const { prepareToolCall } = router;
  const { resolveAgentIdentity } = require('../../dist/src/mcp/genin_guard');
  const { validateManifestArguments, executeTool } = require('../../dist/src/mcp/tool_dispatch');
  const inbox = require('../../dist/src/queue/inbox');
  const worker = require('../../dist/src/queue/worker');
  const { detectExecutingAgent } = worker;
  const dbMod = require('../../dist/src/db');
  const vault = require('@konoha/kernel');

  const prevRoot = typeof router.getWorkspaceRoot === 'function' ? router.getWorkspaceRoot() : process.cwd();
  router.setWorkspaceRoot(ctx.tmpRoot);
  try {
    const errFmt = router.dispatchTool('report_from_agent', {
      agent_name: 'anbu',
      summary: 'test',
      task_dir: '../escape_outside_project_root',
      project_path: ctx.tmpRoot
    });
    assert.strictEqual(errFmt.isError, true, 'H6: status=error JSON from report_from_agent must set isError');

    assert.throws(
      () => validateSchemaValue({ nested: {} }, {
        type: 'object',
        properties: { nested: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } }
      }, 'root'),
      /root\.nested\.id is required/
    );

    await handleRequest({
      jsonrpc: '2.0',
      id: 98,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', clientInfo: { name: 'audit-test' }, workspaceFolders: [{ uri: `file://${ctx.tmpRoot}` }] }
    });
    const badCall = await handleRequest({
      jsonrpc: '2.0',
      id: 99,
      method: 'tools/call',
      params: { name: 'find_files_clean', arguments: '{not-valid-json' }
    });
    assert.strictEqual(badCall.result.isError, true, 'H6: malformed JSON string args must fail cleanly');

    // H3 inbox
    assert.throws(() => inbox.enqueuePrompt({ prompt: 'hi', session_id: '../evil' }), /Invalid session_id/);
    const queuedB = inbox.enqueuePrompt({ prompt: 'for-session-B', session_id: 'session_B_only' });
    const stolen = inbox.claimNextPendingPrompt({ client: 'cli', session_id: 'session_A_isolated' });
    assert.strictEqual(stolen, null, 'session_A must never steal session_B prompt');
    inbox.completePrompt(queuedB.id, { status: 'completed', result_summary: 'H3 cleanup' });

    // H5 akatsuki elevation + manifest attribution + image_search dispatch
    delete process.env.KONOHA_DISPATCH_AGENT;
    assert.strictEqual(resolveAgentIdentity({ agent: 'akatsuki' }, () => ''), '');
    assert.strictEqual(resolveAgentIdentity({ agent: 'akatsuki' }, () => 'akatsuki'), 'akatsuki');

    const prepOk = prepareToolCall('read_file_head', { file_path: 'package.json', agent: 'akatsuki' });
    assert.strictEqual(prepOk.error, null);
    const strictAkatsuki = prepareToolCall('akatsuki', { task: 'audit', agent: 'akatsuki' });
    assert.ok(strictAkatsuki.error);
    const manifestRes = validateManifestArguments('read_file_head', { file_path: 'package.json', agent: 'akatsuki' });
    assert.strictEqual(manifestRes.agent, 'akatsuki');

    const imgErr = JSON.parse(await executeTool('image_search', { query: '' }));
    assert.ok(!String(imgErr.error || imgErr.message || '').includes('Unknown tool'), 'image_search must route to handler');

    // H6 worker env scrubbing + non-zero exit status via pollAndExecute
    process.env.KONOHA_MASTER_KEY = 'secret-master-v3-only';
    process.env.KONOHA_VAULT_KEY_PATH = '/tmp/secret-vault-key-path';
    const envPrompt = process.platform === 'win32'
      ? '/sh echo PATH=%PATH%& if defined KONOHA_MASTER_KEY (echo KONOHA_MASTER_KEY=%KONOHA_MASTER_KEY%) else (echo KONOHA_MASTER_KEY=)& if defined KONOHA_VAULT_KEY_PATH (echo KONOHA_VAULT_KEY_PATH=%KONOHA_VAULT_KEY_PATH%) else (echo KONOHA_VAULT_KEY_PATH=)'
      : '/sh printf "PATH=%s\\nKONOHA_MASTER_KEY=%s\\nKONOHA_VAULT_KEY_PATH=%s\\n" "$PATH" "${KONOHA_MASTER_KEY:-}" "${KONOHA_VAULT_KEY_PATH:-}"';
    const queuedEnv = inbox.enqueuePrompt({
      prompt: envPrompt,
      session_id: 'worker_env_test',
      workspace_root: os.tmpdir()
    });
    await worker.pollAndExecute();
    const fetchedEnv = inbox.getPromptById(queuedEnv.id);
    assert.strictEqual(fetchedEnv.status, 'completed');
    const envSummary = String(fetchedEnv.result_summary || '');
    assert.ok(/^PATH=.+/im.test(envSummary), 'worker env output must include non-empty PATH');
    assert.ok(!envSummary.includes('secret-master-v3-only') && !/^KONOHA_MASTER_KEY=.+/im.test(envSummary));
    assert.ok(!envSummary.includes('/tmp/secret-vault-key-path') && !/^KONOHA_VAULT_KEY_PATH=.+/im.test(envSummary));

    const queuedFail = inbox.enqueuePrompt({ prompt: '/sh exit 7', session_id: 'worker_fail_test', workspace_root: os.tmpdir() });
    await worker.pollAndExecute();
    const fetchedFail = inbox.getPromptById(queuedFail.id);
    assert.strictEqual(fetchedFail.status, 'failed');

    // H7 crypto_vault :memory: isolation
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

    assert.strictEqual(detectExecutingAgent('fix 3d glb mesh topology'), '3D Specialist Yamanaka');
  } finally {
    inbox.closeInboxConnection();
    if (prevRoot && router.setWorkspaceRoot) router.setWorkspaceRoot(prevRoot);
  }
}

async function testSavingsKnowledgeModelsAndLsp(ctx: AuditEnvContext): Promise<void> {
  const { LspManager } = require('../../dist/src/code_intel/lsp_manager');
  const toolsSavings = require('../../dist/src/tools_savings_logger');
  const chuninKnowledge = require('../../dist/src/mcp/chunin_knowledge');
  const clientDiscovery = require('../../dist/src/client_model_discovery');
  const modelRouter = require('../../dist/src/mcp/three_asset/model_router');
  const { applyChuninKnowledgeSchema } = require('@konoha/kernel');
  const SqliteDriver = require('@konoha/kernel').SqliteDatabase;
  const dbMod = require('../../dist/src/db');

  // LspManager concurrent acquireClient single-spawn check (remed H8)
  const fakeScript = path.join(ctx.tmpRoot, 'fake_lsp_counter.js');
  const countFile = path.join(ctx.tmpRoot, 'lsp_starts.txt');
  fs.writeFileSync(fakeScript, `
    const fs = require('fs');
    fs.appendFileSync(${JSON.stringify(countFile)}, '1\\n');
    let buf = Buffer.alloc(0);
    process.stdin.on('data', (c) => {
      buf = Buffer.concat([buf, c]);
      const idx = buf.indexOf('\\r\\n\\r\\n');
      if (idx >= 0) {
        const len = Number(/Content-Length:\\s*(\\d+)/i.exec(buf.slice(0, idx).toString())[1]);
        if (buf.length >= idx + 4 + len) {
          const msg = JSON.parse(buf.slice(idx + 4, idx + 4 + len).toString());
          buf = buf.slice(idx + 4 + len);
          if (msg.method === 'initialize') {
            const payload = JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { capabilities: {} } });
            process.stdout.write('Content-Length: ' + Buffer.byteLength(payload) + '\\r\\n\\r\\n' + payload);
          } else if (msg.method === 'shutdown') {
            const payload = JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: null });
            process.stdout.write('Content-Length: ' + Buffer.byteLength(payload) + '\\r\\n\\r\\n' + payload);
          } else if (msg.method === 'exit') {
            process.exit(0);
          }
        }
      }
    });
  `, 'utf8');
  const lsp = new LspManager();
  const [a1, a2] = await Promise.all([
    lsp.acquireClient(ctx.tmpRoot, 'javascript', 'a.js', { commandOverride: [process.execPath, fakeScript] }),
    lsp.acquireClient(ctx.tmpRoot, 'javascript', 'a.js', { commandOverride: [process.execPath, fakeScript] })
  ]);
  const starts = fs.readFileSync(countFile, 'utf8').trim().split('\n').length;
  assert.strictEqual(a1.available && a2.available && a1.client === a2.client, true, 'H8: concurrent acquireClient must share client');
  assert.strictEqual(starts, 1, 'H8: concurrent acquireClient must spawn server once');
  await lsp.shutdownAll();

  // M21: LspManager concurrent acquireClient shares inFlightAcquires before _evictIfFull yields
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

  // NEW-H1..H3 & M15: savingsLogger + chuninKnowledge + clientDiscovery
  toolsSavings.log('read_file_head', 'test', 42, { client: 'opencode', agent: 'genin' });
  await chuninKnowledge.retrieveRelevant({ topic: 'konoha-v2-check' });
  assert.ok(Array.isArray(clientDiscovery.discoverClientModels()));

  const baselineDb = dbMod.getDb();
  try {
    baselineDb.prepare("INSERT OR REPLACE INTO skills (name, skill_name, type, tags, content, byte_size, line_count) VALUES ('go-test', 'go-test', 'skill', 'go', 'body', 98765, 10)").run();
  } finally {
    baselineDb.close();
  }
  const missingFile = path.join(ctx.tmpRoot, `nonexistent-${Date.now()}.ts`);
  const loggedGrep = toolsSavings.log('token_efficient_grep', JSON.stringify({ query: 'go-test', path: missingFile }), 100, { client: 'codex' });
  const grepVerifyDb = dbMod.getDb();
  try {
    const grepRow = grepVerifyDb.prepare('SELECT total_library_bytes FROM tool_calls WHERE id = ?').get(loggedGrep.lastInsertRowid);
    assert.strictEqual(grepRow.total_library_bytes, 100);
    const explicitLogged = toolsSavings.log('find_skill', 'kw', 50, { client: 'codex' }, 5000);
    const explicitRow = grepVerifyDb.prepare('SELECT total_library_bytes FROM tool_calls WHERE id = ?').get(explicitLogged.lastInsertRowid);
    assert.strictEqual(explicitRow.total_library_bytes, 5000);
  } finally {
    grepVerifyDb.close();
  }

  // M16: short tokens work in chunin_knowledge & 3D model config works without env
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

  delete process.env.KONOHA_3D_MODEL;
  assert.ok(typeof modelRouter.resolveInherited3DModel === 'function');

  // Tunnel removal regression assertions (consolidated from test_no_tunnel_regression)
  const { spawnSync } = require('child_process');
  const rootDir = path.resolve(__dirname, '..', '..');
  assert.ok(!fs.existsSync(path.join(rootDir, 'src', 'tunnel')), 'src/tunnel directory must not exist');
  assert.ok(!fs.existsSync(path.join(rootDir, 'bin', 'commands', 'tunnel.ts')), 'bin/commands/tunnel.ts must not exist');
  assert.ok(!fs.existsSync(path.join(rootDir, 'bin', 'commands', 'tunnel.js')), 'bin/commands/tunnel.js must not exist');
  assert.ok(!fs.existsSync(path.join(rootDir, 'docs', 'CLOUDFLARE_TUNNEL_GUIDE.md')), 'docs/CLOUDFLARE_TUNNEL_GUIDE.md must not exist');

  const tunnelConn = dbMod.getConnection(ctx.testDbPath, false);
  try {
    dbMod.setupSchema(tunnelConn);
    const tables = tunnelConn.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((t: { name: string }) => t.name);
    assert.ok(!tables.includes('tunnel_config'), 'tunnel_config table must not exist in SQLite schema');
    const tgRow = tunnelConn.prepare('SELECT transport FROM telegram_config WHERE id = 1').get();
    assert.strictEqual(tgRow.transport, 'polling', 'telegram transport must default to polling');
  } finally {
    tunnelConn.close();
  }

  const cliRes = spawnSync(process.execPath, [path.join(rootDir, 'dist', 'bin', 'cli.js'), 'tunnel'], {
    encoding: 'utf8'
  });
  assert.strictEqual(cliRes.status, 1, 'konoha tunnel must exit with code 1');
  assert.ok(cliRes.stderr.includes('Unknown command: tunnel') || cliRes.stdout.includes('Unknown command: tunnel'));

  const webServerCode = fs.readFileSync(path.join(rootDir, 'src', 'web_server.ts'), 'utf8');
  assert.ok(!webServerCode.includes('tunnel') && !webServerCode.includes('cf-access'));
  const servicesCtrlCode = fs.readFileSync(path.join(rootDir, 'src', 'web', 'controllers', 'services_controller.ts'), 'utf8');
  assert.ok(!servicesCtrlCode.includes('_handleTunnel') && !servicesCtrlCode.includes('/api/v1/tunnel'));
}

async function runSecurityAuditRuntimeCases(): Promise<void> {
  await withIsolatedAuditEnv('konoha-sec-rt-', async (ctx: AuditEnvContext) => {
    await testRouterProtocolInboxWorkerAndVault(ctx);
    await testSavingsKnowledgeModelsAndLsp(ctx);
  });
  console.log('✓ Security audit runtime/MCP/inbox/worker/LSP cases passed');
}

module.exports = { runSecurityAuditRuntimeCases };
