#!/usr/bin/env node
'use strict';

/**
 * tests/test_benchmark_sync.js
 * Regression test locking docs/BENCHMARK.md generation, structural integrity,
 * and drift detection against live telemetry.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const {
  generateBenchmarkMarkdown,
  syncBenchmark,
  mergeManagedRegion,
  validateToolCountClaims,
  validateNoTelemetry,
  validateBenchmarkJsonFiles,
  loadMigrationBenchmark,
  loadGoalsBenchmark,
  MANAGED_START,
  MANAGED_END,
  TOOL_COUNTS
} = require('../scripts/generate_benchmark.ts');
const { EXPECTED_GOAL_IDS, resolveReleaseVersion } = require('../scripts/bench_goals_ledger.ts');
const { CHUNK_MAX_CHARS } = require('../dist/src/code_intel/config');
const { listToolSchemas } = require('../dist/src/file_tools_router');

const ROOT = path.resolve(__dirname, '..');
const BENCHMARK_PATH = path.join(ROOT, 'docs', 'BENCHMARK.md');

console.log('Running test_benchmark_sync.js...');

// Ensure file exists and is populated
assert.ok(fs.existsSync(BENCHMARK_PATH), 'docs/BENCHMARK.md must exist');
const originalContent = fs.readFileSync(BENCHMARK_PATH, 'utf8');
assert.ok(originalContent.length > 500, 'docs/BENCHMARK.md must not be empty');

// Programmatic check passes
assert.doesNotThrow(() => {
  syncBenchmark(true);
}, 'docs/BENCHMARK.md must pass structural and telemetry check');
console.log('  ✓ Programmatic sync check passed.');

// CLI execution check
const cliRes = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'generate_benchmark.ts'), '--check'], {
  cwd: ROOT,
  encoding: 'utf8'
});
assert.strictEqual(cliRes.status, 0, `CLI sync check failed: ${cliRes.stderr || cliRes.stdout}`);
console.log('  ✓ scripts/generate_benchmark.ts --check exits with code 0.');

// Content assertions
assert.ok(originalContent.includes('Combined Optimization Impact'), 'Must contain Combined Optimization Impact section');
assert.ok(originalContent.includes('Wire-Level Verification & Tiktoken Tokenization Accuracy'), 'Must contain Wire-Level and Tiktoken section');
assert.ok(originalContent.includes('RTK (Rust Token Killer) Empirical Savings'), 'Must contain RTK Empirical Savings section');
assert.ok(originalContent.includes('Real CPU & Memory Usage Telemetry'), 'Must contain Real CPU & Memory Usage Telemetry section');
assert.ok(originalContent.includes('Appendix: Superseded Historical Snapshot'), 'Must contain Appendix');
assert.ok(originalContent.includes('read_file_range'), 'Must list read_file_range in call-type table');
assert.ok(originalContent.includes('find_skill'), 'Must list find_skill in call-type table');
assert.ok(originalContent.includes('list_skills'), 'Must list list_skills in call-type table');
assert.ok(originalContent.includes('get_skill'), 'Must list get_skill in call-type table');
assert.ok(originalContent.includes('cl100k_base'), 'Must mention cl100k_base');
console.log('  ✓ Core content and call-type anchors verified.');

// The generator owns the tool-count claim. A literal in the template is what let
// the number drift, and a stale literal is what a regeneration writes back.
const GENERATOR_SOURCE = fs.readFileSync(path.join(ROOT, 'scripts', 'generate_benchmark.ts'), 'utf8');
assert.strictEqual(
  TOOL_COUNTS.canonical,
  listToolSchemas().length,
  'Benchmark generator must read the canonical tool count from listToolSchemas()'
);
assert.strictEqual(
  TOOL_COUNTS.manifest,
  require('../src/mcp_tool_manifest.json').tools.length,
  'Benchmark generator must read the manifest entry count from mcp_tool_manifest.json'
);
assert.ok(
  !/\b\d+\s+canonical\s+tools?\b/i.test(GENERATOR_SOURCE),
  'Benchmark generator must not hardcode a canonical tool count; interpolate TOOL_COUNTS instead'
);
const generatedBody = generateBenchmarkMarkdown();
assert.ok(
  generatedBody.includes(`all ${TOOL_COUNTS.canonical} canonical tools in sync`),
  'Generated benchmark must state the live canonical tool count'
);
assert.doesNotThrow(
  () => validateToolCountClaims(generatedBody),
  'Generated benchmark must pass its own tool-count guard'
);
console.log(`  ✓ Tool counts derive from the live surface (${TOOL_COUNTS.canonical} canonical / ${TOOL_COUNTS.manifest} manifest).`);

// Induced drift: a document carrying the previous count must be rejected, so a
// regression cannot be silently rewritten over the approved value.
const staleCount = TOOL_COUNTS.canonical - 1;
let driftRejected = false;
try {
  validateToolCountClaims(`| Canonical API Sync | Exit 0 (all ${staleCount} canonical tools in sync) |`);
} catch (err) {
  driftRejected = true;
  assert.ok((err instanceof Error ? err.message : String(err)).includes(`${staleCount}`), 'Drift error must name the stale count');
}
assert.strictEqual(driftRejected, true, 'A stale canonical tool count must be rejected');
try {
  validateToolCountClaims(`Manifest holds ${TOOL_COUNTS.manifest + 1} tools in the manifest`);
} catch (err) {
  driftRejected = true;
}
assert.strictEqual(driftRejected, true, 'A stale manifest entry count must be rejected');
console.log('  ✓ Tool-count drift guard rejects stale counts.');

// Approved prose outside the managed region must survive a regeneration, and a
// generator run must never publish this machine's telemetry.
assert.ok(originalContent.includes(MANAGED_START), 'docs/BENCHMARK.md must declare the managed region');
assert.ok(originalContent.includes(MANAGED_END), 'docs/BENCHMARK.md must close the managed region');
const approvedProse = '\n## Approved manual note\n\nThis paragraph must survive regeneration.\n';
const merged = mergeManagedRegion(originalContent + approvedProse, generateBenchmarkMarkdown().split(MANAGED_START)[1].split(MANAGED_END)[0].trim());
assert.ok(merged.includes('This paragraph must survive regeneration.'), 'Regeneration must preserve approved prose outside the region');
assert.ok(merged.includes(`${TOOL_COUNTS.canonical} canonical tools`), 'Regeneration must still carry the live tool count');
assert.doesNotThrow(() => validateNoTelemetry(originalContent), 'Committed benchmark must not carry host telemetry');
const telemetryCases = [
  ['| **Resident Set Size (RSS)** | **99.7 MB** | local |', 'memory figure'],
  ['| SQLite FTS5 | 500 ops | **405 queries/sec** |', 'throughput figure'],
  ['Stage D | **0.91 ms p50** |', 'latency figure'],
  ['/home/alice/konoha/src/server.ts', 'home path'],
  ['/Users/alice/konoha', 'macOS home path'],
  ['C:\\Users\\alice\\konoha', 'windows path'],
  ['D:\\work\\konoha', 'windows drive path'],
  ['\\\\fileserver\\share\\konoha', 'UNC path']
];
for (const [sample, label] of telemetryCases) {
  let rejected = false;
  try {
    validateNoTelemetry(sample);
  } catch (_) {
    rejected = true;
  }
  assert.strictEqual(rejected, true, `Telemetry guard must reject the ${label}`);
}
assert.doesNotThrow(
  () => validateNoTelemetry('Run `node scripts/generate_benchmark.ts --measure` to read local figures.'),
  'Telemetry guard must not reject ordinary prose'
);
console.log('  ✓ Telemetry guard rejects memory, throughput, latency and path forms (POSIX, macOS, Windows, UNC).');
console.log('  ✓ Managed region preserves approved prose and rejects host telemetry.');

// A hand edit inside the managed region must fail --check, so prose drift in the
// generated area is detected instead of being silently overwritten later.
try {
  const marker = MANAGED_START;
  const drifted = originalContent.replace(marker, `${marker}\n\nA hand edit that the generator does not produce.`);
  fs.writeFileSync(BENCHMARK_PATH, drifted, 'utf8');
  let regionDriftRejected = false;
  try {
    syncBenchmark(true);
  } catch (err) {
    regionDriftRejected = /managed region is stale/.test(err instanceof Error ? err.message : String(err));
  }
  assert.strictEqual(regionDriftRejected, true, 'A hand edit inside the managed region must fail --check');
  console.log('  ✓ Managed-region drift is detected by --check.');
} finally {
  fs.writeFileSync(BENCHMARK_PATH, originalContent, 'utf8');
}

// Detector compliance: the committed document must clear the documentation gate.
const { detectDocsAi } = require('../dist/src/workflow/kage-reviewer/docs_ai_detector');
const detector = detectDocsAi(BENCHMARK_PATH);
assert.ok(!detector.error, `Benchmark detector failed: ${detector.error || ''}`);
assert.strictEqual(detector.watermark_detected, false, 'Benchmark must not carry a generator watermark');
assert.ok(detector.flagged_paragraph_ratio < 3, `Benchmark flagged_paragraph_ratio must be < 3, found ${detector.flagged_paragraph_ratio}`);
assert.strictEqual(detector.stats && detector.stats.flagged_paragraphs, 0, 'Benchmark must have no detector-flagged paragraphs');
assert.ok(detector.score < 3, `Benchmark heuristic score must be < 3, found ${detector.score}`);
console.log(`  ✓ Benchmark detector compliance: score ${detector.score}, flagged_ratio ${detector.flagged_paragraph_ratio}, 0 flagged paragraphs.`);

// Before/after migration benchmark: the figures must come from a committed
// measurement file, agree with what the document shows, and stay attributed to
// the right revision. A number typed straight into the document would fail here.
const migrationBench = loadMigrationBenchmark();
assert.ok(migrationBench, 'docs/benchmarks/ts-migration.json must record the migration benchmark');
for (const key of ['script', 'workload', 'environment', 'pre_migration', 'post_migration', 'shim_isolation', 'caveats']) {
  assert.ok(migrationBench[key], `Migration benchmark must record ${key}`);
}
assert.ok(Array.isArray(migrationBench.caveats) && migrationBench.caveats.length >= 2, 'Migration benchmark must carry its caveats');
assert.strictEqual(
  migrationBench.post_migration.canonical_tools,
  TOOL_COUNTS.canonical,
  'Post-migration canonical tool count must match the live surface'
);
assert.ok(
  migrationBench.pre_migration.revision && migrationBench.pre_migration.src_ts_files === 0,
  'Pre-migration baseline must name a revision that predates the TypeScript sources'
);
const shownNumbers = [
  String(migrationBench.pre_migration.cold_require_ms_median),
  String(migrationBench.post_migration.cold_require_ms_median),
  String(migrationBench.pre_migration.dispatch_per_call_ms),
  String(migrationBench.post_migration.dispatch_per_call_ms),
  String(migrationBench.shim_isolation.shim_cold_require_ms_median),
  String(migrationBench.shim_isolation.direct_cold_require_ms_median)
];
for (const value of shownNumbers) {
  assert.ok(generatedBody.includes(value), `Generated benchmark must show the measured value ${value}`);
}
assert.ok(
  generatedBody.includes(migrationBench.pre_migration.revision),
  'Generated benchmark must name the pre-migration revision it measured'
);
assert.ok(
  /cannot be attributed to the migration alone/i.test(generatedBody),
  'Generated benchmark must state that the whole-interval delta includes other commits'
);
console.log('  ✓ Migration benchmark figures come from the measurement file, with revision and caveats.');



// Induced-failure test: corrupting benchmark file must cause check to fail
try {
  const corruptedContent = originalContent.replace('## 🏆 Combined Optimization Impact', '## Corrupted Section');
  fs.writeFileSync(BENCHMARK_PATH, corruptedContent, 'utf8');

  let caughtError = false;
  try {
    syncBenchmark(true);
  } catch (err) {
    caughtError = true;
    assert.ok((err instanceof Error ? err.message : String(err)).includes('missing required structural anchor'), 'Error must specify missing anchor');
  }
  assert.strictEqual(caughtError, true, 'Corrupted benchmark must throw in programmatic check');

  const cliFailRes = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'generate_benchmark.ts'), '--check'], {
    cwd: ROOT,
    encoding: 'utf8'
  });
  assert.strictEqual(cliFailRes.status, 1, 'Corrupted benchmark must cause CLI check to exit with 1');
  console.log('  ✓ Induced failure test caught corrupted structural anchor.');
} finally {
  // Always restore original file
  fs.writeFileSync(BENCHMARK_PATH, originalContent, 'utf8');
}

// Verify restoration
assert.doesNotThrow(() => {
  syncBenchmark(true);
}, 'Restored file must pass verification');
console.log('  ✓ Restored file verified.');

// Goals benchmark CLI --check & live CHUNK_MAX_CHARS sync
const goalsRes = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'bench_goals.ts'), '--check'], {
  cwd: ROOT,
  encoding: 'utf8'
});
assert.strictEqual(goalsRes.status, 0, `bench_goals.ts --check failed: ${goalsRes.stderr || goalsRes.stdout}`);
const expectedChunkStr = `${Number(CHUNK_MAX_CHARS).toLocaleString('en-US')} chars`;
assert.ok(
  originalContent.includes(`\`code_context\` chunk | ${expectedChunkStr}`),
  `BENCHMARK.md must render live CHUNK_MAX_CHARS (${expectedChunkStr})`
);
console.log(`  ✓ bench_goals.ts --check exits 0 and CHUNK_MAX_CHARS (${expectedChunkStr}) matches live config.`);

// All 17 goals & dynamic release_version consistency (zero stale 2.2.32 inside managed region on v2.2.33+)
const goalsDoc = loadGoalsBenchmark();
assert.ok(goalsDoc && Array.isArray(goalsDoc.goals_ledger), 'konoha-goals-benchmark.json must export goals_ledger');
assert.strictEqual(goalsDoc.goals_ledger.length, 17, `Expected 17 goals in goals_ledger, found ${goalsDoc.goals_ledger.length}`);
const ledgerIds = new Set(goalsDoc.goals_ledger.map((g: { id: string }) => g.id));
for (const id of EXPECTED_GOAL_IDS) {
  assert.ok(ledgerIds.has(id), `goals_ledger missing ${id}`);
  const shortId = id.split('_')[0];
  assert.ok(generatedBody.includes(`| \`${shortId}\` |`), `BENCHMARK.md Section 6D must render ${shortId}`);
}
const releaseVersion = resolveReleaseVersion(ROOT);
assert.strictEqual(goalsDoc.release_version, releaseVersion, 'goals benchmark release_version must match resolveReleaseVersion()');
assert.ok(generatedBody.includes(`v${releaseVersion}`), `BENCHMARK.md managed region must include v${releaseVersion}`);
if (releaseVersion !== '2.2.32') {
  assert.strictEqual(generatedBody.includes('2.2.32'), false, `BENCHMARK.md managed region must not mention 2.2.32 on v${releaseVersion}`);
  assert.strictEqual(JSON.stringify(goalsDoc).includes('2.2.32'), false, `konoha-goals-benchmark.json must not mention 2.2.32 on v${releaseVersion}`);
}
console.log(`  ✓ All 17 goals (G01-G17) and release version v${releaseVersion} verified.`);

// Host-path leak guard across docs/benchmarks/*.json
assert.doesNotThrow(() => validateBenchmarkJsonFiles(), 'Committed docs/benchmarks/*.json must contain zero host paths');
const tmpJsonDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-bench-json-leak-'));
try {
  fs.writeFileSync(path.join(tmpJsonDir, 'leaked.json'), JSON.stringify({ path: '/home/alice/.konoha/secret.db' }), 'utf8');
  assert.throws(
    () => validateBenchmarkJsonFiles(tmpJsonDir),
    /leaks host telemetry/,
    'validateBenchmarkJsonFiles must reject /home/alice/... path leaks in benchmark JSON files'
  );
  console.log('  ✓ docs/benchmarks/*.json host-path leak guard verified.');
} finally {
  rmSyncWithRetry(tmpJsonDir, { recursive: true, force: true });
}

console.log('All tests in test_benchmark_sync.js passed cleanly!');
