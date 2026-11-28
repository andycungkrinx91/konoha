#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * tests/test_core_ts_batch5.js
 *
 * Behavioral and edge-case regression suite for Core TS Batch 5:
 * guardrails, db_recovery_salvage, doc_engine_animation, docs_ai_extractors,
 * doc_engine_spreadsheet, qa_codify, web_search_engines, ai_detector,
 * bridge/request_retry, document_cover, code_intel/lsp_manager, and
 * mcp/langgraph/checkpointer.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function makeStoredZip(entries) {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const { name, content } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.from(content, 'utf8');

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt32LE(dataBuf.length, 20);
    cd.writeUInt32LE(dataBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);

    localParts.push(local, nameBuf, dataBuf);
    cdParts.push(cd, nameBuf);
    offset += 30 + nameBuf.length + dataBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function makeChunk(type, payload) {
  const pad = payload.length % 2 === 1 ? Buffer.alloc(1) : Buffer.alloc(0);
  const hdr = Buffer.alloc(8);
  hdr.write(type, 0, 4, 'ascii');
  hdr.writeUInt32LE(payload.length, 4);
  return Buffer.concat([hdr, payload, pad]);
}

function makeAnimatedWebpBytes(frames = 2) {
  const vp8x = Buffer.alloc(10);
  vp8x.writeUInt8(0x02, 0);
  vp8x.writeUInt16LE(63, 4);
  vp8x.writeUInt16LE(63, 7);

  const anim = Buffer.alloc(6);
  anim.writeUInt16LE(0, 4);

  const chunks = [makeChunk('VP8X', vp8x), makeChunk('ANIM', anim)];
  for (let i = 0; i < frames; i++) {
    const anmf = Buffer.alloc(16);
    anmf.writeUInt16LE(120, 12);
    chunks.push(makeChunk('ANMF', anmf));
  }
  const body = Buffer.concat(chunks);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 4, 'ascii');
  riff.writeUInt32LE(4 + body.length, 4);
  riff.write('WEBP', 8, 4, 'ascii');
  return Buffer.concat([riff, body]);
}

function checkGuardrailsAndSalvage(tmpRoot) {
  const guardrails = require(path.join(ROOT, 'dist', 'src', 'guardrails'));
  assert.strictEqual(guardrails.checkCommandGuardrails('rtk pnpm test'), null);
  assert.strictEqual(guardrails.checkCommandGuardrails('cat package.json').category, 'read-bypass');
  assert.strictEqual(guardrails.checkCommandGuardrails('node -e "1"').category, 'interpreter-bypass');
  assert.strictEqual(guardrails.checkCommandGuardrails('git reset --hard').category, 'destructive-git');
  assert.strictEqual(guardrails.checkCommandGuardrails('cat .env.local').category, 'secrets');

  const checkerFn = new Function(`return (${guardrails.buildGuardrailCheckerSource()});`)();
  assert.strictEqual(checkerFn('cat foo.txt').category, 'read-bypass');
  assert.strictEqual(checkerFn('rtk pnpm lint'), null);

  const salvage = require(path.join(ROOT, 'dist', 'src', 'db_recovery_salvage'));
  assert.throws(() => salvage.quoteIdent('bad;ident'), /Invalid SQLite identifier/);
  assert.strictEqual(salvage.quoteIdent('tasks'), '"tasks"');

  const { DatabaseSync } = require('node:sqlite');
  const srcDb = path.join(tmpRoot, 'source.db');
  const outDb = path.join(tmpRoot, 'salvaged.db');
  const db = new DatabaseSync(srcDb);
  db.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL);');
  db.exec("CREATE TRIGGER tr_noop AFTER INSERT ON notes BEGIN SELECT 1; END;");
  db.prepare('INSERT INTO notes (body) VALUES (?)').run('first');
  db.prepare('INSERT INTO notes (body) VALUES (?)').run('second');
  const rejectedDdl = salvage.buildSafeTableDdl(db, 'notes', 'PRAGMA user_version = 1');
  assert.strictEqual(rejectedDdl.ok, false);
  db.close();

  const res = salvage.salvageDatabase(srcDb, outDb, { stagingDir: tmpRoot });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.tables, 1);
  assert.strictEqual(res.rows, 2);
  assert.ok(res.rejectedObjects.some((o) => o.type === 'trigger'));
}

