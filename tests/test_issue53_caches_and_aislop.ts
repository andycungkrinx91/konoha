'use strict';

/**
 * tests/test_issue53_caches_and_aislop.ts
 *
 * Regression suite for GitHub Issue #53 optimizations O4, O7, and O8:
 * - O4: Content-hash caching in UI audit / live browser monitor (ignores mtime & dir path, invalidates on 1-byte diff)
 * - O7: Cache-first Chunin deep research loop (0 searches on fresh hit, search + refresh on miss/expiry)
 * - O8: Incremental scoped intermediate aislop vs non-bypassable full final review aislop
 */

require('./helpers/isolate_db.ts');

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { writeFakeCli } = require('./helpers/fake_cli.ts');

function normRel(p: string): string {
  return p.replace(/\\/g, '/');
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeUiFixture(dir: string, variantByte = 'A'): void {
  fs.mkdirSync(dir, { recursive: true });
  const html = [
    '<!doctype html>',
    '<html lang="en">',
    '<head><link rel="stylesheet" href="styles.css"></head>',
    '<body class="theme-shell">',
    `  <section class="hero-stage"><h1>Showcase ${variantByte}</h1><button data-theme-toggle>Theme</button></section>`,
    '  <div class="bento-grid"><article class="glass-card" style="background: rgba(255,255,255,0.08)">Tile</article></div>',
    '  <img src="https://picsum.photos/400/300" alt="placeholder" />',
    '</body>',
    '</html>'
  ].join('\n');
  const css = [
    ':root {',
    '  --grad-start: #0f172a;',
    '  --grad-mid: #1e293b;',
    '  --grad-end: #020617;',
    '  --grad-accent: #38bdf8;',
    '}',
    '.hero-stage { background: linear-gradient(135deg, var(--grad-start), var(--grad-end)); backdrop-filter: blur(12px); }'
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'index.html'), html, 'utf8');
  fs.writeFileSync(path.join(dir, 'styles.css'), css, 'utf8');
}

function createArgCaptureCommand(dir: string, outputFile: string): string {
  const nodeScript = [
    'const fs = require("fs");',
    `fs.writeFileSync(${JSON.stringify(outputFile)}, JSON.stringify({ argv: process.argv.slice(2) }), "utf8");`,
    'process.stdout.write(JSON.stringify({ ok: true, pass: true, score: 100, findings: [], errors: 0, warnings: 0 }));'
  ].join('\n');
  return writeFakeCli(dir, 'mock-aislop', { nodeScript });
}

