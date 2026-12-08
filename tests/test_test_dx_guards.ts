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
const { writeFakeCli } = require('./helpers/fake_cli.ts');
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
    const missingRes = evaluateGoldenSeedRequirement('test_report_surface.ts', {
      homeDir: tmpDir,
      dbPath: missingDb
    });
    assert.equal(missingRes.ok, false);
    assert.ok(missingRes.reason?.includes(formatStandaloneSeedHint('test_report_surface.ts')));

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
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
});

test('golden-seed-dependent tests fail fast standalone with run_all hint instead of ERR_SQLITE_ERROR', () => {
  const suites = [
    'test_report_surface.ts',
    'test_canonical_skills_and_embedded_refs.ts',
    'test_client_skills_sync.ts',
    'test_web_ui.ts',
    'test_flow_bounded_skills.ts',
    'test_bridge_gateway_surface.ts',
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
      rmSyncWithRetry(tmpHome, { recursive: true, force: true });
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
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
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
  const skipped = handleMissingChromium('test_three_asset_parts.ts', 'binary absent', {
    env: {},
    logFn: (line: string) => logs.push(line)
  });
  assert.equal(skipped, false);
  assert.match(logs[0], /^SKIP test_three_asset_parts\.ts: binary absent$/);
  assert.equal(analyzeSuiteOutput(logs[0], 'test_three_asset_parts.ts').status, 'skipped');

  assert.throws(
    () => handleMissingChromium('test_three_asset_parts.ts', 'binary absent', { env: { CI: 'true' } }),
    /Chromium\/Playwright browser required under CI=true/
  );

  const localRes = await ensureChromiumOrSkip('test_three_asset_parts.ts', {
    env: {},
    existsSyncFn: () => false,
    requireFn: () => ({ chromium: { executablePath: () => '/nonexistent/chrome' } }),
    logFn: () => {}
  });
  assert.equal(localRes, false);

  await assert.rejects(
    () => ensureChromiumOrSkip('test_three_asset_parts.ts', {
      env: { CI: 'true' },
      existsSyncFn: () => false,
      requireFn: () => ({ chromium: { executablePath: () => '/nonexistent/chrome' } })
    }),
    /CI=true/
  );
});

test('Chromium-dependent suites SKIP cleanly locally, fail loudly under CI=true, and count as skipped in run_all.ts', () => {
  const suites: Array<{ name: string; expectedLocalStatus: 'skipped' | 'partial_skip' }> = [
    { name: 'test_three_asset_parts.ts', expectedLocalStatus: 'partial_skip' },
    { name: 'test_three_asset_core.ts', expectedLocalStatus: 'partial_skip' },
    { name: 'test_document_animation_webp.ts', expectedLocalStatus: 'skipped' },
    { name: 'test_diagram_dual_output.ts', expectedLocalStatus: 'skipped' },
    { name: 'test_qa_local_browser.ts', expectedLocalStatus: 'skipped' },
    { name: 'test_document_tools.ts', expectedLocalStatus: 'skipped' }
  ];

  const missingBrowserPath = path.join(os.tmpdir(), `konoha_missing_pw_${Date.now()}`);
  for (const { name: suite, expectedLocalStatus } of suites) {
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
        expectedLocalStatus,
        `${suite} must be classified as '${expectedLocalStatus}' (got '${report.status}') when Chromium is missing locally:\n${localRun.stdout}`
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
      rmSyncWithRetry(tmpHome, { recursive: true, force: true });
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
      [path.join(REPO_ROOT, 'tests', 'run_all.ts'), 'test_qa_local_browser.ts'],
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
      [path.join(REPO_ROOT, 'tests', 'run_all.ts'), 'test_qa_local_browser.ts'],
      { cwd: REPO_ROOT, env: { ...runnerLocalEnv, CI: 'true' }, encoding: 'utf8', timeout: 120000 }
    );
    const ciOut = `${runnerCi.stdout || ''}\n${runnerCi.stderr || ''}`;
    assert.notEqual(runnerCi.status, 0, `run_all.ts under CI=true must fail when Chromium is missing:\n${ciOut}`);
    assert.match(ciOut, /Test Summary: 0 passed, 1 failed, 0 skipped/);
  } finally {
    rmSyncWithRetry(runnerRoot, { recursive: true, force: true });
  }
});

interface DxGuardLegacyBaseline {
  readonly rawRmSyncLegacyFiles: readonly string[];
  readonly posixShebangLegacyFiles: readonly string[];
  readonly missingUserProfileLegacyFiles: readonly string[];
  readonly rawExecutableFixtureLegacyFiles: readonly string[];
}