async function checkDocEnginesAndCover(tmpRoot) {
  const anim = require(path.join(ROOT, 'dist', 'src', 'workflow', 'tokubetsu-scribe', 'doc_engine_animation'));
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

  const missingAnimRes = await anim.animationExport({ input_path: path.join(tmpRoot, 'absent.svg') });
  assert.strictEqual(missingAnimRes.success, false);

  const ext = require(path.join(ROOT, 'dist', 'src', 'workflow', 'kage-reviewer', 'docs_ai_extractors'));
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

  const sheet = require(path.join(ROOT, 'dist', 'src', 'workflow', 'tokubetsu-scribe', 'doc_engine_spreadsheet'));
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

  const cover = require(path.join(ROOT, 'dist', 'src', 'workflow', 'tokubetsu-scribe', 'document_cover'));
  assert.strictEqual(cover.selectCoverModel('orbital_quantum_rings'), 'orbital_quantum_rings');
  assert.strictEqual(cover.selectGradientTheme('ocean_teal').key, 'theme_01');
  const coverHtml = cover.renderCoverArtworkHtml(cover.GRADIENT_THEMES.theme_01, { title: 'System: Overview' }, true);
  assert.ok(coverHtml.includes('PRODUCTION TECHNICAL STANDARD') && coverHtml.includes('width: 1920px'));
  assert.ok(cover.renderHtmlGradientBar(cover.GRADIENT_THEMES.theme_01.colors).includes('grad-rule-bar'));
}

async function checkQaSearchAiDetectorAndRetry(tmpRoot) {
  const codify = require(path.join(ROOT, 'dist', 'src', 'workflow', 'qa-automation', 'qa_codify'));
  assert.strictEqual(codify.stripAnsi('\u001b[32mPASS\u001b[0m'), 'PASS');
  assert.strictEqual(codify.getSha256('abc').length, 64);

  const flow = JSON.stringify([['open', '/'], ['find', 'role', 'button', '--name', 'Go', 'click'], ['wait', '--text', 'Ready']]);
  const built = codify.buildSpecFile(flow, codify.getSha256(flow), 'Smoke flow');
  assert.strictEqual(built.stepCount, 3);
  assert.ok(built.content.includes("getByRole(\"button\", { name: \"Go\" })"));
  assert.throws(() => codify.buildSpecFile(JSON.stringify([['click', '@e1']]), 'h', 'Bad'), /not stable/);
  assert.throws(() => codify.qaCodify({}), /Missing required argument: flow_path/);

  const flowFile = path.join(tmpRoot, 'flow.json');
  const specOut = path.join(tmpRoot, 'out.spec.js');
  fs.writeFileSync(flowFile, flow);
  const codifyRes = codify.qaCodify({ flow_path: flowFile, out_path: specOut, skip_verification: true });
  assert.strictEqual(codifyRes.status, 'success');
  assert.strictEqual(codifyRes.verified, true);
  assert.ok(fs.existsSync(specOut));

  const search = require(path.join(ROOT, 'dist', 'src', 'mcp', 'web_search_engines'));
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'test';
  try {
    const candidates = await search.getCandidateInstances();
    assert.strictEqual(candidates[0].url, 'https://searx.local/');
    const best = await search.resolveBestInstance(candidates);
    assert.strictEqual(best, 'https://searx.local/');
    const sRes = await search.querySearxng(best, 'konoha', 2);
    const dRes = await search.queryDuckDuckGo('konoha', 2);
    const wRes = await search.queryWikipedia('konoha', 2);
    assert.strictEqual(sRes[0].source, 'SearXNG');
    assert.strictEqual(dRes[0].source, 'DuckDuckGo');
    assert.strictEqual(wRes[0].source, 'Wikipedia');
  } finally {
    if (prevEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv;
  }

  const ai = require(path.join(ROOT, 'dist', 'src', 'workflow', 'jonin-builder', 'ai_detector'));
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
  assert.ok(aiOut.score >= 30 && aiOut.findings.some((f) => f.rule === 'ICON-01'));

  const retry = require(path.join(ROOT, 'dist', 'src', 'bridge', 'request_retry'));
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
    dispatch: async (attempt) => {
      calls += 1;
      if (attempt === 1) {
        return { kind: 'response', attempt, statusCode: 503, retryAfter: '0', body: { on: (ev, fn) => { if (ev === 'end') fn(); } } };
      }
      return { kind: 'response', attempt, statusCode: 200, retryAfter: undefined, body: {} };
    }
  });
  assert.strictEqual(fwdRes.delivered, true);
  assert.strictEqual(calls, 2);
  assert.strictEqual(fwdRes.retried.length, 1);
}