async function runO4Checks(): Promise<void> {
  const monitor = require('../dist/src/workflow/jonin-builder/live_browser_monitor');

  const dirA = makeTempDir('konoha_o4_a_');
  const dirB = makeTempDir('konoha_o4_b_');
  try {
    const uniqueTag = `${Date.now()}_${process.pid}`;
    writeUiFixture(dirA, `A_${uniqueTag}`);
    writeUiFixture(dirB, `A_${uniqueTag}`);

    const first = monitor.auditProjectUiDirectory(dirA, ['index.html', 'styles.css'], { surface: 'marketing' });
    assert.strictEqual(first.cache_hit, false, 'O4: first UI audit must be a cache miss');
    assert.ok(typeof first.content_hash === 'string' && first.content_hash.length === 64, 'O4: content_hash must be SHA-256 hex');
    assert.strictEqual(first.passed, false, 'O4: fixture with picsum.photos must fail placeholder gate');
    assert.ok(Array.isArray(first.rejections) && first.rejections.length > 0, 'O4/O2: UI rejection details must be attached');

    // Touch mtime without changing content: cache must still hit
    const futureTime = new Date(Date.now() + 60_000);
    fs.utimesSync(path.join(dirA, 'index.html'), futureTime, futureTime);
    const second = monitor.auditProjectUiDirectory(dirA, ['index.html', 'styles.css'], { surface: 'marketing' });
    assert.strictEqual(second.cache_hit, true, 'O4: identical file content with newer mtime must still hit cache');
    assert.strictEqual(second.content_hash, first.content_hash, 'O4: cache hit must keep identical content_hash');

    // Identical content in a different directory path must share the same content-hash entry
    const crossDir = monitor.auditProjectUiDirectory(dirB, ['index.html', 'styles.css'], { surface: 'marketing' });
    assert.strictEqual(crossDir.cache_hit, true, 'O4: cache key must use file content hash, not directory path');
    assert.strictEqual(crossDir.content_hash, first.content_hash, 'O4: cross-directory content_hash must match');

    // Preserve exact byte length and restore prior mtime while altering 1 byte ('A_' -> 'B_')
    const statBefore = fs.statSync(path.join(dirA, 'index.html'));
    const mutated = fs.readFileSync(path.join(dirA, 'index.html'), 'utf8').replace(`Showcase A_${uniqueTag}`, `Showcase B_${uniqueTag}`);
    fs.writeFileSync(path.join(dirA, 'index.html'), mutated, 'utf8');
    fs.utimesSync(path.join(dirA, 'index.html'), statBefore.atime, statBefore.mtime);

    const invalidated = monitor.auditProjectUiDirectory(dirA, ['index.html', 'styles.css'], { surface: 'marketing' });
    assert.strictEqual(invalidated.cache_hit, false, 'O4: 1-byte content change must invalidate UI audit cache even with unchanged size/mtime');
    assert.notStrictEqual(invalidated.content_hash, first.content_hash, 'O4: 1-byte change must alter content_hash');

    // Inline helper (auditModernFrontendUi) must also cache by content hash and invalidate on 1-byte edit
    const inlineHtml = `<div data-run="${uniqueTag}"><button>Hi</button></div>`;
    const inline1 = monitor.auditModernFrontendUi(inlineHtml, '.card{color:red}');
    const inline2 = monitor.auditModernFrontendUi(inlineHtml, '.card{color:red}');
    const inline3 = monitor.auditModernFrontendUi(inlineHtml, '.card{color:tan}');
    assert.strictEqual(inline1.cache_hit, false, 'O4: inline audit 1st call must miss');
    assert.strictEqual(inline2.cache_hit, true, 'O4: inline audit 2nd identical call must hit');
    assert.strictEqual(inline3.cache_hit, false, 'O4: inline audit must invalidate on 1-byte edit');

    console.log('[O4 PASS] Content-hash UI audit cache verified (mtime/dir-independent, 1-byte invalidation).');
  } finally {
    tryRmSyncWithRetry(dirA, { label: 'o4-dirA' });
    tryRmSyncWithRetry(dirB, { label: 'o4-dirB' });
  }
}

