#!/usr/bin/env node
'use strict';

/**
 * Behavioral tests for upgrade step failure reporting, recovery marker
 * retention/cleanup, and forced runtime sync failure propagation.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const REPO_ROOT = path.resolve(__dirname, '..');

// Isolate HOME before loading CLI modules so UPGRADE_PENDING_MARKER lives in a
// dedicated temp directory and never touches the host ~/.konoha/.
const TEMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-upgrade-step-test-'));
fs.mkdirSync(path.join(TEMP_HOME, '.konoha'), { recursive: true });
const ORIG_HOME = process.env.HOME;
const ORIG_USERPROFILE = process.env.USERPROFILE;
process.env.HOME = TEMP_HOME;
process.env.USERPROFILE = TEMP_HOME;

const {
  withUpgradeStep,
  runPostUpgradeInit,
  writeUpgradePendingMarker,
  readUpgradePendingMarker
} = require(path.join(REPO_ROOT, 'dist', 'bin', 'commands', 'upgrade.js'));
const { UPGRADE_PENDING_MARKER } = require(path.join(REPO_ROOT, 'dist', 'bin', 'commands', 'upgrade_marker.js'));
const {
  runForcedRuntimeSync,
  assertForcedRuntimeSync
} = require(path.join(REPO_ROOT, 'dist', 'bin', 'lib', 'upgrade_verify.js'));

class ExitSignal extends Error {
  code: number;
  constructor(code: number) {
    super(`process.exit(${code})`);
    this.code = code;
  }
}

function makeFakeBar() {
  const finished: string[] = [];
  const steps: string[] = [];
  return {
    finished,
    steps,
    update: () => {},
    stopPulse: () => {},
    logStep: (msg: string) => { steps.push(msg); },
    startPulse: () => {},
    finish: (msg?: string) => { if (msg) finished.push(msg); },
    fail: () => {}
  };
}

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

async function captureRun(fn: () => Promise<void>): Promise<{ exitCode: number | null; logs: string[]; errors: string[] }> {
  const logs: string[] = [];
  const errors: string[] = [];
  const origExit = process.exit;
  const origStdoutWrite = process.stdout.write.bind(process.stdout);
  const origStderrWrite = process.stderr.write.bind(process.stderr);
  let exitCode: number | null = null;

  (process as { exit: (code?: number) => never }).exit = ((code = 0) => {
    throw new ExitSignal(code);
  }) as (code?: number) => never;
  (process.stdout as { write: typeof process.stdout.write }).write = ((chunk: unknown) => {
    logs.push(stripAnsi(String(chunk)));
    return true;
  }) as typeof process.stdout.write;
  (process.stderr as { write: typeof process.stderr.write }).write = ((chunk: unknown) => {
    errors.push(stripAnsi(String(chunk)));
    return true;
  }) as typeof process.stderr.write;

  try {
    await fn();
  } catch (err) {
    if (err instanceof ExitSignal) {
      exitCode = err.code;
    } else {
      throw err;
    }
  } finally {
    process.exit = origExit;
    process.stdout.write = origStdoutWrite;
    process.stderr.write = origStderrWrite;
  }
  return { exitCode, logs, errors };
}

function baseSuccessDeps() {
  return {
    locateGlobalPackageRoot: () => '/fake/global/konoha-mcp',
    prepareUpgradeSourceRoot: () => {},
    runForcedRuntimeSync: async () => ({ ok: true }),
    cmdInit: async () => {},
    syncMigratedClientPaths: () => ({ migrated: [], skipped: [], errors: [] }),
    deployOptionalRtkAndRepairShims: () => {},
    readInstalledVersion: () => ({ version: '2.2.26', source: 'installed' }),
    assertPathVersionMatches: () => ({ path: '/usr/local/bin/konoha', version: '2.2.26' })
  };
}

function baseForcedSyncDeps() {
  return {
    cleanKonohaRuntimeDir: () => ({ purgedFiles: 0, reclaimedBytes: 0, errors: [], details: [] }),
    installFileTools: () => true,
    installCliRuntime: () => {},
    runMigration: async () => ({ ok: true, missingRequired: [] }),
    syncTemplateSkillsOrThrow: () => {},
    deployKonohaCommands: () => ({ deployed: [], skipped: [] }),
    syncMigratedClientPaths: () => ({ migrated: [], skipped: [], errors: [] }),
    probeRuntimeMcpBoot: () => ({ ok: true, toolCount: require('../src/mcp_tool_manifest.json').tools.length })
  };
}

async function testWithUpgradeStepHelper(): Promise<void> {
  const ok = await withUpgradeStep('runtime install', () => 'done');
  assert.equal(ok, 'done', 'a successful step must return its value unchanged');

  let caught: (Error & { cause?: unknown }) | undefined;
  try {
    await withUpgradeStep('client-path migration', () => { throw new Error('EPERM: cannot write config'); });
  } catch (err) {
    caught = err as Error & { cause?: unknown };
  }
  if (!(caught instanceof Error)) {
    throw new Error('a failing step must rethrow');
  }
  assert.match(caught.message, /^Upgrade step failed: client-path migration: EPERM/);
  assert.ok(caught.cause instanceof Error, 'the original error must be preserved as cause');
}

async function testStepFailureInjection(): Promise<void> {
  const cases: Array<{
    name: string;
    stepPattern: RegExp;
    choices: { injectConfigs?: boolean; migrateClientPaths?: boolean; rtk?: boolean; aislop?: boolean };
    overrides: Record<string, unknown>;
  }> = [
    {
      name: 'runtime install',
      stepPattern: /Upgrade step failed: runtime install: disk full/,
      choices: { injectConfigs: false, migrateClientPaths: true },
      overrides: {
        runForcedRuntimeSync: async () => { throw new Error('disk full'); }
      }
    },
    {
      name: 'runtime install verification',
      stepPattern: /Upgrade step failed: runtime install verification:.*SQLite migration failed: database locked/,
      choices: { injectConfigs: false, migrateClientPaths: true },
      overrides: {
        runForcedRuntimeSync: async () => ({ ok: false, reason: 'SQLite migration failed: database locked' })
      }
    },
    {
      name: 'client configuration (skill sync, command deploy)',
      stepPattern: /Upgrade step failed: client configuration \(skill sync, command deploy\): skill sync EACCES/,
      choices: { injectConfigs: true, migrateClientPaths: true },
      overrides: {
        cmdInit: async () => { throw new Error('skill sync EACCES'); }
      }
    },
    {
      name: 'client-path migration',
      stepPattern: /Upgrade step failed: client-path migration:.*cursor\.json: EPERM/,
      choices: { injectConfigs: true, migrateClientPaths: true },
      overrides: {
        syncMigratedClientPaths: () => ({ migrated: [], skipped: [], errors: ['cursor.json: EPERM'] })
      }
    },
    {
      name: 'rtk and aislop deploy',
      stepPattern: /Upgrade step failed: rtk and aislop deploy: shim repair EPERM/,
      choices: { injectConfigs: false, migrateClientPaths: true },
      overrides: {
        deployOptionalRtkAndRepairShims: () => { throw new Error('shim repair EPERM'); }
      }
    }
  ];

  for (const tc of cases) {
    writeUpgradePendingMarker('2.2.26');
    assert.equal(fs.existsSync(UPGRADE_PENDING_MARKER), true, `marker must exist before "${tc.name}"`);

    const pbar = makeFakeBar();
    const deps = { ...baseSuccessDeps(), ...tc.overrides };
    const result = await captureRun(() => runPostUpgradeInit(pbar, 'v2.2.26', tc.choices, false, deps));

    assert.equal(result.exitCode, 1, `"${tc.name}" failure must exit non-zero (1)`);
    const errText = [...result.errors, ...result.logs].join('');
    assert.match(errText, tc.stepPattern, `"${tc.name}" error must name the failed step`);
    assert.match(errText, /Recovery marker retained/, `"${tc.name}" error must report marker retention`);
    assert.equal(fs.existsSync(UPGRADE_PENDING_MARKER), true, `"${tc.name}" failure must keep recovery marker on disk`);
    assert.equal(readUpgradePendingMarker()?.target, '2.2.26', 'recovery marker contents must remain intact');
  }
}

async function testSuccessPathClearsMarker(): Promise<void> {
  writeUpgradePendingMarker('2.2.26');
  assert.equal(fs.existsSync(UPGRADE_PENDING_MARKER), true, 'marker must exist before success run');

  const pbar = makeFakeBar();
  const result = await captureRun(() =>
    runPostUpgradeInit(pbar, 'v2.2.26', { injectConfigs: false, migrateClientPaths: true }, false, baseSuccessDeps())
  );

  assert.equal(result.exitCode, null, 'success path must not call process.exit');
  assert.equal(result.errors.length, 0, `success path must print no errors, got: ${result.errors.join('\n')}`);
  assert.ok(
    pbar.finished.some((msg) => /successfully upgraded to v2\.2\.26/i.test(msg)),
    'success path must finish progress bar with upgraded version'
  );
  const logText = result.logs.join('\n');
  assert.match(logText, /Installed Version:.*v2\.2\.26/);
  assert.match(logText, /Verified Version:.*v2\.2\.26/);
  assert.equal(fs.existsSync(UPGRADE_PENDING_MARKER), false, 'success path must remove recovery marker from disk');
}

async function testForcedRuntimeSyncFailurePropagation(): Promise<void> {
  // Happy path returns ok: true.
  const healthy = await runForcedRuntimeSync('/fake/root', undefined, { deps: baseForcedSyncDeps() });
  assert.equal(healthy.ok, true, 'healthy forced runtime sync must return ok: true');

  // Cleanup errors must not return ok: true.
  const cleanupFail = await runForcedRuntimeSync('/fake/root', undefined, {
    deps: {
      ...baseForcedSyncDeps(),
      cleanKonohaRuntimeDir: () => ({ errors: ['Failed to unlink stale.js: EACCES'] })
    }
  });
  assert.equal(cleanupFail.ok, false, 'cleanup errors must fail runForcedRuntimeSync');
  assert.match(String(cleanupFail.reason), /Runtime cleanup failed:.*stale\.js: EACCES/);
  assert.throws(() => assertForcedRuntimeSync(cleanupFail), /Runtime cleanup failed/);

  // installFileTools returning false must not return ok: true.
  const fileToolsFail = await runForcedRuntimeSync('/fake/root', undefined, {
    deps: {
      ...baseForcedSyncDeps(),
      installFileTools: () => false
    }
  });
  assert.equal(fileToolsFail.ok, false, 'installFileTools returning false must fail runForcedRuntimeSync');
  assert.match(String(fileToolsFail.reason), /File-tools installation failed/);
  assert.throws(() => assertForcedRuntimeSync(fileToolsFail), /File-tools installation failed/);

  // Missing deployKonohaCommands export must not return ok: true.
  const missingCmdExport = await runForcedRuntimeSync('/fake/root', undefined, {
    deps: {
      ...baseForcedSyncDeps(),
      deployKonohaCommands: null
    }
  });
  assert.equal(missingCmdExport.ok, false, 'missing deployKonohaCommands export must fail runForcedRuntimeSync');
  assert.match(String(missingCmdExport.reason), /deployKonohaCommands export missing/);
  assert.throws(() => assertForcedRuntimeSync(missingCmdExport), /deployKonohaCommands export missing/);

  // A runtime whose MCP server cannot boot (missing workspace package) must fail.
  const bootFail = await runForcedRuntimeSync('/fake/root', undefined, {
    deps: {
      ...baseForcedSyncDeps(),
      probeRuntimeMcpBoot: () => ({ ok: false, error: "Cannot find module '@konoha/motion'" })
    }
  });
  assert.equal(bootFail.ok, false, 'an unbootable runtime MCP server must fail runForcedRuntimeSync');
  assert.match(String(bootFail.reason), /Runtime MCP server failed to boot: Cannot find module '@konoha\/motion'/);
  assert.throws(() => assertForcedRuntimeSync(bootFail), /Runtime MCP server failed to boot/);

  // A server that answers with a truncated tool table must fail too.
  const expectedMinTools = require('../src/mcp_tool_manifest.json').tools.length;
  const thinTools = await runForcedRuntimeSync('/fake/root', undefined, {
    deps: { ...baseForcedSyncDeps(), probeRuntimeMcpBoot: () => ({ ok: true, toolCount: 12 }) }
  });
  assert.equal(thinTools.ok, false, 'a truncated tools/list must fail runForcedRuntimeSync');
  assert.match(String(thinTools.reason), new RegExp(`returned 12 tools \\(expected at least ${expectedMinTools}\\)`));
}

async function testWindowsLockRetriesAcrossHelpers(): Promise<void> {
  const { copyFile } = require(path.join(REPO_ROOT, 'dist', 'bin', 'lib', 'prompt.js')) as typeof import('../bin/lib/prompt.js');
  const { updateExistingShim } = require(path.join(REPO_ROOT, 'dist', 'bin', 'lib', 'runtime_shims.js')) as typeof import('../bin/lib/runtime_shims.js');
  const { pruneRemovedMirrorFiles } = require(path.join(REPO_ROOT, 'dist', 'bin', 'lib', 'mirror_prune.js')) as typeof import('../bin/lib/mirror_prune.js');

  const workDir = fs.mkdtempSync(path.join(TEMP_HOME, 'win-lock-'));
  try {
    // copyFile creates missing parent dirs and retries transient EBUSY/EPERM locks.
    const srcFile = path.join(workDir, 'src.txt');
    const destFile = path.join(workDir, 'nested', 'dir', 'dest.txt');
    fs.writeFileSync(srcFile, 'updated-runtime-bytes', 'utf8');
    fs.mkdirSync(path.dirname(destFile), { recursive: true });
    fs.writeFileSync(destFile, 'old', 'utf8');

    let copyAttempts = 0;
    let chmodCopyCalls = 0;
    copyFile(srcFile, destFile, {
      platform: 'win32',
      sleepFn: () => {},
      fsOps: {
        copyFileSync: (s: string, d: string) => {
          copyAttempts += 1;
          if (copyAttempts === 1) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
          if (copyAttempts === 2) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
          fs.copyFileSync(s, d);
        },
        chmodSync: (p: string, m: number) => {
          chmodCopyCalls += 1;
          fs.chmodSync(p, m);
        }
      }
    });
    assert.equal(copyAttempts, 3, 'copyFile must retry transient Windows EBUSY/EPERM locks');
    assert.equal(chmodCopyCalls >= 1, true, 'copyFile must clear read-only attribute before retry');
    assert.equal(fs.readFileSync(destFile, 'utf8'), 'updated-runtime-bytes');

    // Missing source file still fails immediately with ENOENT (no spurious sleep/swallow).
    let sleepsOnNonRetryable = 0;
    assert.throws(
      () => copyFile(path.join(workDir, 'nonexistent.txt'), destFile, { platform: 'win32', sleepFn: () => { sleepsOnNonRetryable += 1; } }),
      /ENOENT/
    );
    assert.equal(sleepsOnNonRetryable, 0, 'non-retryable ENOENT must fail immediately');

    // updateExistingShim retries Windows EBUSY/EPERM when refreshing konoha.cmd.
    const shimPath = path.join(workDir, 'konoha.cmd');
    fs.writeFileSync(shimPath, '@echo off\r\necho stale\r\n', 'utf8');
    let shimWrites = 0;
    const shimReport = { updated: [], created: [], ok: [], failed: [], sourceCli: null };
    updateExistingShim(shimPath, '@echo off\r\necho fresh\r\n', {
      isWin: true,
      retryOpts: {
        platform: 'win32',
        sleepFn: () => {},
        fsOps: {
          writeFileSync: (p: string, content: string | Buffer, opts?: import('node:fs').WriteFileOptions) => {
            shimWrites += 1;
            if (shimWrites < 3) throw Object.assign(new Error('EBUSY shim lock'), { code: shimWrites === 1 ? 'EBUSY' : 'EACCES' });
            fs.writeFileSync(p, content, opts);
          }
        }
      }
    }, shimReport);
    assert.equal(shimWrites, 3, 'updateExistingShim must retry Windows EBUSY/EACCES locks');
    assert.deepEqual(shimReport.updated, [shimPath]);
    assert.match(fs.readFileSync(shimPath, 'utf8'), /echo fresh/);

    // pruneRemovedMirrorFiles retries ENOTEMPTY/EBUSY/EPERM during stale mirror deletion.
    const srcTree = path.join(workDir, 'src-tree');
    const destTree = path.join(workDir, 'dest-tree');
    fs.mkdirSync(path.join(srcTree, 'keep'), { recursive: true });
    fs.writeFileSync(path.join(srcTree, 'keep', 'a.js'), 'ok', 'utf8');
    fs.mkdirSync(path.join(destTree, 'keep'), { recursive: true });
    fs.mkdirSync(path.join(destTree, 'stale-dir'), { recursive: true });
    fs.writeFileSync(path.join(destTree, 'keep', 'a.js'), 'ok', 'utf8');
    fs.writeFileSync(path.join(destTree, 'stale-dir', 'old.js'), 'stale', 'utf8');

    let pruneRmCalls = 0;
    const removedCount = pruneRemovedMirrorFiles(srcTree, destTree, {
      platform: 'win32',
      sleepFn: () => {},
      fsOps: {
        rmSync: (targetPath: string, opts?: import('node:fs').RmOptions) => {
          pruneRmCalls += 1;
          if (pruneRmCalls === 1) throw Object.assign(new Error('ENOTEMPTY'), { code: 'ENOTEMPTY' });
          fs.rmSync(targetPath, opts);
        }
      }
    });
    assert.equal(removedCount, 1);
    assert.equal(pruneRmCalls >= 2, true);
    assert.equal(fs.existsSync(path.join(destTree, 'stale-dir')), false);
    assert.equal(fs.existsSync(path.join(destTree, 'keep', 'a.js')), true);

    // stopActiveKonohaDaemons never terminates self/parent PID or malformed PID files.
    const { stopActiveKonohaDaemons } = require(path.join(REPO_ROOT, 'dist', 'bin', 'lib', 'runtime_lifecycle.js')) as {
      stopActiveKonohaDaemons: (opts?: { konohaRoot?: string; allowInSandbox?: boolean }) => Promise<{ stopped: string[] }>;
    };
    const pidDir = path.join(workDir, 'pids');
    fs.mkdirSync(pidDir, { recursive: true });
    fs.writeFileSync(path.join(pidDir, 'ui.pid'), String(process.pid), 'utf8');
    fs.writeFileSync(path.join(pidDir, 'ui-3099.pid'), String(process.ppid), 'utf8');
    fs.writeFileSync(path.join(pidDir, 'bridge.pid'), 'not-a-pid', 'utf8');
    const daemonStopRes = await stopActiveKonohaDaemons({ konohaRoot: pidDir, allowInSandbox: true });
    assert.deepEqual(daemonStopRes.stopped, [], 'must skip self, parent, and malformed daemon PIDs');
    assert.equal(fs.existsSync(path.join(pidDir, 'ui-3099.pid')), true);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

async function testPreAndFinallyShimRepairAndCatchFallback(): Promise<void> {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-shim-order-'));
  try {
    const pkgRoot = path.join(workDir, 'global', 'konoha-mcp');
    fs.mkdirSync(path.join(pkgRoot, 'dist', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(pkgRoot, 'dist', 'bin', 'cli.js'), '// v27\n', 'utf8');

    writeUpgradePendingMarker('2.2.27');
    const calls: string[] = [];
    const pbar = makeFakeBar();
    const res = await captureRun(() =>
      runPostUpgradeInit(pbar, 'v2.2.27', { injectConfigs: false, migrateClientPaths: true }, false, {
        ...baseSuccessDeps(),
        locateGlobalPackageRoot: () => pkgRoot,
        repairGlobalShims: (root?: string | null) => {
          calls.push(`repair:${root}`);
        },
        runForcedRuntimeSync: async () => {
          calls.push('sync:start');
          throw new Error('mid-sync prune interrupted');
        }
      })
    );
    assert.equal(res.exitCode, 1, 'mid-sync failure must exit 1');
    assert.deepEqual(
      calls,
      [`repair:${pkgRoot}`, 'sync:start', `repair:${pkgRoot}`],
      'runPostUpgradeInit must repair shims BEFORE sync/prune and again in finally on mid-sync failure'
    );

    // installCliRuntime catch fallback must point to dist/bin/cli.js (never bin/cli.js).
    const { installCliRuntime } = require(path.join(REPO_ROOT, 'dist', 'bin', 'lib', 'runtime_install.js')) as {
      installCliRuntime: (opts?: Record<string, unknown>) => string;
    };
    const fakeKonoha = path.join(TEMP_HOME, '.konoha');
    fs.mkdirSync(fakeKonoha, { recursive: true });
    const blockerDist = path.join(fakeKonoha, 'dist');
    tryRmSyncWithRetry(blockerDist, { label: 'cleanup-before-blocker' });
    fs.writeFileSync(blockerDist, 'file-blocks-mkdir', 'utf8');
    try {
      const fallbackCli = installCliRuntime({ sourceRoot: REPO_ROOT });
      assert.ok(
        fallbackCli.endsWith(path.join('dist', 'bin', 'cli.js')),
        `installCliRuntime catch fallback must resolve dist/bin/cli.js, got: ${fallbackCli}`
      );
    } finally {
      tryRmSyncWithRetry(blockerDist, { label: 'cleanup-blocker-file' });
    }
  } finally {
    tryRmSyncWithRetry(workDir, { label: 'shim-order-workdir' });
  }
}

async function run(): Promise<void> {
  console.log('Running upgrade step reporting behavior tests...');
  try {
    await testWithUpgradeStepHelper();
    await testStepFailureInjection();
    await testSuccessPathClearsMarker();
    await testForcedRuntimeSyncFailurePropagation();
    await testWindowsLockRetriesAcrossHelpers();
    await testPreAndFinallyShimRepairAndCatchFallback();
    console.log('[PASS] test_upgrade_step_reporting');
  } finally {
    if (ORIG_HOME === undefined) delete process.env.HOME;
    else process.env.HOME = ORIG_HOME;
    if (ORIG_USERPROFILE === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = ORIG_USERPROFILE;
    fs.rmSync(TEMP_HOME, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