const RAW_RMSYNC_PATTERN = /\bfs\.rmSync\s*\(/;
const POSIX_SHEBANG_PATTERN = /#!\/bin\/(?:ba)?sh\b/;
const HOME_SPAWN_ENV_PATTERN = /(?:env\s*:\s*\{[^}]*\bHOME\s*:|\bconst\s+env\s*=\s*\{[^}]*\bHOME\s*:)/gs;
const RAW_EXECUTABLE_FIXTURE_PATTERN = /mode\s*:\s*0o?[57][0-7]{2}|\bchmodSync\s*\([^)]*0o?[57][0-7]{2}|#!\/usr\/bin\/env\s+(?:node|python3?|bash|sh)\b|#!\/bin\/(?:ba)?sh\b/;

function findMissingUserProfileSuites(testsDir: string, allowlist: ReadonlySet<string>): string[] {
  const violations: string[] = [];
  for (const entry of fs.readdirSync(testsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !/^test_.*\.ts$/.test(entry.name) || allowlist.has(entry.name)) continue;
    const raw = fs.readFileSync(path.join(testsDir, entry.name), 'utf8');
    HOME_SPAWN_ENV_PATTERN.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = HOME_SPAWN_ENV_PATTERN.exec(raw))) {
      const end = raw.indexOf('}', HOME_SPAWN_ENV_PATTERN.lastIndex);
      const block = raw.slice(m.index, end === -1 ? m.index + 250 : end + 1);
      if (!/\bUSERPROFILE\s*:/.test(block)) {
        violations.push(entry.name);
        break;
      }
    }
  }
  return violations.sort();
}

function findRawExecutableFixtureSuites(testsDir: string, allowlist: ReadonlySet<string>): string[] {
  const violations: string[] = [];
  for (const entry of fs.readdirSync(testsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !/^test_.*\.ts$/.test(entry.name) || allowlist.has(entry.name)) continue;
    const lines = fs.readFileSync(path.join(testsDir, entry.name), 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (i === 0 && /^#!\/usr\/bin\/env\s+node\s*$/.test(lines[i])) continue;
      if (RAW_EXECUTABLE_FIXTURE_PATTERN.test(lines[i])) {
        violations.push(entry.name);
        break;
      }
    }
  }
  return violations.sort();
}

function loadDxGuardBaseline(): DxGuardLegacyBaseline {
  const baselinePath = path.join(REPO_ROOT, 'tests', 'helpers', 'dx_guard_legacy_baseline.json');
  return JSON.parse(fs.readFileSync(baselinePath, 'utf8')) as DxGuardLegacyBaseline;
}

function scanTestSuitePattern(
  testsDir: string,
  pattern: RegExp,
  allowlist: ReadonlySet<string>
): string[] {
  const violations: string[] = [];
  const entries = fs.readdirSync(testsDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!/^test_.*\.ts$/.test(entry.name)) continue;
    if (allowlist.has(entry.name)) continue;
    const content = fs.readFileSync(path.join(testsDir, entry.name), 'utf8');
    if (pattern.test(content)) {
      violations.push(entry.name);
    }
  }
  return violations.sort();
}