async function runO7Checks(): Promise<void> {
  const dbMod = require('../dist/src/db');
  const knowledge = require('../dist/src/mcp/chunin_knowledge');
  const { runDeepResearchLoop } = require('../dist/src/mcp/chunin_research_loop');
  const { SqliteDatabase } = require('@konoha/kernel');

  const conn = new SqliteDatabase(':memory:');
  dbMod.setupSchema(conn);
  try {
    const topic = 'OAuth2 PKCE S256 verifier flow';
    await knowledge.storeLearnings({
      topic,
      conn,
      learnings: [
        {
          learning_text: 'PKCE binds authorization codes using a SHA-256 code_challenge derived from code_verifier.',
          canonical_url: 'https://example.org/rfc7636',
          source_title: 'RFC 7636 Summary',
          citation_id: 'cit_pkce_1',
          confidence_tier: 'corroborated'
        }
      ]
    });

    let searchCalls = 0;
    const mockSearch = async (query: string) => {
      searchCalls += 1;
      return [
        {
          url: `https://example.org/search?q=${encodeURIComponent(query)}`,
          title: 'Live Search Result',
          snippet: 'Freshly searched OAuth2 PKCE specification guidance for native and SPA clients.'
        }
      ];
    };

    const cachedRes = await runDeepResearchLoop({
      topic,
      conn,
      search: mockSearch,
      breadth: 2,
      depth: 2,
      cacheMaxAgeMs: 60_000,
      now: Date.now()
    });
    assert.strictEqual(searchCalls, 0, 'O7: fresh cached topic must trigger ZERO search() calls');
    assert.strictEqual(cachedRes.cache_hit, true, 'O7: fresh cached topic must set cache_hit=true');
    assert.strictEqual(cachedRes.levels, 0, 'O7: cache hit must report 0 live search levels');
    assert.deepStrictEqual(cachedRes.queries, [], 'O7: cache hit must execute 0 live queries');
    assert.ok(cachedRes.learnings.length >= 1, 'O7: cache hit must return cached learnings');

    // Miss on uncached topic performs search + writes back for next hit
    let missSearchCalls = 0;
    const missTopic = 'WebAuthn passkey resident key attestation';
    const missRes = await runDeepResearchLoop({
      topic: missTopic,
      conn,
      breadth: 1,
      depth: 1,
      search: async () => {
        missSearchCalls += 1;
        return [{ url: 'https://example.org/webauthn', title: 'WebAuthn', snippet: 'Resident keys store credential metadata on authenticator.' }];
      }
    });
    assert.strictEqual(missRes.cache_hit, false, 'O7: uncached topic must report cache_hit=false');
    assert.ok(missSearchCalls > 0, 'O7: uncached topic must invoke search()');

    let writebackCalls = 0;
    const hitAfterWriteback = await runDeepResearchLoop({
      topic: missTopic,
      conn,
      breadth: 1,
      depth: 1,
      search: async () => {
        writebackCalls += 1;
        return [];
      }
    });
    assert.strictEqual(writebackCalls, 0, 'O7: writeback after miss must make subsequent lookup hit cache with 0 search() calls');
    assert.strictEqual(hitAfterWriteback.cache_hit, true, 'O7: writeback lookup must report cache_hit=true');

    // Backdate SQLite timestamps beyond cacheMaxAgeMs to verify expiry refreshes cache
    conn.prepare('UPDATE chunin_knowledge SET last_verified_at = ?, created_at = ? WHERE LOWER(query_topic) = LOWER(?)')
      .run('2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z', topic);

    searchCalls = 0;
    const refreshedRes = await runDeepResearchLoop({
      topic,
      conn,
      search: mockSearch,
      breadth: 1,
      depth: 1,
      cacheMaxAgeMs: 60_000
    });
    assert.strictEqual(refreshedRes.cache_hit, false, 'O7: expired entry must miss cache');
    assert.ok(searchCalls > 0, 'O7: expired entry must invoke live search()');

    // Next call after expiry refresh must hit cache again
    searchCalls = 0;
    const hitAfterRefresh = await runDeepResearchLoop({
      topic,
      conn,
      search: mockSearch,
      breadth: 1,
      depth: 1,
      cacheMaxAgeMs: 60_000
    });
    assert.strictEqual(hitAfterRefresh.cache_hit, true, 'O7: refreshed entry must hit cache cleanly');
    assert.strictEqual(searchCalls, 0, 'O7: refreshed entry must use 0 search() calls');
    console.log('[O7 PASS] Cache-first Chunin deep research verified (0 searches on hit, live + refresh on miss/expiry).');
  } finally {
    try { conn.close(); } catch (_) { /* already closed */ }
  }
}

