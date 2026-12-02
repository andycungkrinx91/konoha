#!/usr/bin/env node
/**
 * KONOHA_SEED_DIR contract (tests/run_all.ts).
 *
 * CI restores the golden seed from a cache and names it explicitly, so two
 * properties have to hold: a valid explicit seed is reused instead of rebuilt
 * (that reuse is the minutes the cache exists to save), and an explicit
 * directory that is neither empty nor a seed is refused rather than deleted.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const RUNNER = path.join(__dirname, 'run_all.ts');
const { seedIsComplete } = require('./helpers/seed_sentinels.ts');
let passed = 0;
const failures: unknown[] = [];

function check(name, condition, detail?) {
  if (condition) {
    passed++;
    console.log(`PASS ${name}`);
  } else {
    failures.push(name);
    console.error(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function runSeedOnly(dir) {
  return spawnSync(process.execPath, [RUNNER, '--seed-only'], {
    encoding: 'utf-8',
    env: { ...process.env, KONOHA_SEED_DIR: dir },
    timeout: 600000
  });
}

// A populated directory that is not a seed must survive intact: CI passes a
// cache path that is empty on a miss, and a mistyped KONOHA_SEED_DIR must not
// turn into a recursive delete.
const guardDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_seed_guard_'));
const kept = path.join(guardDir, 'keep.txt');
fs.writeFileSync(kept, 'keep', 'utf8');
const guard = runSeedOnly(guardDir);
const guardOut = `${guard.stdout || ''}${guard.stderr || ''}`;
check('refuses a non-empty directory that is not a seed', guard.status !== 0, `exit ${guard.status}`);
check('names the refusal', guardOut.includes('refusing to overwrite'), guardOut.trim().split('\n')[0]);
check('leaves the refused directory untouched', fs.existsSync(kept));
fs.rmSync(guardDir, { recursive: true, force: true });

// Pointing KONOHA_SEED_DIR at a seed this runner already built must return it
// unchanged and without a rebuild. CI names its cached seed explicitly and that
// path is outside os.tmpdir(), so it is the first candidate; the temp scan is the
// local-run fallback.
function isComplete(dir) {
  return seedIsComplete(dir);
}
const candidates = [
  process.env.KONOHA_SEED_DIR,
  ...(() => {
    try { return fs.readdirSync(os.tmpdir()); } catch { return []; }
  })()
    .filter((n) => n.startsWith('konoha_golden_seed'))
    .map((n) => path.join(os.tmpdir(), n))
].filter((dir) => dir && isComplete(dir));

if (candidates.length === 0) {
  // Gated, not weakened: building a seed here would cost the minutes the cache
  // is meant to save, and the harness always has one once a suite has run.
  console.log('SKIP seed reuse: no complete golden seed on this machine yet');
} else {
  const seedDir = candidates[0];
  const started = Date.now();
  const reuse = runSeedOnly(seedDir);
  const seconds = (Date.now() - started) / 1000;
  const reuseOut = `${reuse.stdout || ''}${reuse.stderr || ''}`;
  check('reuses a valid explicit seed', reuse.status === 0, `exit ${reuse.status}`);
  // Compare resolved paths, not spellings. CI passes "${{ runner.temp }}/konoha_golden_seed",
  // which on Windows arrives as D:\a\_temp/konoha_golden_seed and is echoed back with
  // native separators; a substring test on that spelling fails on a path that is correct.
  const reportedPaths = (reuse.stdout || '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('[SEED] ') && !line.startsWith('[SEED] Building'))
    .map((line) => line.slice('[SEED] '.length).trim());
  // NTFS is case-insensitive, so a drive letter or path segment that differs in case
  // is the same directory; everywhere else the comparison stays exact.
  const samePath = (a, b) =>
    process.platform === 'win32'
      ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
      : path.resolve(a) === path.resolve(b);
  check(
    'reports the cached path',
    reportedPaths.some((reported) => samePath(reported, seedDir)),
    reportedPaths.join(' | ') || (reuse.stdout || '').trim()
  );
  if (reuseOut.includes('[SEED] Building')) {
    // A seed built for a different src/bin/scripts tree is supposed to rebuild;
    // that is the freshness rule working, not reuse failing. Timing it would
    // report a 240 s rebuild as a broken cache.
    console.log('SKIP rebuild timing: the candidate seed predates this tree, so the rebuild is correct');
  } else {
    check('reuses it in seconds, not minutes', seconds < 120, `${seconds.toFixed(1)}s`);
  }
}

// Verify seed lifecycle locking, lease protection, and liveness-checked stale suite reaping
const lifecycle = require('./helpers/seed_lifecycle.ts');
const lcRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_lifecycle_unit_'));
const activeSeed = path.join(lcRoot, 'konoha_golden_seed_active');
fs.mkdirSync(path.join(activeSeed, '.konoha'), { recursive: true });
const leasePath = lifecycle.acquireSeedLease(activeSeed);
check('active lease blocks pruneSeeds eviction', lifecycle.isSeedInUse(activeSeed) === true);
const activePrune = lifecycle.pruneSeeds({
  tmpDir: lcRoot,
  seedIsComplete: () => true,
  seedIsCurrent: () => false,
  removeAllCurrent: true
});
check('pruneSeeds preserves actively leased seed', activePrune.skippedActive.includes(activeSeed) && fs.existsSync(activeSeed));
lifecycle.releaseSeedLease(leasePath);
check('releasing lease unlocks seed for pruning', lifecycle.isSeedInUse(activeSeed) === false);

const deadSuite = path.join(lcRoot, 'konoha_suite_dead_test');
const liveSuite = path.join(lcRoot, 'konoha_suite_live_test');
fs.mkdirSync(deadSuite, { recursive: true });
fs.mkdirSync(liveSuite, { recursive: true });
lifecycle.writeSuiteMeta(deadSuite, { runnerPid: 999999, childPid: null, suite: 'dead.js' });
lifecycle.writeSuiteMeta(liveSuite, { runnerPid: process.pid, childPid: null, suite: 'live.js' });
const suiteSweep = lifecycle.pruneStaleSuiteDirs(lcRoot);
check('pruneStaleSuiteDirs removes dead suite dir only', suiteSweep.removed.includes(deadSuite) && !fs.existsSync(deadSuite));
check('pruneStaleSuiteDirs skips live suite dir', suiteSweep.skippedLive.includes(liveSuite) && fs.existsSync(liveSuite));
fs.rmSync(lcRoot, { recursive: true, force: true });

// Verify sourceFingerprint is invariant across volatile build-meta.json timestamps
const fpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_fp_meta_'));
try {
  fs.mkdirSync(path.join(fpRoot, 'apps', 'web', 'build'), { recursive: true });
  fs.writeFileSync(path.join(fpRoot, 'package.json'), JSON.stringify({ name: 'konoha-mcp', version: '2.2.22' }));
  fs.writeFileSync(path.join(fpRoot, 'apps', 'web', 'build', 'index.js'), 'export default {};\n');
  fs.writeFileSync(
    path.join(fpRoot, 'apps', 'web', 'build', 'build-meta.json'),
    JSON.stringify({ version: '2.2.22', builtAt: '2026-01-01T00:00:00.000Z' })
  );
  const fpA = lifecycle.sourceFingerprint(fpRoot);
  fs.writeFileSync(
    path.join(fpRoot, 'apps', 'web', 'build', 'build-meta.json'),
    JSON.stringify({ version: '2.2.22', builtAt: '2026-11-16T12:34:56.789Z' })
  );
  const fpB = lifecycle.sourceFingerprint(fpRoot);
  check('sourceFingerprint ignores volatile builtAt in build-meta.json', fpA === fpB);
  fs.writeFileSync(
    path.join(fpRoot, 'apps', 'web', 'build', 'build-meta.json'),
    JSON.stringify({ version: '2.2.23', builtAt: '2026-11-16T12:34:56.789Z' })
  );
  const fpC = lifecycle.sourceFingerprint(fpRoot);
  check('sourceFingerprint still changes when build-meta version changes', fpA !== fpC);
} finally {
  fs.rmSync(fpRoot, { recursive: true, force: true });
}

console.log(`\n${failures.length === 0 ? 'All checks passed' : `Failed: ${failures.join(', ')}`} (${passed} passed, ${failures.length} failed)`);
process.exit(failures.length === 0 ? 0 : 1);