test('CI trap guard: new/migrated tests/test_*.ts forbid raw fs.rmSync, POSIX shebangs, HOME without USERPROFILE, and raw executable fixtures', () => {
  const baseline = loadDxGuardBaseline();
  const migratedAndHardenedSuites = [
    'test_client_agent_model_discovery_and_2d_failover.ts',
    'test_model_router_protocol_and_acp.ts',
    'test_studio_suite_api.ts',
    'test_studio_anime_graph_streaming_and_soul.ts',
    'test_test_dx_guards.ts'
  ];
  for (const cleanSuite of migratedAndHardenedSuites) {
    assert.equal(
      baseline.rawRmSyncLegacyFiles.includes(cleanSuite),
      false,
      `${cleanSuite} must remain migrated off raw fs.rmSync`
    );
    assert.equal(
      baseline.posixShebangLegacyFiles.includes(cleanSuite),
      false,
      `${cleanSuite} must remain free of raw POSIX shebangs`
    );
    assert.equal(
      baseline.missingUserProfileLegacyFiles.includes(cleanSuite),
      false,
      `${cleanSuite} must remain free of child HOME env without USERPROFILE`
    );
    assert.equal(
      baseline.rawExecutableFixtureLegacyFiles.includes(cleanSuite),
      false,
      `${cleanSuite} must use writeFakeCli instead of raw executable fixtures`
    );
  }

  const rmAllow = new Set<string>(baseline.rawRmSyncLegacyFiles);
  const shAllow = new Set<string>(baseline.posixShebangLegacyFiles);
  const upAllow = new Set<string>(baseline.missingUserProfileLegacyFiles);
  const execAllow = new Set<string>(baseline.rawExecutableFixtureLegacyFiles);
  const testsDir = path.join(REPO_ROOT, 'tests');

  assert.deepStrictEqual(
    scanTestSuitePattern(testsDir, RAW_RMSYNC_PATTERN, rmAllow),
    [],
    'Every new/migrated tests/test_*.ts must use rmSyncWithRetry from tests/helpers/fs_cleanup.ts instead of raw fs.rmSync'
  );
  assert.deepStrictEqual(
    scanTestSuitePattern(testsDir, POSIX_SHEBANG_PATTERN, shAllow),
    [],
    'Every new/migrated tests/test_*.ts must use writeFakeCli from tests/helpers/fake_cli.ts instead of raw POSIX shell shebangs'
  );
  assert.deepStrictEqual(
    findMissingUserProfileSuites(testsDir, upAllow),
    [],
    'Every child process env setting HOME must also set USERPROFILE for Windows isolation'
  );
  assert.deepStrictEqual(
    findRawExecutableFixtureSuites(testsDir, execAllow),
    [],
    'Every new/migrated tests/test_*.ts must use writeFakeCli instead of raw executable scripts or chmod 0o755 fixtures'
  );

  // Negative checks build tokens dynamically so this file stays free of raw anti-patterns.
  const rawRmToken = ['fs', '.rmSync('].join('');
  const rawShToken = ['#!', '/bin/sh'].join('');
  const rawBashToken = ['#!', '/bin/bash'].join('');
  const rawEnvNodeToken = ['#!', '/usr/bin/env ', 'node'].join('');
  const rawModeToken = ['mode: 0', 'o755'].join('');
  const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_dx_guard_scan_'));
  try {
    fs.writeFileSync(
      path.join(scratchDir, 'test_bad_cleanup.ts'),
      `const x = () => ${rawRmToken}'/tmp/a', { recursive: true, force: true });\n`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(scratchDir, 'test_bad_shebang.ts'),
      `const sh = "${rawShToken}\\necho hi";\nconst bsh = "${rawBashToken}\\necho ok";\n`,
      'utf8'
    );
    const rawHomeKey = ['HO', 'ME:'].join('');
    fs.writeFileSync(
      path.join(scratchDir, 'test_bad_home_env.ts'),
      `spawnSync('node', ['-v'], { env: { ...process.env, ${rawHomeKey} '/tmp/home' } });\n`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(scratchDir, 'test_bad_exec_fixture.ts'),
      `// line1\n// line2\n// line3\nfs.writeFileSync('/tmp/bin/agy', '${rawEnvNodeToken}\\n', { ${rawModeToken} });\n`,
      'utf8'
    );
    fs.mkdirSync(path.join(scratchDir, 'helpers'), { recursive: true });
    fs.writeFileSync(
      path.join(scratchDir, 'helpers', 'fake_cli.ts'),
      `export const ignored = "${rawShToken}";\n`,
      'utf8'
    );

    assert.deepStrictEqual(scanTestSuitePattern(scratchDir, RAW_RMSYNC_PATTERN, new Set()), ['test_bad_cleanup.ts']);
    assert.deepStrictEqual(scanTestSuitePattern(scratchDir, POSIX_SHEBANG_PATTERN, new Set()), ['test_bad_shebang.ts']);
    assert.deepStrictEqual(findMissingUserProfileSuites(scratchDir, new Set()), ['test_bad_home_env.ts']);
    assert.deepStrictEqual(
      findRawExecutableFixtureSuites(scratchDir, new Set()),
      ['test_bad_exec_fixture.ts', 'test_bad_shebang.ts']
    );

    fs.writeFileSync(
      path.join(scratchDir, 'test_bad_cleanup.ts'),
      `rmSyncWithRetry('/tmp/a', { recursive: true, force: true, maxRetries: 10 });\n`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(scratchDir, 'test_bad_shebang.ts'),
      `const bin = writeFakeCli('/tmp/bin', 'agy', { stdout: 'ok' });\n`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(scratchDir, 'test_bad_home_env.ts'),
      `spawnSync('node', ['-v'], { env: { ...process.env, HOME: '/tmp/home', USERPROFILE: '/tmp/home' } });\n`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(scratchDir, 'test_bad_exec_fixture.ts'),
      `const bin = writeFakeCli('/tmp/bin', 'agy', { nodeScript: 'console.log(1);' });\n`,
      'utf8'
    );
    assert.deepStrictEqual(scanTestSuitePattern(scratchDir, RAW_RMSYNC_PATTERN, new Set()), []);
    assert.deepStrictEqual(scanTestSuitePattern(scratchDir, POSIX_SHEBANG_PATTERN, new Set()), []);
    assert.deepStrictEqual(findMissingUserProfileSuites(scratchDir, new Set()), []);
    assert.deepStrictEqual(findRawExecutableFixtureSuites(scratchDir, new Set()), []);
  } finally {
    rmSyncWithRetry(scratchDir, { recursive: true, force: true, maxRetries: 10 });
  }
});