async function runO8Checks(): Promise<void> {
  const antiSlop = require('../dist/src/mcp/anti_slop');

  const projDir = makeTempDir('konoha_o8_proj_');
  const mockDir = makeTempDir('konoha_o8_cmd_');
  try {
    fs.mkdirSync(path.join(projDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(projDir, 'src', 'entry.ts'),
      "import { directDep } from './direct_dep';\nexport function run(): number { return directDep(); }\n",
      'utf8'
    );
    fs.writeFileSync(
      path.join(projDir, 'src', 'direct_dep.ts'),
      "import { twoHop } from './two_hop';\nexport function directDep(): number { return twoHop(); }\n",
      'utf8'
    );
    fs.writeFileSync(
      path.join(projDir, 'src', 'two_hop.ts'),
      'export function twoHop(): number { return 7; }\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(projDir, 'src', 'unrelated.ts'),
      `export function brokenStub(): void {\n  ${'// TO'}${'DO implement'}\n}\n`,
      'utf8'
    );

    const resolved1Hop = antiSlop.resolveChangedWithDirectImports(projDir, ['src/entry.ts']).map(normRel);
    assert.deepStrictEqual(
      resolved1Hop.sort(),
      ['src/direct_dep.ts', 'src/entry.ts'],
      `O8: 1-hop resolution expected entry + direct_dep only, got ${JSON.stringify(resolved1Hop)}`
    );

    const capturedPath = path.join(mockDir, 'captured-argv.json');
    const mockCmd = createArgCaptureCommand(mockDir, capturedPath);

    const interCliRes = antiSlop.executeAislopScan(projDir, {
      gateStage: 'intermediate',
      changedFiles: ['src/entry.ts'],
      customCmd: mockCmd
    });
    const interCapture = JSON.parse(fs.readFileSync(capturedPath, 'utf8'));
    assert.strictEqual(interCliRes.gate_stage, 'intermediate');
    assert.strictEqual(interCliRes.scan_mode, 'incremental');
    assert.deepStrictEqual(
      (interCliRes.scanned_files || []).map(normRel).sort(),
      ['src/direct_dep.ts', 'src/entry.ts']
    );
    const interIncludeIdx = interCapture.argv.indexOf('--include');
    assert.ok(interIncludeIdx >= 0, `O8: intermediate CLI scan must pass --include, got ${JSON.stringify(interCapture.argv)}`);
    assert.ok(interCapture.argv[interIncludeIdx + 1].includes('src/entry.ts'), 'O8: --include must contain changed file');
    assert.ok(interCapture.argv[interIncludeIdx + 1].includes('src/direct_dep.ts'), 'O8: --include must contain 1-hop import');
    assert.ok(!interCapture.argv[interIncludeIdx + 1].includes('unrelated.ts'), 'O8: --include must exclude unrelated file');
    assert.ok(!interCapture.argv.includes('--changes'), 'O8: explicit intermediate targets must not also pass --changes');

    const finalCliRes = await antiSlop.executeAislopScanAsync(projDir, {
      gateStage: 'final',
      changedFiles: ['src/entry.ts'],
      createdFiles: ['src/direct_dep.ts'],
      targetFiles: ['src/entry.ts'],
      changes: true,
      incremental: true,
      customCmd: mockCmd
    });
    const finalCapture = JSON.parse(fs.readFileSync(capturedPath, 'utf8'));
    assert.strictEqual(finalCliRes.gate_stage, 'final');
    assert.strictEqual(finalCliRes.scan_mode, 'full');
    assert.ok(!finalCapture.argv.includes('--include'), `O8: final scan must never narrow via --include, got ${JSON.stringify(finalCapture.argv)}`);
    assert.ok(!finalCapture.argv.includes('--changes'), `O8: final scan must never narrow via --changes, got ${JSON.stringify(finalCapture.argv)}`);

    // Semantic slop in src/unrelated.ts must be skipped in intermediate scope, but caught in final scope
    const cleanMock = { ok: true, pass: true, score: 100, findings: [], errors: 0, warnings: 0 };
    const interAudit = JSON.parse(antiSlop.runAntiSlopAudit({
      project_path: projDir,
      changed_files: ['src/entry.ts'],
      gate_stage: 'intermediate',
      mockOutput: cleanMock
    }));
    assert.strictEqual(interAudit.clean, true, 'O8: intermediate audit over clean entry+dep must pass');
    assert.strictEqual(interAudit.scan_mode, 'incremental');
    assert.strictEqual(interAudit.gate_stage, 'intermediate');

    const finalAudit = JSON.parse(await antiSlop.runAntiSlopAuditAsync({
      project_path: projDir,
      changed_files: ['src/entry.ts'],
      gate_stage: 'final',
      mockOutput: cleanMock
    }));
    assert.strictEqual(finalAudit.clean, false, 'O8: final review audit must catch slop in unrelated.ts and refuse incremental bypass');
    assert.strictEqual(finalAudit.scan_mode, 'full');
    assert.strictEqual(finalAudit.gate_stage, 'final');
    assert.ok(finalAudit.ai_slop_findings >= 1, 'O8: final audit must report unrelated.ts placeholder finding');
    console.log('[O8 PASS] Intermediate 1-hop incremental aislop vs non-bypassable full final review verified.');
  } finally {
    tryRmSyncWithRetry(projDir, { label: 'o8-proj' });
    tryRmSyncWithRetry(mockDir, { label: 'o8-cmd' });
  }
}

async function main(): Promise<void> {
  await runO4Checks();
  await runO7Checks();
  await runO8Checks();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
