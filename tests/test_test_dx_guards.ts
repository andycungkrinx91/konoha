#!/usr/bin/env node
/**
 * Behavior tests for Phase 5 Test DX guards:
 * - Standalone seed-dependent suites fail fast with `run via: CI=true node tests/run_all.ts <name>`
 *   instead of throwing opaque ERR_SQLITE_ERROR failures.
 * - Chromium-dependent suites emit `SKIP <suite>: ...` locally when Chromium is missing
 *   (counted as `skipped`, not `passed`, by tests/run_all.ts) and fail loudly under CI=true.
 */
'use strict';

const test = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { SqliteDatabase } = require(path.join(REPO_ROOT, 'packages', 'kernel', 'dist', 'index.js'));
const { sourceFingerprint } = require('./helpers/seed_lifecycle.ts');
const { SEED_SENTINELS } = require('./helpers/seed_sentinels.ts');
const { analyzeSuiteOutput } = require('./helpers/skip_reporting.ts');
const {
  evaluateGoldenSeedRequirement,
  formatStandaloneSeedHint
} = require('./helpers/seed_guard.ts');
const {
  isCiStrict,
  isMissingChromiumError,
  probeChromiumAvailability,
  handleMissingChromium,
  ensureChromiumOrSkip
} = require('./helpers/playwright_preflight.ts');

function buildCleanStandaloneEnv(isolatedHome: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: isolatedHome,
    USERPROFILE: isolatedHome,
    KONOHA_HOME: path.join(isolatedHome, '.konoha')
  };
  for (const key of [
    'KONOHA_DB_PATH',
    'KONOHA_SEED_DIR',
    'KONOHA_TEST_SANDBOX',
    'KONOHA_HOST_ISOLATED',
    'KONOHA_SANDBOX_CONTAINER',
    'KONOHA_TEST_SHARD',
    'KONOHA_SHARD_TIMEOUT',
    'KONOHA_TEST_PARALLEL',
    'KONOHA_TEST_TIMEOUT',
    'KONOHA_TEST_SKILL_PARITY_HOME',
    'KONOHA_CHROME_PATH',
    'PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH',
    'CHROME_PATH',
    'PUPPETEER_EXECUTABLE_PATH',
    'NODE_PATH',
    'CI',
    'CONTINUOUS_INTEGRATION',
    'GITHUB_ACTIONS',
    'GITHUB_WORKFLOW',
    'GITHUB_RUN_ID',
    'GITHUB_RUN_NUMBER',
    'GITHUB_SHA'
  ]) {
    delete env[key];
  }
  return env;
}

function buildMinimalCurrentSeed(seedDir: string): void {
  for (const parts of SEED_SENTINELS as string[][]) {
    const target = path.join(seedDir, ...parts);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, parts.join('/'), 'utf8');
  }
  const stateFile = path.join(seedDir, '.konoha', '.auto_setup_state.json');
  const pkgVersion = String((require(path.join(REPO_ROOT, 'package.json')) as { version: string }).version);
  const konohaCopyDir = path.join(seedDir, '.konoha');
  fs.writeFileSync(
    stateFile,
    JSON.stringify({
      version: pkgVersion,
      sourceFingerprint: sourceFingerprint(REPO_ROOT),
      copiedFingerprint: sourceFingerprint(konohaCopyDir)
    }),
    'utf8'
  );
}

