#!/usr/bin/env node
// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');

'use strict';

/**
 * Regression suite for /code INDEX_TIMEOUT resilience:
 *  1. Already-prepared commit transactions never abort on INDEX_TIMEOUT.
 *  2. Explicit AbortSignal cancellation still aborts cleanly with accurate rollback messages.
 *  3. Timeout-bounded `code_index` calls default `embed` to `false` so 30s/60s callers
 *     commit AST/FTS5 in milliseconds instead of tripping ONNX embedding timeouts.
 *  4. `autoIndex.isUsableRoot` treats previously committed roots as usable even if a later
 *     pass failed, preventing infinite query -> fail loops.
 *  5. CodeIntel.svelte surfaces accurate rollback messaging instead of "N files affected".
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { openConnection, getRoot, markRootStatus } = require(path.join(ROOT, 'dist', 'src', 'code_intel', 'store'));
const { indexRepository, indexRepositoryAsync } = require(path.join(ROOT, 'dist', 'src', 'code_intel', 'indexer'));
const autoIndex = require(path.join(ROOT, 'dist', 'src', 'code_intel', 'auto_index'));
const tools = require(path.join(ROOT, 'dist', 'src', 'code_intel', 'tools'));

function makeSampleRepo(dir: string): void {
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'src', 'alpha.ts'),
    'export function computeAlpha(x: number): number { return x * 2; }\n'
  );
  fs.writeFileSync(
    path.join(dir, 'src', 'beta.ts'),
    'import { computeAlpha } from "./alpha";\nexport function runBeta(): number { return computeAlpha(21); }\n'
  );
}

async function main(): Promise<void> {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-code-timeout-'));
  const conn = openConnection();

  try {
    // Prepared commit transaction must NOT abort when INDEX_TIMEOUT fires during commit
    const repo1 = path.join(tmpBase, 'repo-commit-deadline');
    makeSampleRepo(repo1);
    const timeoutController = new AbortController();
    const res1 = await indexRepositoryAsync({
      rootPath: repo1,
      conn,
      embed: false,
      timeoutMs: 5000,
      signal: timeoutController.signal,
      beforeCommitFile: () => {
        // Simulate timeout firing right inside the commit phase
        if (!timeoutController.signal.aborted) {
          timeoutController.abort(new Error('INDEX_TIMEOUT: elapsed deadline reached during code indexing'));
        }
      }
    });
    assert.strictEqual(res1.status, 'fresh', 'prepared commit must succeed despite timeout abort');
    assert.strictEqual(Number(res1.files), 2, 'all 2 parsed files must be committed');
    const row1 = getRoot(conn, repo1);
    assert.strictEqual(row1?.status, 'fresh');
    assert.strictEqual(Number(row1?.file_count), 2);
    console.log('  PASS prepared commit transaction ignores INDEX_TIMEOUT and commits parsed AST/FTS5 ops');

    // Explicit non-timeout AbortSignal still aborts and records accurate rollback message
    const explicitController = new AbortController();
    let explicitErr: (Error & { code?: string }) | null = null;
    try {
      indexRepository({
        rootPath: repo1,
        conn,
        force: true,
        embed: false,
        signal: explicitController.signal,
        beforeCommitFile: () => {
          explicitController.abort(new Error('user_cancelled'));
        }
      });
    } catch (err) {
      explicitErr = err as Error & { code?: string };
    }
    assert.ok(explicitErr && explicitErr.code === 'ABORT_ERR', 'explicit cancel must throw ABORT_ERR');
    const failedRow = getRoot(conn, repo1);
    assert.strictEqual(failedRow?.status, 'failed');
    assert.ok(
      String(failedRow?.error || '').includes('0 files committed in latest pass (rolled back; 2 previously indexed files preserved)'),
      `expected accurate rollback message, got: ${String(failedRow?.error || '')}`
    );
    console.log('  PASS explicit AbortSignal rolls back cleanly with accurate preserved-files error message');

    // autoIndex falls back to preserved committed snapshot when retry fails or read-only
    process.env.KONOHA_READONLY = '1';
    try {
      const roPreserved = autoIndex.ensureRootIndexed(conn, repo1);
      assert.ok(roPreserved && Number(roPreserved.file_count) === 2, 'read-only query must use preserved committed root even when latest pass failed');
    } finally {
      delete process.env.KONOHA_READONLY;
    }
    const ensured = autoIndex.ensureRootIndexed(conn, repo1);
    assert.ok(ensured && Number(ensured.file_count) === 2, 'ensureRootIndexed must recover failed root via fast lexical retry');
    assert.strictEqual(ensured.status, 'fresh', 'successful retry must clear failed status to fresh');
    assert.strictEqual(
      autoIndex.isUsableRoot({ status: 'failed', indexed_at: null, file_count: 0 }),
      false,
      'never-committed failed root must not be usable'
    );
    console.log('  PASS autoIndex preserves previously committed roots on failure/read-only and clears failed status on retry');

    // Timeout-bounded code_index defaults embed to false
    const repo2 = path.join(tmpBase, 'repo-timeout-embed-default');
    makeSampleRepo(repo2);
    const prevAllowed = process.env.KONOHA_ALLOWED_ROOTS;
    process.env.KONOHA_ALLOWED_ROOTS = tmpBase;
    try {
      const idxRes = await tools.code_index_async({ root: repo2, timeout_ms: 30000 });
      assert.strictEqual(idxRes.status, 'fresh');
      assert.strictEqual(Number(idxRes.files), 2);
      assert.strictEqual(idxRes.semantic_skipped, 'disabled_by_option', 'timeout-bounded code_index must default embed to false');
    } finally {
      if (prevAllowed === undefined) delete process.env.KONOHA_ALLOWED_ROOTS;
      else process.env.KONOHA_ALLOWED_ROOTS = prevAllowed;
    }
    console.log('  PASS timeout-bounded code_index defaults embed=false and commits AST/FTS5 cleanly');

    // Never-committed rollback message reports 0 files committed
    const repo3 = path.join(tmpBase, 'repo-fresh-fail');
    makeSampleRepo(repo3);
    const ac3 = new AbortController();
    ac3.abort();
    assert.throws(
      () => indexRepository({ rootPath: repo3, conn, embed: false, signal: ac3.signal }),
      (e: Error & { code?: string }) => e && e.code === 'ABORT_ERR'
    );
    const row3 = getRoot(conn, repo3);
    assert.ok(String(row3?.error || '').includes('0 files committed (rolled back):'));
    markRootStatus(conn, String(row3?.root_hash || ''), 'failed', String(row3?.error || ''));
    console.log('  PASS never-committed failed root records "0 files committed (rolled back)"');

    // CodeIntel.svelte avoids misleading "N files affected" banner
    const svelteSrc = fs.readFileSync(
      path.join(ROOT, 'apps', 'web', 'src', 'lib', 'features', 'code', 'CodeIntel.svelte'),
      'utf8'
    );
    assert.ok(!svelteSrc.includes('files affected)'), 'CodeIntel.svelte must not claim "files affected" on rolled-back passes');
    assert.ok(svelteSrc.includes('previously indexed files preserved; latest pass rolled back'));
    console.log('  PASS CodeIntel.svelte displays accurate rollback/preserved-files messaging');

    console.log('\nAll test_code_intel_timeout_resilience assertions passed!');
  } finally {
    try { conn.close(); } catch { /* ignore */ }
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