async function checkLspAndCheckpointer() {
  const { LspManager, _findExecutable } = require(path.join(ROOT, 'dist', 'src', 'code_intel', 'lsp_manager'));
  assert.strictEqual(_findExecutable(''), null);
  const mgr = new LspManager({ maxClients: 2, idleTtlMs: 5000 });
  const prevEnable = process.env.KONOHA_LSP_ENABLE;
  try {
    process.env.KONOHA_LSP_ENABLE = '0';
    assert.deepStrictEqual(mgr.resolveServerSpec('typescript', 'a.ts'), { available: false, reason: 'disabled_by_env' });
    delete process.env.KONOHA_LSP_ENABLE;
    assert.deepStrictEqual(mgr.resolveServerSpec('java', 'Main.java'), { available: false, reason: 'unsupported_language' });
    const missingBin = await mgr.acquireClient(ROOT, 'typescript', 'src/guardrails.ts', { commandOverride: 'nonexistent-lsp-bin-xyz' });
    assert.strictEqual(missingBin.available, false);
    assert.deepStrictEqual(await mgr.enrichContext({ rootPath: ROOT, relPath: 'src/guardrails.ts', startLine: 0 }), {
      lsp_available: false,
      reason: 'no_context_span'
    });
    assert.strictEqual(mgr.getStatusSnapshot().active_count, 0);
  } finally {
    if (prevEnable === undefined) delete process.env.KONOHA_LSP_ENABLE;
    else process.env.KONOHA_LSP_ENABLE = prevEnable;
    await mgr.shutdownAll();
  }

  const Database = require(path.join(ROOT, 'dist', 'src', 'sqlite_driver'));
  const { KonohaCheckpointSaver } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'langgraph', 'checkpointer'));
  const db = new Database(':memory:');
  try {
    const saver = new KonohaCheckpointSaver(db);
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
    const latest = saver.getLatestCheckpointSync({ threadId: 't-b5-sync' });
    assert.strictEqual(latest.checkpoint_id, syncPut.checkpoint_id);

    await saver.deleteThread('t-b5');
    assert.strictEqual(await saver.getTuple({ configurable: { thread_id: 't-b5', checkpoint_ns: '' } }), undefined);
  } finally {
    db.close();
  }
}

async function run() {
  console.log('Running test_core_ts_batch5.js...');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-core-ts-b5-'));
  try {
    checkGuardrailsAndSalvage(tmpRoot);
    await checkDocEnginesAndCover(tmpRoot);
    await checkQaSearchAiDetectorAndRetry(tmpRoot);
    await checkLspAndCheckpointer();
    console.log('PASS test_core_ts_batch5 (all 12 modules & edge cases passed)');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
