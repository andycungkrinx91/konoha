'use strict';

/**
 * Core TS batch behavioral checks — Part 3 (Batches 5 and 10).
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {
  REPO_ROOT,
  assertPureTsCompiled,
  withBatchIsolation,
  makeStoredZip,
  makeAnimatedWebpBytes
} = require('./core_ts_batch_shared.ts');

/** Run Core TS Batch 5 checks: guardrails, db salvage, doc engines/cover, qa_codify, search, ai_detector, retry, lsp_manager, checkpointer. */
async function runBatch5() {
  await withBatchIsolation('konoha-core-ts-b5-', async (tmpRoot) => {
    const guardrails = require('@konoha/primitives');
    assert.strictEqual(guardrails.checkCommandGuardrails('rtk pnpm test'), null);
    assert.strictEqual(guardrails.checkCommandGuardrails('cat package.json').category, 'read-bypass');
    assert.strictEqual(guardrails.checkCommandGuardrails('node -e "1"').category, 'interpreter-bypass');
    assert.strictEqual(guardrails.checkCommandGuardrails('git reset --hard').category, 'destructive-git');
    assert.strictEqual(guardrails.checkCommandGuardrails('cat .env.local').category, 'secrets');
    const checkerFn = new Function(`return (${guardrails.buildGuardrailCheckerSource()});`)();
    assert.strictEqual(checkerFn('cat foo.txt').category, 'read-bypass');
    assert.strictEqual(checkerFn('rtk pnpm lint'), null);

    const salvage = require('@konoha/kernel');
    assert.throws(() => salvage.quoteIdent('bad;ident'), /Invalid SQLite identifier/);
    assert.strictEqual(salvage.quoteIdent('tasks'), '"tasks"');
    const { DatabaseSync } = require('node:sqlite');
    const srcDb = path.join(tmpRoot, 'source.db');
    const outDb = path.join(tmpRoot, 'salvaged.db');
    const sqlDb = new DatabaseSync(srcDb);
    sqlDb.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL);');
    sqlDb.exec('CREATE TRIGGER tr_noop AFTER INSERT ON notes BEGIN SELECT 1; END;');
    sqlDb.prepare('INSERT INTO notes (body) VALUES (?)').run('first');
    sqlDb.prepare('INSERT INTO notes (body) VALUES (?)').run('second');
    assert.strictEqual(salvage.buildSafeTableDdl(sqlDb, 'notes', 'PRAGMA user_version = 1').ok, false);
    sqlDb.close();
    const res = salvage.salvageDatabase(srcDb, outDb, { stagingDir: tmpRoot });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.tables, 1);
    assert.strictEqual(res.rows, 2);
    assert.ok(res.rejectedObjects.some((o: { type: string }) => o.type === 'trigger'));

    const anim = require(path.join(REPO_ROOT, 'dist/src/workflow/tokubetsu-scribe/doc_engine_animation'));
    assert.strictEqual(anim.resolveDurationSec({ duration_ms: 4800 }), 4.8);
    assert.strictEqual(anim.resolveDurationSec({}), 3);
    assert.strictEqual(anim.EDGE_PERIOD_SEC, 2.4);
    assert.strictEqual(anim.validateAnimatedWebP(path.join(tmpRoot, 'missing.webp')).valid, false);
    const badWebp = path.join(tmpRoot, 'single.webp');
    fs.writeFileSync(badWebp, makeAnimatedWebpBytes(1));
    assert.strictEqual(anim.validateAnimatedWebP(badWebp).valid, false);
    const goodWebp = path.join(tmpRoot, 'multi.webp');
    fs.writeFileSync(goodWebp, makeAnimatedWebpBytes(3));
    const webpInfo = anim.validateAnimatedWebP(goodWebp);
    assert.strictEqual(webpInfo.valid, true);
    assert.strictEqual(webpInfo.frameCount, 3);
    assert.strictEqual(webpInfo.totalDurationMs, 360);
    assert.strictEqual((await anim.animationExport({ input_path: path.join(tmpRoot, 'absent.svg') })).success, false);

    const ext = require(path.join(REPO_ROOT, 'dist/src/workflow/kage-reviewer/docs_ai_extractors'));
    const docxPath = path.join(tmpRoot, 'sample.docx');
    fs.writeFileSync(
      docxPath,
      makeStoredZip([
        { name: 'word/document.xml', content: '<w:document><w:body><w:p><w:r><w:t>Hello Architecture</w:t></w:r></w:p></w:body></w:document>' },
        { name: 'docProps/core.xml', content: '<cp:coreProperties><dc:title>Spec</dc:title></cp:coreProperties>' }
      ])
    );
    assert.ok(ext.listZipEntriesPureJs(docxPath).includes('word/document.xml'));
    const parsedDocx = ext.extractDocx(docxPath);
    assert.deepStrictEqual(parsedDocx.paragraphs, ['Hello Architecture']);
    assert.strictEqual(parsedDocx.hasWatermark, false);
    const corruptPdf = path.join(tmpRoot, 'corrupt.pdf');
    fs.writeFileSync(corruptPdf, Buffer.alloc(2500, 'x'));
    const parsedPdf = ext.extractPdf(corruptPdf);
    assert.ok(parsedPdf.error && parsedPdf.error.includes('Unable to extract readable text layer'));

    const sheet = require(path.join(REPO_ROOT, 'dist/src/workflow/tokubetsu-scribe/doc_engine_spreadsheet'));
    assert.strictEqual(sheet.sanitizeFormula('=SUM(A1:A3)'), 'SUM(A1:A3)');
    assert.strictEqual(sheet.sanitizeFormula('="a|b"'), '"a|b"');
    assert.throws(() => sheet.sanitizeFormula('=WEBSERVICE("https://x.test")'), /function not allowed/);
    assert.throws(() => sheet.sanitizeFormula('=cmd|\' /C calc\'!A0'), /DDE link operator/);
    const xlsxPath = path.join(tmpRoot, 'out.xlsx');
    const xlsxRes = await sheet.spreadsheetCreate({
      output_path: xlsxPath,
      sheets: [{ name: 'Data', headers: ['Metric', 'Value'], rows: [['Throughput', 100], ['Ratio', { formula: '=sum(B2:B2)' }]] }]
    });
    assert.strictEqual(xlsxRes.success, true);
    assert.ok(fs.existsSync(xlsxPath));
    assert.ok(ext.extractXlsx(xlsxPath).lowercaseFormulas.includes('sum(B2:B2)'));

    const cover = require(path.join(REPO_ROOT, 'dist/src/workflow/tokubetsu-scribe/document_cover'));
    assert.strictEqual(cover.selectCoverModel('orbital_quantum_rings'), 'orbital_quantum_rings');
    assert.strictEqual(cover.selectGradientTheme('ocean_teal').key, 'theme_01');
    const coverHtml = cover.renderCoverArtworkHtml(cover.GRADIENT_THEMES.theme_01, { title: 'System: Overview' }, true);
    assert.ok(coverHtml.includes('PRODUCTION TECHNICAL STANDARD') && coverHtml.includes('width: 1920px'));
    assert.ok(cover.renderHtmlGradientBar(cover.GRADIENT_THEMES.theme_01.colors).includes('grad-rule-bar'));

    const codify = require(path.join(REPO_ROOT, 'dist/src/workflow/qa-automation/qa_codify'));
    assert.strictEqual(codify.stripAnsi('\u001b[32mPASS\u001b[0m'), 'PASS');
    assert.strictEqual(codify.getSha256('abc').length, 64);
    const flow = JSON.stringify([['open', '/'], ['find', 'role', 'button', '--name', 'Go', 'click'], ['wait', '--text', 'Ready']]);
    const built = codify.buildSpecFile(flow, codify.getSha256(flow), 'Smoke flow');
    assert.strictEqual(built.stepCount, 3);
    assert.ok(built.content.includes('getByRole("button", { name: "Go" })'));
    assert.throws(() => codify.buildSpecFile(JSON.stringify([['click', '@e1']]), 'h', 'Bad'), /not stable/);
    assert.throws(() => codify.qaCodify({}), /Missing required argument: flow_path/);
    const flowFile = path.join(tmpRoot, 'flow.json');
    const specOut = path.join(tmpRoot, 'out.spec.js');
    fs.writeFileSync(flowFile, flow);
    const codifyRes = codify.qaCodify({ flow_path: flowFile, out_path: specOut, skip_verification: true });
    assert.strictEqual(codifyRes.status, 'success');
    assert.strictEqual(codifyRes.verified, true);
    assert.ok(fs.existsSync(specOut));

    const search = require(path.join(REPO_ROOT, 'dist/src/mcp/web_search_engines'));
    process.env.NODE_ENV = 'test';
    const candidates = await search.getCandidateInstances();
    assert.strictEqual(candidates[0].url, 'https://searx.local/');
    const best = await search.resolveBestInstance(candidates);
    assert.strictEqual(best, 'https://searx.local/');
    assert.strictEqual((await search.querySearxng(best, 'konoha', 2))[0].source, 'SearXNG');
    assert.strictEqual((await search.queryDuckDuckGo('konoha', 2))[0].source, 'DuckDuckGo');
    assert.strictEqual((await search.queryWikipedia('konoha', 2))[0].source, 'Wikipedia');

    const ai = require(path.join(REPO_ROOT, 'dist/src/workflow/jonin-builder/ai_detector'));
    assert.strictEqual(ai.classify(15), 'Human-Built');
    assert.strictEqual(ai.classify(70), 'AI-Generated');
    assert.ok(ai.detectWebsiteAi('').error);
    const cleanDir = path.join(tmpRoot, 'clean-site');
    fs.mkdirSync(cleanDir);
    fs.writeFileSync(path.join(cleanDir, 'index.html'), '<html><head><title>Acme</title></head><body><h1>Docs</h1></body></html>');
    assert.strictEqual(ai.detectWebsiteAi(cleanDir).score, 0);
    const aiSite = path.join(tmpRoot, 'ai-site');
    fs.mkdirSync(aiSite);
    fs.writeFileSync(path.join(aiSite, 'index.html'), '<html><head><meta name="generator" content="v0"></head><body>Lorem ipsum</body></html>');
    fs.writeFileSync(path.join(aiSite, 'package.json'), '{"dependencies":{"lucide-react":"^1.0.0"}}');
    const aiOut = ai.detectWebsiteAi(aiSite);
    assert.ok(aiOut.score >= 30 && aiOut.findings.some((f: { rule: string }) => f.rule === 'ICON-01'));

    const retry = require(path.join(REPO_ROOT, 'dist/src/bridge/request_retry'));
    assert.strictEqual(retry.isTransportRetryable('ECONNREFUSED'), true);
    assert.strictEqual(retry.isTransportRetryable('ECONNRESET'), false);
    assert.strictEqual(retry.parseRetryAfterHeader('5'), 5000);
    assert.strictEqual(retry.classifyRetryDecision({ attempt: 1, res: { headersSent: true }, statusCode: 503 }).reason, 'response_already_flushed');
    assert.strictEqual(retry.extractUpstreamMessage('{"error":{"message":"rate limit"}}'), 'rate limit');
    let calls = 0;
    const fwdRes = await retry.forwardWithRetry({
      url: 'http://127.0.0.1:9999/v1/chat/completions',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      sleep: async () => {},
      dispatch: async (attempt: number) => {
        calls += 1;
        if (attempt === 1) {
          return { kind: 'response', attempt, statusCode: 503, retryAfter: '0', body: { on: (ev: string, fn: () => void) => { if (ev === 'end') fn(); } } };
        }
        return { kind: 'response', attempt, statusCode: 200, retryAfter: undefined, body: {} };
      }
    });
    assert.strictEqual(fwdRes.delivered, true);
    assert.strictEqual(calls, 2);
    assert.strictEqual(fwdRes.retried.length, 1);

    const { LspManager, _findExecutable } = require(path.join(REPO_ROOT, 'dist/src/code_intel/lsp_manager'));
    assert.strictEqual(_findExecutable(''), null);
    const mgr = new LspManager({ maxClients: 2, idleTtlMs: 5000 });
    try {
      process.env.KONOHA_LSP_ENABLE = '0';
      assert.deepStrictEqual(mgr.resolveServerSpec('typescript', 'a.ts'), { available: false, reason: 'disabled_by_env' });
      delete process.env.KONOHA_LSP_ENABLE;
      assert.deepStrictEqual(mgr.resolveServerSpec('java', 'Main.java'), { available: false, reason: 'unsupported_language' });
      assert.strictEqual((await mgr.acquireClient(REPO_ROOT, 'typescript', 'src/guardrails.ts', { commandOverride: 'nonexistent-lsp-bin-xyz' })).available, false);
      assert.deepStrictEqual(await mgr.enrichContext({ rootPath: REPO_ROOT, relPath: 'src/guardrails.ts', startLine: 0 }), {
        lsp_available: false, reason: 'no_context_span'
      });
      assert.strictEqual(mgr.getStatusSnapshot().active_count, 0);
    } finally {
      await mgr.shutdownAll();
    }

    const Database = require('@konoha/kernel').SqliteDatabase;
    const { KonohaCheckpointSaver } = require(path.join(REPO_ROOT, 'dist/src/mcp/langgraph/checkpointer'));
    const ckDb = new Database(':memory:');
    try {
      const saver = new KonohaCheckpointSaver(ckDb);
      const cfg = await saver.put(
        { configurable: { thread_id: 't-b5', checkpoint_ns: '' } },
        { v: 4, id: 'ckpt-1', ts: new Date().toISOString(), channel_values: { step: 1 }, channel_versions: {}, versions_seen: {} },
        { source: 'input', step: 1, parents: {} },
        {}
      );
      await saver.putWrites(cfg, [['ch', { ok: true }]], 'task-1', 'z');
      const tuple = await saver.getTuple(cfg);
      assert.ok(tuple && tuple.checkpoint.id === 'ckpt-1' && tuple.pendingWrites.length === 1);
      const listed: unknown[] = [];
      for await (const item of saver.list({ configurable: { thread_id: 't-b5' } })) listed.push(item);
      assert.strictEqual(listed.length, 1);
      const syncPut = saver.putCheckpointSync({ threadId: 't-b5-sync', channelValues: { k: 'v' }, metadata: { tag: 'sync' } });
      assert.strictEqual(saver.getLatestCheckpointSync({ threadId: 't-b5-sync' }).checkpoint_id, syncPut.checkpoint_id);
      await saver.deleteThread('t-b5');
      assert.strictEqual(await saver.getTuple({ configurable: { thread_id: 't-b5', checkpoint_ns: '' } }), undefined);
    } finally {
      ckDb.close();
    }
  });
}