test('seed_guard detects missing, empty, and unpopulated DBs with exact standalone run hint', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_seed_guard_unit_'));
  try {
    const missingDb = path.join(tmpDir, 'missing', 'konoha.db');
    const missingRes = evaluateGoldenSeedRequirement('test_report_from_agent_validation.ts', {
      homeDir: tmpDir,
      dbPath: missingDb
    });
    assert.equal(missingRes.ok, false);
    assert.ok(missingRes.reason?.includes(formatStandaloneSeedHint('test_report_from_agent_validation.ts')));

    const emptyTableDb = path.join(tmpDir, 'empty_schema.db');
    const conn1 = new SqliteDatabase(emptyTableDb);
    conn1.exec('CREATE TABLE dummy (id INTEGER PRIMARY KEY)');
    conn1.close();
    const noTablesRes = evaluateGoldenSeedRequirement('/abs/tests/test_canonical_skills_and_embedded_refs.ts', {
      homeDir: tmpDir,
      dbPath: emptyTableDb
    });
    assert.equal(noTablesRes.ok, false);
    assert.ok(noTablesRes.reason?.includes('run via: CI=true node tests/run_all.ts test_canonical_skills_and_embedded_refs.ts'));

    const unpopulatedDb = path.join(tmpDir, 'empty_rows.db');
    const conn2 = new SqliteDatabase(unpopulatedDb);
    conn2.exec('CREATE TABLE skills (name TEXT); CREATE TABLE agents (name TEXT); CREATE TABLE tool_calls (id INTEGER); CREATE TABLE bridges (name TEXT);');
    conn2.close();
    const emptyRowsRes = evaluateGoldenSeedRequirement('test_web_ui.ts', {
      homeDir: tmpDir,
      dbPath: unpopulatedDb
    });
    assert.equal(emptyRowsRes.ok, false);
    assert.ok(emptyRowsRes.reason?.includes('run via: CI=true node tests/run_all.ts test_web_ui.ts'));

    const populatedDb = path.join(tmpDir, 'seeded.db');
    const conn3 = new SqliteDatabase(populatedDb);
    conn3.exec('CREATE TABLE skills (name TEXT); CREATE TABLE agents (name TEXT); CREATE TABLE tool_calls (id INTEGER); CREATE TABLE bridges (name TEXT);');
    conn3.prepare('INSERT INTO skills (name) VALUES (?)').run('anbu-skill');
    conn3.prepare('INSERT INTO agents (name) VALUES (?)').run('anbu');
    conn3.close();
    const okRes = evaluateGoldenSeedRequirement('test_web_ui.ts', {
      homeDir: tmpDir,
      dbPath: populatedDb
    });
    assert.equal(okRes.ok, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('golden-seed-dependent tests fail fast standalone with run_all hint instead of ERR_SQLITE_ERROR', () => {
  const suites = [
    'test_report_from_agent_validation.ts',
    'test_canonical_skills_and_embedded_refs.ts',
    'test_client_skills_sync.ts',
    'test_web_ui.ts',
    'test_flow_bounded_skills.ts',
    'test_bridge_gateway.ts',
    'test_database_migration.ts',
    'test_use_skills_compact.ts'
  ];

  for (const suite of suites) {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_standalone_seed_'));
    try {
      const res = spawnSync(process.execPath, [path.join(REPO_ROOT, 'tests', suite)], {
        cwd: REPO_ROOT,
        env: buildCleanStandaloneEnv(tmpHome),
        encoding: 'utf8',
        timeout: 15000
      });
      const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
      assert.notEqual(res.status, 0, `${suite} must fail fast when run standalone without golden seed`);
      assert.ok(
        !combined.includes('ERR_SQLITE_ERROR') && !combined.includes('no such table:'),
        `${suite} leaked opaque SQLite error instead of seed hint:\n${combined}`
      );
      assert.ok(
        combined.includes(`run via: CI=true node tests/run_all.ts ${suite}`),
        `${suite} must instruct caller how to run via runner:\n${combined}`
      );
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  }
});

test('isolate_db fails fast with run_all hint when schema initialization fails', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_iso_db_fail_'));
  try {
    const fileBlocker = path.join(tmpDir, 'not_a_directory');
    fs.writeFileSync(fileBlocker, 'blocker', 'utf8');
    const badDbPath = path.join(fileBlocker, 'test.db');
    const env = buildCleanStandaloneEnv(tmpDir);
    env.KONOHA_DB_PATH = badDbPath;
    const probeScript = `require(${JSON.stringify(path.join(REPO_ROOT, 'tests', 'helpers', 'isolate_db.ts'))});`;
    const res = spawnSync(process.execPath, ['-e', probeScript], {
      cwd: REPO_ROOT,
      env,
      encoding: 'utf8',
      timeout: 15000
    });
    const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
    assert.notEqual(res.status, 0, 'isolate_db must fail fast on schema initialization failure');
    assert.ok(combined.includes('run via: CI=true node tests/run_all.ts'), `Expected run_all hint:\n${combined}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('playwright_preflight skips locally on missing Chromium and throws under CI=true', async () => {
  assert.equal(isCiStrict({}), false);
  assert.equal(isCiStrict({ CI: 'false' }), false);
  assert.equal(isCiStrict({ CI: '1' }), false);
  assert.equal(isCiStrict({ CI: 'true' }), true);
  assert.equal(isMissingChromiumError(new Error("browserType.launch: Executable doesn't exist at /tmp/chrome")), true);
  assert.equal(isMissingChromiumError(new Error('unrelated assertion failure')), false);

  const probeMissing = probeChromiumAvailability({
    existsSyncFn: () => false,
    requireFn: () => ({ chromium: { executablePath: () => '/nonexistent/chrome' } })
  });
  assert.equal(probeMissing.available, false);

  const logs: string[] = [];
  const skipped = handleMissingChromium('test_three_asset_single_image.ts', 'binary absent', {
    env: {},
    logFn: (line: string) => logs.push(line)
  });
  assert.equal(skipped, false);
  assert.match(logs[0], /^SKIP test_three_asset_single_image\.ts: binary absent$/);
  assert.equal(analyzeSuiteOutput(logs[0], 'test_three_asset_single_image.ts').status, 'skipped');

  assert.throws(
    () => handleMissingChromium('test_three_asset_single_image.ts', 'binary absent', { env: { CI: 'true' } }),
    /Chromium\/Playwright browser required under CI=true/
  );

  const localRes = await ensureChromiumOrSkip('test_three_asset_single_image.ts', {
    env: {},
    existsSyncFn: () => false,
    requireFn: () => ({ chromium: { executablePath: () => '/nonexistent/chrome' } }),
    logFn: () => {}
  });
  assert.equal(localRes, false);

  await assert.rejects(
    () => ensureChromiumOrSkip('test_three_asset_single_image.ts', {
      env: { CI: 'true' },
      existsSyncFn: () => false,
      requireFn: () => ({ chromium: { executablePath: () => '/nonexistent/chrome' } })
    }),
    /CI=true/
  );
});

test('Chromium-dependent suites SKIP cleanly locally, fail loudly under CI=true, and count as skipped in run_all.ts', () => {
  const suites = [
    'test_three_asset_single_image.ts',
    'test_web_3d_viewport_regression.ts',
    'test_document_animation_webp.ts',
    'test_diagram_dual_output.ts',
    'test_qa_local_browser.ts',
    'test_document_tools.ts'
  ];

  const missingBrowserPath = path.join(os.tmpdir(), `konoha_missing_pw_${Date.now()}`);
  for (const suite of suites) {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_pw_suite_'));
    try {
      const localEnv = {
        ...buildCleanStandaloneEnv(tmpHome),
        PLAYWRIGHT_BROWSERS_PATH: missingBrowserPath
      };
      const localRun = spawnSync(process.execPath, [path.join(REPO_ROOT, 'tests', suite)], {
        cwd: REPO_ROOT,
        env: localEnv,
        encoding: 'utf8',
        timeout: 15000
      });
      assert.equal(
        localRun.status,
        0,
        `Local run without Chromium must SKIP (exit 0) for ${suite}:\n${localRun.stdout}\n${localRun.stderr}`
      );
      const report = analyzeSuiteOutput(localRun.stdout || '', suite);
      assert.equal(
        report.status,
        'skipped',
        `${suite} must be classified as 'skipped' (got '${report.status}') when Chromium is missing locally:\n${localRun.stdout}`
      );

      const ciRun = spawnSync(process.execPath, [path.join(REPO_ROOT, 'tests', suite)], {
        cwd: REPO_ROOT,
        env: { ...localEnv, CI: 'true' },
        encoding: 'utf8',
        timeout: 15000
      });
      const ciOut = `${ciRun.stdout || ''}\n${ciRun.stderr || ''}`;
      assert.notEqual(ciRun.status, 0, `CI=true run without Chromium must fail loudly for ${suite}`);
      assert.match(ciOut, /Chromium\/Playwright browser required under CI=true/i);
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  }

  // Verify tests/run_all.ts accounts missing-Chromium suites as `skipped`, never `passed`.
  const runnerRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_runner_skip_check_'));
  const miniSeedDir = path.join(runnerRoot, 'seed');
  try {
    buildMinimalCurrentSeed(miniSeedDir);
    const runnerLocalEnv = {
      ...buildCleanStandaloneEnv(runnerRoot),
      KONOHA_SEED_DIR: miniSeedDir,
      PLAYWRIGHT_BROWSERS_PATH: missingBrowserPath
    };
    const runnerLocal = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'tests', 'run_all.ts'), 'test_three_asset_single_image.ts'],
      { cwd: REPO_ROOT, env: runnerLocalEnv, encoding: 'utf8', timeout: 120000 }
    );
    const localOut = `${runnerLocal.stdout || ''}\n${runnerLocal.stderr || ''}`;
    assert.equal(
      runnerLocal.error,
      undefined,
      `run_all.ts must not time out or fail to spawn (error=${runnerLocal.error?.message || 'none'}):\n${localOut}`
    );
    assert.equal(
      localOut.includes('[SHARD]'),
      false,
      `child run_all.ts must not inherit KONOHA_TEST_SHARD:\n${localOut}`
    );
    assert.match(localOut, /SKIPPED \(/, `run_all.ts must print SKIPPED for missing Chromium:\n${localOut}`);
    assert.match(
      localOut,
      /Test Summary: 0 passed, 0 failed, 1 skipped/,
      `run_all.ts must count skipped Chromium test as skipped, not passed:\n${localOut}`
    );
    assert.equal(runnerLocal.status, 1, 'run_all.ts must exit 1 when every discovered suite is skipped');

    const runnerCi = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'tests', 'run_all.ts'), 'test_three_asset_single_image.ts'],
      { cwd: REPO_ROOT, env: { ...runnerLocalEnv, CI: 'true' }, encoding: 'utf8', timeout: 120000 }
    );
    const ciOut = `${runnerCi.stdout || ''}\n${runnerCi.stderr || ''}`;
    assert.notEqual(runnerCi.status, 0, `run_all.ts under CI=true must fail when Chromium is missing:\n${ciOut}`);
    assert.match(ciOut, /Test Summary: 0 passed, 1 failed, 0 skipped/);
  } finally {
    rmSyncWithRetry(runnerRoot, { recursive: true, force: true });
  }
});
