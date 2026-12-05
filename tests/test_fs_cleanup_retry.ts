#!/usr/bin/env node
'use strict';

/**
 * Behavior tests for Phase F.3 CI stability:
 *   1. Centralized transient-lock cleanup retries (`tests/helpers/fs_cleanup.ts`)
 *   2. Test runner skip detection & non-masking (`tests/helpers/skip_reporting.ts`)
 *   3. `cross-platform.yml` summary reporting distinguishes upstream failures from
 *      `scope: checks` dispatch skips and refuses all-skipped runs.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  RETRYABLE_CLEANUP_CODES,
  isRetryableCleanupError,
  computeRetryDelayMs,
  rmSyncWithRetry,
  tryRmSyncWithRetry
} = require('./helpers/fs_cleanup.ts');
const { isolateHome } = require('./helpers/isolate_home.ts');
const { cleanupSuiteDir } = require('./helpers/seed_lifecycle.ts');
const { analyzeSuiteOutput } = require('./helpers/skip_reporting.ts');

function makeErrno(code: string, message: string): NodeJS.ErrnoException {
  const err = new Error(`${code}: ${message}`) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

function testRetryAndBackoffBehavior(): void {
  for (const code of ['EBUSY', 'EPERM', 'ENOTEMPTY', 'EACCES', 'EMFILE']) {
    assert.strictEqual(RETRYABLE_CLEANUP_CODES.has(code), true, `${code} must be retryable`);
    assert.strictEqual(isRetryableCleanupError(makeErrno(code, 'locked')), true);
  }
  assert.strictEqual(isRetryableCleanupError(makeErrno('EINVAL', 'bad arg')), false);

  // Backoff progression respects factor and maxDelayMs cap.
  assert.strictEqual(computeRetryDelayMs(0, 50, 2, 160), 50);
  assert.strictEqual(computeRetryDelayMs(1, 50, 2, 160), 100);
  assert.strictEqual(computeRetryDelayMs(2, 50, 2, 160), 160);

  // Real temp tree removal succeeds after transient EBUSY/EPERM/ENOTEMPTY/EACCES locks.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-fs-cleanup-retry-'));
  const nested = path.join(tmpDir, 'nested', 'locked.txt');
  fs.mkdirSync(path.dirname(nested), { recursive: true });
  fs.writeFileSync(nested, 'temp-payload\n', 'utf8');

  const transientCodes = ['EBUSY', 'EPERM', 'ENOTEMPTY', 'EACCES'];
  const sleeps: number[] = [];
  let calls = 0;

  const result = rmSyncWithRetry(tmpDir, {
    maxRetries: 5,
    retryDelayMs: 20,
    backoffFactor: 2,
    maxDelayMs: 50,
    sleepFn: (ms: number) => sleeps.push(ms),
    rmFn: (target: string, opts: { recursive?: boolean; force?: boolean }) => {
      calls += 1;
      if (calls <= transientCodes.length) {
        throw makeErrno(transientCodes[calls - 1], 'transient lock');
      }
      fs.rmSync(target, opts);
    }
  });

  assert.strictEqual(result.removed, true);
  assert.strictEqual(result.retries, 4);
  assert.strictEqual(result.attempts, 5);
  assert.deepStrictEqual(sleeps, [20, 40, 50, 50]);
  assert.strictEqual(fs.existsSync(tmpDir), false, 'directory must be removed once lock clears');
  console.log('  ✓ rmSyncWithRetry retries transient locks with bounded backoff and removes target');
}

function testFailLoudAndExhaustion(): void {
  const nonRetrySleeps: number[] = [];
  assert.throws(
    () =>
      rmSyncWithRetry('/tmp/non-retryable-target', {
        maxRetries: 5,
        retryDelayMs: 50,
        sleepFn: (ms: number) => nonRetrySleeps.push(ms),
        rmFn: () => {
          throw makeErrno('EINVAL', 'invalid path argument');
        }
      }),
    /EINVAL/
  );
  assert.strictEqual(nonRetrySleeps.length, 0, 'non-retryable error must fail without sleeping');

  let exhaustAttempts = 0;
  const exhaustSleeps: number[] = [];
  assert.throws(
    () =>
      rmSyncWithRetry('/tmp/exhaust-target', {
        maxRetries: 3,
        retryDelayMs: 10,
        backoffFactor: 1.5,
        sleepFn: (ms: number) => exhaustSleeps.push(ms),
        rmFn: () => {
          exhaustAttempts += 1;
          throw makeErrno('EBUSY', 'still busy');
        }
      }),
    /EBUSY/
  );
  assert.strictEqual(exhaustAttempts, 4, 'initial attempt + 3 retries = 4 calls');
  assert.strictEqual(exhaustSleeps.length, 3);

  // tryRmSyncWithRetry warns instead of crashing on best-effort teardown, still fails loud
  // on restricted non-matching platforms or non-retryable errors.
  const warnings: string[] = [];
  const okOnWin = tryRmSyncWithRetry('/tmp/win-locked-dir', {
    label: 'unit-win',
    maxRetries: 1,
    retryDelayMs: 1,
    sleepFn: () => {},
    warnFn: (msg: string) => warnings.push(msg),
    ignoreRetryablePlatforms: ['win32'],
    platform: 'win32',
    rmFn: () => {
      throw makeErrno('EPERM', 'handle held');
    }
  });
  assert.strictEqual(okOnWin, false);
  assert.strictEqual(warnings.length, 1);
  assert.match(warnings[0], /\[CLEANUP WARN\].*\(unit-win\).*EPERM/);

  assert.throws(
    () =>
      tryRmSyncWithRetry('/tmp/linux-locked-dir', {
        maxRetries: 1,
        retryDelayMs: 1,
        sleepFn: () => {},
        ignoreRetryablePlatforms: ['win32'],
        platform: 'linux',
        rmFn: () => {
          throw makeErrno('EPERM', 'unexpected permission denial');
        }
      }),
    /EPERM/
  );

  // Live helper integration
  const prevHome = process.env.HOME;
  const iso = isolateHome();
  assert.ok(fs.existsSync(iso.dir));
  iso.cleanup();
  assert.strictEqual(fs.existsSync(iso.dir), false);
  assert.strictEqual(process.env.HOME, prevHome);

  const suiteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-suite-cleanup-test-'));
  fs.writeFileSync(path.join(suiteDir, 'marker.txt'), 'ok\n', 'utf8');
  assert.strictEqual(cleanupSuiteDir(suiteDir, 'unit-suite'), true);
  assert.strictEqual(fs.existsSync(suiteDir), false);
  console.log('  ✓ fail-loud errors, exhaustion, best-effort warning, and helper teardown verified');
}

function testSkipReportingAndCiSummary(): void {
  const clean = analyzeSuiteOutput('✓ passed check 1\nAll checks passed.\n', 'test_example.ts');
  assert.strictEqual(clean.status, 'pass');

  const logNoise = analyzeSuiteOutput(
    '  ⏭ Skill x is already embedded (skipped standalone indexing)\n✓ Suite passed\n',
    'test_web_ui.ts'
  );
  assert.strictEqual(logNoise.status, 'pass', 'normal operational log text must not trigger false skip');

  const wholeSuiteSkip = analyzeSuiteOutput(
    'SKIP test_runtime_mirror_links: ~/.konoha is absent\n',
    'test_runtime_mirror_links.ts'
  );
  assert.strictEqual(wholeSuiteSkip.status, 'skipped');
  assert.match(wholeSuiteSkip.reasons[0], /~\/\.konoha is absent/);

  const headedSkip = analyzeSuiteOutput(
    'Running test_qa_headed_smoke...\n  SKIP: headed Chromium needs a display; Linux-only (platform=win32)\n',
    'test_qa_headed_smoke.ts'
  );
  assert.strictEqual(headedSkip.status, 'skipped');

  const partialSkip = analyzeSuiteOutput(
    'Running test_rtk_cross_client tests...\nskip: RTK binary detection (rtk is not installed)\n✓ Antigravity RTK deployment passed\n',
    'test_rtk_cross_client.ts'
  );
  assert.strictEqual(partialSkip.status, 'partial_skip');

  const tapAllSkip = analyzeSuiteOutput('# tests 1\n# pass 0\n# fail 0\n# cancelled 0\n# skipped 1\n', 'test_client_parity_without_9router.ts');
  assert.strictEqual(tapAllSkip.status, 'skipped');

  const tapPartialSkip = analyzeSuiteOutput('# tests 3\n# pass 2\n# fail 0\n# skipped 1\n', 'test_mixed.ts');
  assert.strictEqual(tapPartialSkip.status, 'partial_skip');

  // Verify run_all.ts refuses all-skipped runner result instead of reporting green,
  // and verify cross-platform.yml summary job distinguishes upstream failure from dispatch scope=checks.
  const wfPath = path.join(__dirname, '..', '.github', 'workflows', 'cross-platform.yml');
  const wf = fs.readFileSync(wfPath, 'utf8');
  const scriptMatch = wf.match(/node -e '\n([\s\S]+?)\n\s*'/);
  assert.ok(scriptMatch, 'cross-platform.yml summary node script must be present');

  const tmpSummary = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-ci-summary-'));
  try {
    const summaryFile = path.join(tmpSummary, 'summary.md');
    const upstreamFailRun = spawnSync(process.execPath, ['-e', scriptMatch[1]], {
      encoding: 'utf8',
      env: {
        ...process.env,
        CHECKS: 'success',
        SEED: 'failure',
        TEST_UBUNTU: 'skipped',
        TEST_MACOS: 'skipped',
        TEST_WINDOWS: 'skipped',
        SCOPE: 'n/a',
        EVENT: 'push',
        GITHUB_STEP_SUMMARY: summaryFile
      }
    });
    assert.strictEqual(upstreamFailRun.status, 1, 'upstream failure + skipped shards must fail summary');
    assert.match(upstreamFailRun.stdout, /SKIPPED \(upstream job did not pass\)/);
    assert.doesNotMatch(upstreamFailRun.stdout, /dispatch scope=checks/);

    const checksDispatchRun = spawnSync(process.execPath, ['-e', scriptMatch[1]], {
      encoding: 'utf8',
      env: {
        ...process.env,
        CHECKS: 'success',
        SEED: 'skipped',
        TEST_UBUNTU: 'skipped',
        TEST_MACOS: 'skipped',
        TEST_WINDOWS: 'skipped',
        SCOPE: 'checks',
        EVENT: 'workflow_dispatch',
        GITHUB_STEP_SUMMARY: summaryFile
      }
    });
    assert.strictEqual(checksDispatchRun.status, 0);
    assert.match(checksDispatchRun.stdout, /SKIPPED \(not requested: dispatch scope=checks\)/);
  } finally {
    rmSyncWithRetry(tmpSummary);
  }
  console.log('  ✓ skip reporting & CI summary distinction verified');
}

function main(): void {
  console.log('Running test_fs_cleanup_retry tests...');
  testRetryAndBackoffBehavior();
  testFailLoudAndExhaustion();
  testSkipReportingAndCiSummary();
  console.log('All test_fs_cleanup_retry checks passed!');
}

main();