test('fake_cli generates working POSIX shims and valid Windows .cmd batch shims', () => {
  const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_fake_cli_'));
  try {
    if (process.platform !== 'win32') {
      const logFile = path.join(scratchDir, 'calls.log');
      const binPath = writeFakeCli(path.join(scratchDir, 'bin'), 'agy-stub', {
        platform: 'linux',
        callLogPath: logFile,
        expectedFirstArg: 'models',
        stderr: 'Fetching available models...',
        stdout: ['gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)', 'gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)'],
        exitCode: 0
      });
      const ok = spawnSync(binPath, ['models'], { encoding: 'utf8' });
      assert.equal(ok.status, 0);
      assert.equal(ok.stderr, 'Fetching available models...\n');
      assert.equal(
        ok.stdout,
        'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\ngemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\n'
      );
      const bad = spawnSync(binPath, ['other'], { encoding: 'utf8' });
      assert.equal(bad.status, 1);
      assert.equal(fs.readFileSync(logFile, 'utf8'), 'call\ncall\n');
    }

    const winLogPath = process.platform === 'win32'
      ? path.join(scratchDir, 'win calls.log')
      : 'C:\\Users\\test runner\\calls.log';
    const winPath = writeFakeCli(path.join(scratchDir, 'winbin'), 'agy', {
      platform: 'win32',
      callLogPath: winLogPath,
      expectedFirstArg: 'models',
      stderr: '100% done & ready | ok',
      stdout: ['gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)'],
      exitCode: 0
    });
    assert.equal(winPath.endsWith('agy.cmd'), true);
    const cmdText = fs.readFileSync(winPath, 'utf8');
    assert.ok(cmdText.startsWith('@echo off\r\n'));
    assert.ok(cmdText.includes(`>> "${winLogPath}" echo call\r\n`));
    assert.ok(cmdText.includes('if not "%~1"=="models" exit /b 1\r\n'));
    assert.ok(cmdText.includes('>&2 echo 100%% done ^& ready ^| ok\r\n'));
    assert.ok(cmdText.includes('echo gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\r\n'));
    assert.ok(cmdText.endsWith('exit /b 0\r\n'));
    if (process.platform === 'win32') {
      const comSpec = process.env.ComSpec || 'cmd.exe';
      const okWin = spawnSync(comSpec, ['/d', '/s', '/c', `"${winPath}" models`], {
        encoding: 'utf8',
        windowsVerbatimArguments: true
      });
      assert.equal(okWin.status, 0);
      assert.match(okWin.stderr, /100% done & ready \| ok/);
      assert.match(okWin.stdout, /gemini-4-hydrogen-high\tGemini 4 Hydrogen \(High\)/);
      const badWin = spawnSync(comSpec, ['/d', '/s', '/c', `"${winPath}" other`], {
        encoding: 'utf8',
        windowsVerbatimArguments: true
      });
      assert.equal(badWin.status, 1);
      assert.equal(fs.readFileSync(winLogPath, 'utf8').trim().split(/\r?\n/).length, 2);
    }

    const winNodePath = writeFakeCli(path.join(scratchDir, 'winnode'), 'node-stub', {
      platform: 'win32',
      nodeExecPath: 'C:\\Program Files\\nodejs\\node.exe',
      nodeScript: 'console.log("win-node-ok");\n'
    });
    assert.equal(winNodePath.endsWith('node-stub.cmd'), true);
    const winNodeCmd = fs.readFileSync(winNodePath, 'utf8');
    assert.ok(winNodeCmd.includes('"C:\\Program Files\\nodejs\\node.exe" "%~dp0node-stub.impl.cjs" %*\r\n'));
    assert.ok(fs.existsSync(path.join(scratchDir, 'winnode', 'node-stub.impl.cjs')));
    if (process.platform !== 'win32') {
      const posixNodePath = writeFakeCli(path.join(scratchDir, 'posixnode'), 'node-stub', {
        platform: 'linux',
        nodeScript: `'use strict';
let buf = '';
process.stdin.on('data', (d) => { buf += d.toString('utf8'); });
process.stdin.on('end', () => { process.stdout.write(JSON.stringify({ args: process.argv.slice(2), stdin: buf })); process.exit(3); });
`
      });
      const nodeRes = spawnSync(posixNodePath, ['acp', '--flag'], { input: 'ping', encoding: 'utf8' });
      assert.equal(nodeRes.status, 3);
      assert.deepStrictEqual(JSON.parse(nodeRes.stdout), { args: ['acp', '--flag'], stdin: 'ping' });
    }
  } finally {
    rmSyncWithRetry(scratchDir, { recursive: true, force: true, maxRetries: 10 });
  }
});
