#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

async function runBatch17Tests() {
  console.log('Running test_core_ts_batch17.js...');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-b17-'));
  const prevHome = process.env.HOME;
  const prevDbPath = process.env.KONOHA_DB_PATH;
  const prevSemantic = process.env.KONOHA_SEMANTIC_SEARCH;
  const prevAgent = process.env.KONOHA_AGENT;
  const prevReadonly = process.env.KONOHA_READONLY;
  const testDbPath = path.join(tmpRoot, '.konoha', 'konoha.db');
  fs.mkdirSync(path.dirname(testDbPath), { recursive: true });
  process.env.HOME = tmpRoot;
  process.env.KONOHA_DB_PATH = testDbPath;
  process.env.KONOHA_SEMANTIC_SEARCH = '0';
  process.env.KONOHA_AGENT = 'anbu';
  delete process.env.KONOHA_READONLY;

  let conn: { close(): void } | null = null;
  let store: { closeConnection(): void } | null = null;
  let db: { DB_PATH: string | null } | null = null;
  let origDbPath: string | null = null;

  try {
    const modules = [
      'code_intel/auto_index',
      'code_intel/search_setup',
      'code_intel/related',
      'code_intel/impact',
      'code_intel/query',
      'code_intel/genin_retrieval',
      'mcp/memory_subagent_async',
      'workflow/jonin-builder/project_skill_generator',
      'workflow/qa-automation/qa_tools',
      'telegram/session_commands',
      'telegram/notifier'
    ];

    for (const modRel of modules) {
      assert.ok(fs.existsSync(path.join(ROOT, 'src', `${modRel}.ts`)), `missing src/${modRel}.ts`);
      assert.strictEqual(fs.existsSync(path.join(ROOT, 'src', `${modRel}.js`)), false, `unexpected shim src/${modRel}.js`);
      assert.strictEqual(fs.existsSync(path.join(ROOT, 'dist', `${modRel}.js`)), false, `unexpected flat dist/${modRel}.js`);
      const compiledPath = path.join(ROOT, 'dist', 'src', `${modRel}.js`);
      assert.ok(fs.existsSync(compiledPath), `missing ${compiledPath}`);
      const loaded = require(compiledPath);
      assert.ok(Object.keys(loaded).length > 0, `empty exports for dist/src/${modRel}.js`);
    }

    const dbMod = require('../dist/src/db');
    const storeMod = require('../dist/src/code_intel/store');
    db = dbMod;
    store = storeMod;
    origDbPath = dbMod.DB_PATH;
    dbMod.DB_PATH = testDbPath;
    const activeConn = dbMod.getConnection(testDbPath, false);
    conn = activeConn;
    dbMod.setupSchema(activeConn);

    const repoDir = path.join(tmpRoot, 'sample-repo');
    fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'src', 'alpha.js'), 'function computeWidgetTotal(a, b) { return a + b; }\nmodule.exports = { computeWidgetTotal };\n');
    fs.writeFileSync(path.join(repoDir, 'src', 'beta.js'), 'const { computeWidgetTotal } = require("./alpha");\nfunction runBeta() { return computeWidgetTotal(1, 2); }\nmodule.exports = { runBeta };\n');

    // auto_index + search_setup
    const autoIndex = require('../dist/src/code_intel/auto_index');
    assert.strictEqual(autoIndex.isUsableRoot({ status: 'fresh' }), true);
    assert.strictEqual(autoIndex.isUsableRoot({ status: 'stale', indexed_at: null }), false);
    assert.strictEqual(autoIndex.isUsableRoot({ status: 'stale', indexed_at: '2026-01-01' }), true);

    process.env.KONOHA_READONLY = '1';
    assert.strictEqual(autoIndex.ensureRootIndexed(conn, repoDir), null);
    delete process.env.KONOHA_READONLY;

    const rootRow = autoIndex.ensureRootIndexed(conn, repoDir);
    assert.ok(rootRow && rootRow.root_hash);
    assert.ok(autoIndex.describeMissingRoot(conn, '/missing/dir').includes('root not indexed'));

    const searchSetup = require('../dist/src/code_intel/search_setup');
    const emptySetup = searchSetup.prepareSearchSetup({ query: '   ', conn }, 'disabled');
    assert.ok(emptySetup.earlyReturn && emptySetup.earlyReturn.total === 0);

    // query + related + genin_retrieval
    const query = require('../dist/src/code_intel/query');
    assert.strictEqual(query.toFtsQuery('compute_widget!'), '"compute_widget"*');
    const searchRes = query.search({ conn, rootPath: repoDir, query: 'computeWidgetTotal' });
    assert.ok(searchRes.total >= 1);
    const asyncSearchRes = await query.searchAsync({ conn, rootPath: repoDir, query: 'computeWidgetTotal', semantic: false, rerank: false });
    assert.ok(asyncSearchRes.total >= 1);
    const symRes = query.findSymbol({ conn, rootPath: repoDir, name: 'computeWidgetTotal' });
    assert.ok(symRes.symbols.length >= 1);
    const ctxErr = query.getContext({ conn, rootPath: repoDir, relPath: 'src/nope.js' });
    assert.ok(ctxErr.error);
    const ctxOk = query.getContext({ conn, rootPath: repoDir, relPath: 'src/alpha.js' });
    assert.ok(ctxOk.text.includes('computeWidgetTotal'));
    const impRes = query.impact({ conn, rootPath: repoDir, name: 'computeWidgetTotal' });
    assert.strictEqual(impRes.name, 'computeWidgetTotal');

    const relatedMod = require('../dist/src/code_intel/related');
    const relRes = relatedMod.related({ conn, rootPath: repoDir, file: 'src/alpha.js' });
    assert.ok(Array.isArray(relRes.related));
    const relAsyncRes = await relatedMod.relatedAsync({ conn, rootPath: repoDir, file: 'src/alpha.js', semantic: false, rerank: false });
    assert.ok(Array.isArray(relAsyncRes.related));
    assert.ok(query.status({ conn, rootPath: repoDir }).roots.length === 1);

    const retrieval = require('../dist/src/code_intel/genin_retrieval');
    assert.strictEqual(retrieval.retrieveUnifiedContextSync({ projectPath: '/' }).available, false);
    const retSync = retrieval.retrieveUnifiedContextSync({
      conn, projectPath: repoDir, query: 'computeWidgetTotal', maxChars: 600, dbPath: testDbPath
    });
    assert.strictEqual(retSync.available, true);
    assert.ok(retSync.text.length <= 600);
    const retAsync = await retrieval.retrieveUnifiedContextAsync({
      conn, projectPath: repoDir, query: 'computeWidgetTotal', lsp: false, maxChars: 600, dbPath: testDbPath
    });
    assert.strictEqual(retAsync.available, true);

    // memory_subagent_async
    const subagentAsync = require('../dist/src/mcp/memory_subagent_async');
    const badSubagent = JSON.parse(await subagentAsync.runMcpAgentAsync('genin', '', null, null, { projectPath: repoDir }));
    assert.strictEqual(badSubagent.status, 'error');
    assert.ok(badSubagent.error);
    const geninAsyncRes = JSON.parse(await subagentAsync.runMcpAgentAsync('genin', 'Inspect computeWidgetTotal behavior', null, null, { projectPath: repoDir }));
    assert.strictEqual(geninAsyncRes.agent, 'genin');
    assert.ok(typeof geninAsyncRes.instructions === 'string' || typeof geninAsyncRes.prompt === 'string');

    // project_skill_generator
    const psg = require('../dist/src/workflow/jonin-builder/project_skill_generator');
    assert.strictEqual(psg.toProjectSlug('My Cool App!'), 'my-cool-app');
    const genSkill = psg.generateAndIndexProjectFrontendSkill({
      projectPath: repoDir,
      projectName: 'sample-app',
      framework: 'sveltekit',
      autoIndex: false
    });
    assert.strictEqual(genSkill.status, 'generated');
    assert.ok(fs.readFileSync(genSkill.skill_path, 'utf8').includes('Build by konoha'));

    // qa_tools
    const qaTools = require('../dist/src/workflow/qa-automation/qa_tools');
    const qaAbort = qaTools.qaE2eRun({
      project_path: repoDir,
      mock_report: { errors: [{ message: 'Config syntax failure' }], suites: [] }
    });
    assert.strictEqual(qaAbort.status, 'error');
    const qaOk = qaTools.qaE2eRun({
      project_path: repoDir,
      mock_report: { suites: [{ file: 'tests/smoke.spec.js', specs: [{ title: 'home', tests: [{ status: 'expected', results: [{ duration: 12 }] }] }] }] }
    });
    assert.strictEqual(qaOk.status, 'passed');
    assert.strictEqual(qaTools.cancelQaRun('missing-run').found, false);

    // session_commands
    const sessCmds = require('../dist/src/telegram/session_commands');
    assert.strictEqual(sessCmds.createSession('123', 'unknown', repoDir).success, false);
    assert.strictEqual(sessCmds.createSession('123', 'codex', tmpRoot, { canonicalMap: { codex: 'codex' } }).success, false);
    assert.ok(sessCmds.formatSessionList('123').includes('ACTIVE SESSIONS'));

    // notifier
    const notifier = require('../dist/src/telegram/notifier');
    const reportText = notifier.formatTaskReport({ title: 'Batch 17 Check', status: 'SUCCESS', slopFindings: 0 });
    assert.ok(reportText.includes('[KONOHA TASK REPORT]'));
    const origSend = notifier.sendTelegramMessage;
    let captured: string | null = null;
    notifier.sendTelegramMessage = async (txt: string) => { captured = txt; return { ok: true }; };
    try {
      const sent = await notifier.sendTaskCompletedNotification({ title: 'Stubbed', taskId: 'b17-notify' });
      assert.strictEqual(sent.ok, true);
      assert.ok(captured && (captured as string).includes('Stubbed'));
    } finally {
      notifier.sendTelegramMessage = origSend;
    }

    console.log('✓ All test_core_ts_batch17 checks passed cleanly!');
  } finally {
    if (conn) { try { conn.close(); } catch (_) { /* ignore */ } }
    if (store) { try { store.closeConnection(); } catch (_) { /* ignore */ } }
    if (db && origDbPath !== null) db.DB_PATH = origDbPath;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevDbPath === undefined) delete process.env.KONOHA_DB_PATH;
    else process.env.KONOHA_DB_PATH = prevDbPath;
    if (prevSemantic === undefined) delete process.env.KONOHA_SEMANTIC_SEARCH;
    else process.env.KONOHA_SEMANTIC_SEARCH = prevSemantic;
    if (prevAgent === undefined) delete process.env.KONOHA_AGENT;
    else process.env.KONOHA_AGENT = prevAgent;
    if (prevReadonly === undefined) delete process.env.KONOHA_READONLY;
    else process.env.KONOHA_READONLY = prevReadonly;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runBatch17Tests().catch((err) => {
  console.error(err);
  process.exit(1);
});