/** Run Core TS Batch 10 checks: db, authz, vector backfill/search, project_konoha_mcp_guardrail, static_files, token_sampler. */
async function runBatch10() {
  await withBatchIsolation('konoha-batch10-', async (tmpRoot) => {
    process.env.KONOHA_SEMANTIC_SEARCH = '0';
    for (const mod of ['db', 'project_konoha_mcp_guardrail', 'web/static_files', 'token_sampler']) {
      assertPureTsCompiled(mod);
    }

    const db = require(path.join(REPO_ROOT, 'dist/src/db'));
    const distDb = require(path.join(REPO_ROOT, 'dist/src/db'));
    const dbPath = path.join(tmpRoot, 'test.db');
    db.DB_PATH = dbPath;
    assert.strictEqual(distDb.DB_PATH, dbPath, 'DB_PATH setter must stay live across shim/dist');
    assert.strictEqual(process.env.KONOHA_DB_PATH, dbPath, 'DB_PATH setter must sync KONOHA_DB_PATH');
    assert.throws(() => db.openRawConnection(''), /requires an explicit database path/i);

    const conn = db.getConnection(dbPath, false);
    db.setupSchema(conn);
    const schemaCheck = db.validateCanonicalSchema(conn);
    assert.strictEqual(schemaCheck.valid, true, `Canonical schema check failed: ${schemaCheck.errors.join('; ')}`);
    assert.strictEqual(db.sanitizeFts5Query('AND memory OR foo*'), 'and memory OR foo*');
    assert.strictEqual(db.sanitizeFts5Query('AND *foo OR'), 'and foo or');
    conn.close();

    const authz = require('@konoha/domain');
    assert.strictEqual(authz.classifySkill('anbu-skill').red, false);
    assert.strictEqual(authz.classifySkill('akatsuki-skill').red, true);
    assert.strictEqual(authz.authorizeSkillAccess({ skillName: 'akatsuki-skill', agentName: 'genin' }).authorized, false);
    assert.strictEqual(authz.authorizeSkillAccess({ skillName: 'akatsuki-skill', agentName: 'akatsuki' }).authorized, true);
    assert.throws(
      () => authz.assertLabDbPath(dbPath),
      (err: { code?: string }) => err && err.code === authz.LAB_DB_ISOLATION_VIOLATION
    );

    const kernel = require('@konoha/kernel');
    const memConn = db.getConnection(':memory:', false);
    db.setupSchema(memConn);
    assert.strictEqual(await kernel.backfillAllEmbeddings(memConn, false), 0);
    assert.deepStrictEqual(kernel.findSkillSemantic(memConn, ''), []);
    assert.strictEqual(kernel.reciprocalRankFusion([['a', 'b'], ['b', 'a']], 60).length, 2);
    memConn.close();

    assert.ok(kernel.PLUGIN_MANIFEST_JSON.includes('konoha-mcp-guard'));
    const guard = require(path.join(REPO_ROOT, 'dist/src/project_konoha_mcp_guardrail'));
    const outsideEval = guard.evaluateProjectMcpGuardrail(
      { tool_name: 'read_file', tool_input: { path: path.join(tmpRoot, 'x.txt') }, cwd: tmpRoot },
      { projectRoot: tmpRoot }
    );
    assert.strictEqual(outsideEval.allowed, true);
    assert.strictEqual(outsideEval.enforced, false);
    const secretWrite = guard.evaluateProjectMcpGuardrail(
      { tool_name: 'write_file', tool_input: { path: path.join(REPO_ROOT, '.env.local') } },
      { projectRoot: REPO_ROOT }
    );
    assert.strictEqual(secretWrite.allowed, false);
    assert.strictEqual(secretWrite.code, 'SECRET_FILE_WRITE_DENIED');

    const staticFiles = require(path.join(REPO_ROOT, 'dist/src/web/static_files'));
    assert.ok(staticFiles.MIME_TYPES['.html'].includes('text/html'));
    assert.strictEqual(staticFiles.serveAssetFile({ writeHead() {}, end() {} }, '/assets/nonexistent-batch10-probe.png'), false);

    const tokenSampler = require(path.join(REPO_ROOT, 'dist/src/token_sampler'));
    assert.strictEqual(tokenSampler.countTiktoken(''), 0);
    assert.ok(tokenSampler.countTiktoken('Konoha Batch 10 token count probe') > 0);
    const drift = tokenSampler.getDriftMetrics({ force: true });
    assert.ok(drift.sampleCount >= 2, `Expected >= 2 sample docs from dist/ fallback, got ${drift.sampleCount}`);
  });
}

module.exports = { runBatch5, runBatch10 };
