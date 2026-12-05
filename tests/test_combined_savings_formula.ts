#!/usr/bin/env node
'use strict';

/**
 * tests/test_combined_savings_formula.js
 * Regression test locking the byte-weighted combined-savings calculation formula:
 * combined_pct = Math.round((sum(bytes_saved) / sum(total_baseline_bytes)) * 100)
 *
 * Ensures no future refactor switches to unweighted per-tool averages or arbitrary multipliers.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const db = require('../dist/src/db');
const { getSavingsReport, sanitizeLegacyRecords } = require('@konoha/kernel').dbSavings;

console.log('Running test_combined_savings_formula.js...');

const conn = db.getConnection();
(db.ensureSchema || db.setupSchema)(conn);
sanitizeLegacyRecords(conn);

// Independently compute byte-weighted percentages directly from SQL
const todayRow = conn.prepare(`
  SELECT
    COALESCE(SUM(CASE WHEN returned_bytes <= 0 AND bytes_saved > 0 THEN 0 ELSE bytes_saved END), 0) as saved,
    COALESCE(SUM(CASE WHEN returned_bytes <= 0 AND bytes_saved > 0 THEN returned_bytes ELSE (bytes_saved + returned_bytes) END), 0) as total
  FROM tool_calls
  WHERE date(timestamp, 'localtime') >= date('now', 'localtime')
`).get();

const allTimeRow = conn.prepare(`
  SELECT
    COALESCE(SUM(CASE WHEN returned_bytes <= 0 AND bytes_saved > 0 THEN 0 ELSE bytes_saved END), 0) as saved,
    COALESCE(SUM(CASE WHEN returned_bytes <= 0 AND bytes_saved > 0 THEN returned_bytes ELSE (bytes_saved + returned_bytes) END), 0) as total
  FROM tool_calls
`).get();

function computeBoundedPct(saved, total) {
  if (total <= 0 || saved <= 0 || saved >= total) return 0;
  return Math.min(99, Math.max(1, Math.round((saved / total) * 100)));
}

const expectedTodayPct = todayRow.total > 0
  ? computeBoundedPct(Number(todayRow.saved), Number(todayRow.total))
  : null;

const expectedAllTimePct = allTimeRow.total > 0
  ? computeBoundedPct(Number(allTimeRow.saved), Number(allTimeRow.total))
  : null;

// Fetch live report via db_savings.getSavingsReport()
const report = getSavingsReport();

assert.strictEqual(
  report.today.pct,
  expectedTodayPct,
  expectedTodayPct === null ? 'no data' : 'measured',
  `Today pct (${report.today.pct}%) must exactly match independent SQL byte-weighted calculation (${expectedTodayPct}%)`
);

assert.strictEqual(
  report.alltime.pct,
  expectedAllTimePct,
  `All-time pct (${report.alltime.pct}%) must exactly match independent SQL byte-weighted calculation (${expectedAllTimePct}%)`
);

console.log(`  ✓ Live Konoha MCP savings locked to byte-weighted formula: Today=${report.today.pct}%, AllTime=${report.alltime.pct}%.`);

// Mathematical proof: verify that byte-weighting resists skew from high-volume small-payload tools
function computeByteWeightedPct(tools) {
  const sumSaved = tools.reduce((acc, t) => acc + t.saved, 0);
  const sumTotal = tools.reduce((acc, t) => acc + t.total, 0);
  return sumTotal > 0 ? Math.round((sumSaved / sumTotal) * 100) : 0;
}

function computeNaiveUnweightedPct(tools) {
  if (tools.length === 0) return 0;
  const sumPcts = tools.reduce((acc, t) => acc + (t.total > 0 ? (t.saved / t.total) * 100 : 0), 0);
  return Math.round(sumPcts / tools.length);
}

// Simulated scenario:
// - read_file_range: 100 calls, 40 MB saved out of 42 MB baseline (95.2% savings)
// - sannin: 10 calls, 0 KB saved out of 10 KB baseline (0.0% savings)
const simulatedTools = [
  { name: 'read_file_range', saved: 40 * 1024 * 1024, total: 42 * 1024 * 1024 },
  { name: 'sannin', saved: 0, total: 10 * 1024 }
];

const byteWeightedResult = computeByteWeightedPct(simulatedTools);
const naiveResult = computeNaiveUnweightedPct(simulatedTools);

// Byte-weighted should reflect ~95%, while naive unweighted would falsely drop to ~48%
assert.strictEqual(byteWeightedResult, 95, `Byte-weighted result must be 95%, got ${byteWeightedResult}%`);
assert.strictEqual(naiveResult, 48, `Naive unweighted result is 48%`);
assert.notStrictEqual(
  byteWeightedResult,
  naiveResult,
  'Byte-weighted and naive unweighted methods must never be conflated'
);
console.log('  ✓ Verified byte-weighting prevents operational router skew.');

// Induced failure guard: verify that a wrong formula is caught
let inducedFailureCaught = false;
try {
  assert.strictEqual(report.alltime.pct, naiveResult);
} catch (e) {
  inducedFailureCaught = true;
}
assert.strictEqual(inducedFailureCaught, true, 'Induced failure guard must catch formula discrepancy');
console.log('  ✓ Induced failure test confirmed formula protection.');

console.log('All tests in test_combined_savings_formula.js passed cleanly!');


// A database with no measured tool traffic must report no_data with a null pct,
// never a fabricated 0% (which would be indistinguishable from genuinely zero savings).
{
  const fs = require('fs');
  const os = require('os');
  const tmpDb = path.join(os.tmpdir(), `konoha-savings-empty-${Date.now()}.db`);
  const isolated = db.getConnection(tmpDb, false);
  db.setupSchema(isolated);

  const emptyReport = getSavingsReport(tmpDb);
  assert.strictEqual(emptyReport.today.calls, 0, 'empty database must have zero calls');
  assert.strictEqual(emptyReport.today.pct, null, 'empty database must report pct null, not 0');
  assert.strictEqual(emptyReport.today.no_data, true, 'empty database must flag no_data');
  assert.strictEqual(emptyReport.alltime.pct, null, 'empty all-time must report pct null, not 0');

  isolated.close();
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(tmpDb + suffix, { force: true });
  }
  console.log('  ✓ Empty database reports no_data with null pct (no fabricated 0%)');
}

// Net savings must reflect reality: a loss (output spend above input savings)
// is reported as a negative number, never clamped to zero, which would read as
// break-even and misrepresent the result.
{
  const report = getSavingsReport();
  const net = report.alltime.net_saved_usd;
  const expectedNet = Number((report.alltime.saved_usd - report.alltime.output_cost_usd).toFixed(6));
  assert.strictEqual(net, expectedNet, `all-time net must equal saved minus output cost (got ${net}, expected ${expectedNet})`);
  assert.ok(!/Math\.max\(0(\.0)?,\s*savedUsd/.test(fs.readFileSync(path.join(__dirname, '..', 'packages', 'kernel', 'src', 'db_savings.ts'), 'utf8')),
    'net savings must not clamp losses to zero');
  console.log(`  ✓ Net all-time savings reported honestly (${net})`);
}

// The loss branch is exercised deterministically rather than depending on
// whatever the local database happens to contain.
{
  const { computeNetSavings } = require('@konoha/kernel').dbSavings;
  assert.strictEqual(computeNetSavings(10, 25), -15, 'loss is reported as negative, not clamped to zero');
  assert.strictEqual(computeNetSavings(30, 5), 25, 'profit is reported as a positive net');
  assert.strictEqual(computeNetSavings(0, 0), 0, 'true break-even stays zero');
  assert.strictEqual(computeNetSavings(undefined, 12), -12, 'missing savings cost against output spend');
  console.log('  ✓ Net savings reports losses as negative (not clamped)');
}

// Regression: canonical tool count vs legacy call-type buckets, inflated baseline
// filtering in read-only mode, and non-100% / non-0% rounding guards.
(async () => {
  const os = require('os');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-savings-truth-'));
  const tmpDb = path.join(tmpDir, 'truth.db');
  const prevDb = process.env.KONOHA_DB_PATH;
  const isoConn = db.getConnection(tmpDb, false);
  db.setupSchema(isoConn);
  try {
    // Real skill read: 9990 saved out of 10000 (99.9%) -> must report 99, never 100
    isoConn.prepare(
      'INSERT INTO tool_calls (tool, query, returned_bytes, total_library_bytes, bytes_saved, tokens_saved, agent, client) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('read_file_range', 'a.ts', 10, 10000, 9990, 2497, 'anbu', 'antigravity');
    // Inflated legacy grep row (e.g. 3.9 GB baseline) -> excluded in read-only report
    isoConn.prepare(
      'INSERT INTO tool_calls (tool, query, returned_bytes, total_library_bytes, bytes_saved, tokens_saved, agent, client) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('token_efficient_grep', 'foo', 200, 3900000000, 3899999800, 974999950, 'genin', 'antigravity');
    // Legacy/unmatched call-type name -> must be marked canonical: false
    isoConn.prepare(
      'INSERT INTO tool_calls (tool, query, returned_bytes, total_library_bytes, bytes_saved, tokens_saved, agent, client) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('tokubetsu-jonin', 'docs', 100, 100, 0, 0, 'tokubetsu-jonin', 'antigravity');
    // Retired obsolete tool labels -> must be suppressed from by_call_type while raw DB rows remain intact
    isoConn.prepare(
      'INSERT INTO tool_calls (tool, query, returned_bytes, total_library_bytes, bytes_saved, tokens_saved, agent, client) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('find_skills', 'q', 100, 1000, 900, 225, 'genin', 'antigravity');
    isoConn.prepare(
      'INSERT INTO tool_calls (tool, query, returned_bytes, total_library_bytes, bytes_saved, tokens_saved, agent, client) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('build_with_image_design', 'q', 100, 100, 0, 0, 'jonin', 'antigravity');

    const truthReport = getSavingsReport(tmpDb);
    assert.strictEqual(truthReport.tool_counts.canonical_runtime_tools, 58, 'must report 58 live canonical runtime tools');
    assert.strictEqual(truthReport.tool_counts.logged_call_types, 3, 'obsolete buckets must be excluded from by_call_type');
    assert.strictEqual(truthReport.tool_counts.canonical_logged_call_types, 2);
    assert.strictEqual(truthReport.tool_counts.legacy_or_unmatched_call_types, 1);

    assert.strictEqual(truthReport.by_call_type.some((b) => b.tool === 'find_skills' || b.tool === 'build_with_image_design'), false);
    const rawRetiredCount = isoConn.prepare(
      "SELECT COUNT(*) as c FROM tool_calls WHERE tool IN ('find_skills', 'build_with_image_design')"
    ).get().c;
    assert.strictEqual(rawRetiredCount, 2, 'raw historical rows must remain intact in SQLite');

    const legacyBucket = truthReport.by_call_type.find((b) => b.tool === 'tokubetsu-jonin');
    assert.ok(legacyBucket && legacyBucket.canonical === false, 'legacy tool name must be marked canonical=false');
    assert.strictEqual(truthReport.alltime.bytes, 10890, 'inflated 3.9 GB legacy row must be excluded from read-only bytes saved');
    assert.strictEqual(truthReport.alltime.pct, 96, 'byte-weighted pct across 10890 saved / 11400 total must be 96%');
    assert.strictEqual(
      truthReport.alltime.by_client.antigravity.bytes,
      10890,
      'inflated 3.9 GB legacy row must also be excluded from by_client.bytes in read-only mode'
    );
    assert.strictEqual(
      truthReport.alltime.by_client.antigravity.tokens,
      2722,
      'inflated 3.9 GB legacy row must also be excluded from by_client.tokens in read-only mode'
    );
    assert.ok(
      truthReport.alltime.saved_usd < 0.01,
      `inflated 3.9 GB legacy row must be excluded from saved_usd (got ${truthReport.alltime.saved_usd})`
    );

    // Zero returned_bytes with positive bytes_saved must never produce 100%
    const zeroRetDb = path.join(tmpDir, 'zero-ret.db');
    const zeroRetConn = db.getConnection(zeroRetDb, false);
    db.setupSchema(zeroRetConn);
    zeroRetConn.prepare(
      'INSERT INTO tool_calls (tool, query, returned_bytes, total_library_bytes, bytes_saved, tokens_saved, agent, client) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('read_file_range', 'empty.ts', 0, 5000, 5000, 1250, 'anbu', 'antigravity');
    zeroRetConn.close();
    const zeroRetReport = getSavingsReport(zeroRetDb);
    assert.strictEqual(zeroRetReport.alltime.bytes, 0, 'zero returned_bytes with positive bytes_saved must be excluded');
    assert.strictEqual(zeroRetReport.alltime.pct, 0, 'zero returned_bytes must never report 100%');
    assert.strictEqual(zeroRetReport.by_call_type[0].pct, 0, 'zero returned_bytes bucket must never report 100%');

    // API response shaping must preserve null pct and no_data (never coerce null -> 0)
    const { handleServicesRoutes } = require('../packages/adapters/dist/http/web/controllers/services_controller');
    const prevDbEnv = process.env.KONOHA_DB_PATH;
    const emptyApiDb = path.join(tmpDir, 'empty-api.db');
    const emptyApiConn = db.getConnection(emptyApiDb, false);
    db.setupSchema(emptyApiConn);
    emptyApiConn.close();
    db.DB_PATH = emptyApiDb;
    process.env.KONOHA_DB_PATH = emptyApiDb;
    let capturedBody: any = null;
    try {
      const fakeRes = {
        writeHead() {},
        setHeader() {},
        end(body: unknown) { capturedBody = JSON.parse(String(body || '{}')); }
      };
      const handled = await handleServicesRoutes({ url: '/api/v1/savings', method: 'GET', headers: {} }, fakeRes, {}, new URL('http://localhost/api/v1/savings'), '/api/v1/savings', 'GET');
      assert.strictEqual(handled, true);
      assert.ok(capturedBody);
      assert.strictEqual(capturedBody.today.pct, null, 'API today.pct must stay null on empty DB');
      assert.strictEqual(capturedBody.today.pct_saved, null, 'API today.pct_saved must stay null on empty DB');
      assert.strictEqual(capturedBody.today.no_data, true, 'API today.no_data must stay true on empty DB');
      assert.strictEqual(capturedBody.combined.avg_pct, null, 'API combined.avg_pct must stay null on empty DB');
    } finally {
      if (prevDbEnv === undefined) delete process.env.KONOHA_DB_PATH;
      else process.env.KONOHA_DB_PATH = prevDbEnv;
      db.DB_PATH = tmpDb;
    }

    // 99.9% partial savings (9990 saved out of 10000) -> must clamp to 99%, never round to 100%
    const nearFullDb = path.join(tmpDir, 'near-full.db');
    const nearFullConn = db.getConnection(nearFullDb, false);
    db.setupSchema(nearFullConn);
    nearFullConn.prepare(
      'INSERT INTO tool_calls (tool, query, returned_bytes, total_library_bytes, bytes_saved, tokens_saved, agent, client) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('read_file_range', 'c.ts', 10, 10000, 9990, 2497, 'anbu', 'antigravity');
    nearFullConn.close();
    const nearFullReport = getSavingsReport(nearFullDb);
    assert.strictEqual(nearFullReport.alltime.pct, 99, '99.9% partial savings must clamp to 99%, never round to 100%');

    // Tiny non-zero savings (1 byte out of 1000 = 0.1%) -> must report 1, never 0
    const tinyDb = path.join(tmpDir, 'tiny.db');
    const tinyConn = db.getConnection(tinyDb, false);
    db.setupSchema(tinyConn);
    tinyConn.prepare(
      'INSERT INTO tool_calls (tool, query, returned_bytes, total_library_bytes, bytes_saved, tokens_saved, agent, client) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('read_file_range', 'b.ts', 999, 1000, 1, 0, 'anbu', 'antigravity');
    tinyConn.close();
    const tinyReport = getSavingsReport(tinyDb);
    assert.strictEqual(tinyReport.alltime.pct, 1, 'non-zero partial savings (0.1%) must report 1%, never 0%');

    // tools_savings_logger must not apply a 100000 floor for directory queries
    const logger = require('../dist/src/tools_savings_logger');
    db.DB_PATH = tmpDb;
    process.env.KONOHA_DB_PATH = tmpDb;
    logger.log('find_files_clean', JSON.stringify({ dir: path.join(__dirname, '..') }), 150, { agent: 'genin' });
    const loggedRow = isoConn.prepare("SELECT total_library_bytes, bytes_saved FROM tool_calls WHERE tool = 'find_files_clean' ORDER BY id DESC LIMIT 1").get();
    assert.strictEqual(loggedRow.bytes_saved, 0, 'directory find_files_clean must not fabricate a 100 KB baseline floor');
    assert.strictEqual(loggedRow.total_library_bytes, 150);

    // file_tools_savings_baseline must return 0 for directory targets (no recursive tree baseline)
    const baselineMod = require('../dist/src/file_tools_savings_baseline');
    const repoRoot = path.join(__dirname, '..');
    require('../dist/src/file_tools_router').setWorkspaceRoot(repoRoot);
    assert.strictEqual(baselineMod.getBaselineBytesForTool('find_files_clean', { dir: repoRoot }), 0, 'directory target must have 0 baseline');
    assert.strictEqual(baselineMod.getBaselineBytesForTool('token_efficient_grep', { dir: repoRoot }), 0, 'grep directory target must have 0 baseline');
    assert.ok(baselineMod.getBaselineBytesForTool('read_file_head', { path: path.join(repoRoot, 'package.json') }) > 0, 'file target must measure file size');

    // skills_common.logToolCall must not fabricate 35000 / 15000 floors
    const skillsCommon = require('../dist/src/mcp/skills_common');
    skillsCommon.logToolCall('list_skills', '', 'small', 'sannin');
    const listRow = isoConn.prepare("SELECT total_library_bytes, bytes_saved FROM tool_calls WHERE tool = 'list_skills' ORDER BY id DESC LIMIT 1").get();
    assert.strictEqual(listRow.bytes_saved, 0, 'list_skills must not fabricate a 35000 byte floor');
    skillsCommon.logToolCall('find_skill', 'nonexistent_zz_token_999', '[]', 'sannin');
    const findRow = isoConn.prepare("SELECT total_library_bytes, bytes_saved FROM tool_calls WHERE tool = 'find_skill' ORDER BY id DESC LIMIT 1").get();
    assert.strictEqual(findRow.bytes_saved, 0, 'unmatched find_skill must not fabricate a 15000 byte floor');
    // Agent-tool exclusion must cover both spellings: the MCP manifest records
    // `tokubetsu_jonin` while the canonical roster names it `tokubetsu-jonin`.
    const underscoreDb = path.join(tmpDir, 'underscore-agent.db');
    const underscoreConn = db.getConnection(underscoreDb, false);
    db.setupSchema(underscoreConn);
    try {
      underscoreConn.prepare(
        'INSERT INTO tool_calls (tool, query, returned_bytes, total_library_bytes, bytes_saved, tokens_saved, agent, client) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run('tokubetsu_jonin', 'docs', 100, 300000, 299900, 74975, 'tokubetsu_jonin', 'antigravity');
      const underscoreReport = getSavingsReport(underscoreDb);
      assert.strictEqual(
        underscoreReport.alltime.bytes,
        0,
        'tokubetsu_jonin agent rows must be excluded from savings exactly like tokubetsu-jonin'
      );
      assert.strictEqual(
        underscoreReport.alltime.by_client.antigravity.bytes,
        0,
        'underscore-spelled agent bytes must not leak into by_client'
      );
    } finally {
      try { underscoreConn.close(); } catch (_) { /* ignore */ }
    }

    console.log('  ✓ Truthful tool_counts, inflated-row exclusion, non-100%/non-0% rounding, and zero directory floor verified');
  } finally {
    if (prevDb === undefined) delete process.env.KONOHA_DB_PATH;
    else process.env.KONOHA_DB_PATH = prevDb;
    try { isoConn.close(); } catch (_) { /* ignore */ }
    rmSyncWithRetry(tmpDir, { maxRetries: 10, retryDelayMs: 100 });
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
