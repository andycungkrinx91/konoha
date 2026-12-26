'use strict';

/**
 * Merged Cluster 4 suite: spawn-free migrate/embed functions, progressive
 * --skills-only & time-budget fallback indexing, Stage 5 escalation wiring,
 * and canonical upgrade/install/migrate timeout budgets.
 */

const assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { rmSyncWithRetry, tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const MIGRATE_JS = path.join(ROOT, 'dist', 'src', 'migrate.js');

const PURE_MIGRATE_PATHS = [
  'bin/commands/migrate.ts',
  'bin/commands/init_migration.ts',
  'bin/lib/install_lifecycle.ts',
  'packages/domain/src/migrate.ts',
  'src/web/controllers/skills_controller.ts'
];

const MIXED_PATHS = [
  'bin/commands/upgrade.ts',
  'bin/commands/doctor_services.ts',
  'bin/lib/runtime_lifecycle.ts',
  'src/skill_manager.ts'
];

const CHILD_PROCESS_RE = /(?<![.\w])(?:spawnSync|execSync|execFileSync|exec)\s*\(|require\(\s*['"]child_process['"]\s*\)/;
const MIGRATE_INVOCATION_RE = /(?:spawnSync|execSync|execFileSync|spawn|exec)\s*\([^)]*(?:['"]migrate['"]|MIGRATE_PATH|runMigration)/;

async function runMigrateEmbedFunctions(): Promise<void> {
  console.log('\n=== 1. Spawn-Free Migrate/Embed API ===');
  for (const rel of PURE_MIGRATE_PATHS) {
    const file = path.join(ROOT, rel);
    assert.ok(fs.existsSync(file), `${rel} must exist`);
    assert.ok(!CHILD_PROCESS_RE.test(fs.readFileSync(file, 'utf8')),
      `${rel} must not use child_process on the migrate/embed path`);
  }
  for (const rel of MIXED_PATHS) {
    const file = path.join(ROOT, rel);
    assert.ok(fs.existsSync(file), `${rel} must exist`);
    assert.ok(!MIGRATE_INVOCATION_RE.test(fs.readFileSync(file, 'utf8')),
      `${rel} must not spawn a migrate child`);
  }

  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_migrate_fn_'));
  const prevEnv = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    KONOHA_DB_PATH: process.env.KONOHA_DB_PATH,
    KONOHA_SEMANTIC_SEARCH: process.env.KONOHA_SEMANTIC_SEARCH
  };
  process.env.HOME = sandbox;
  process.env.USERPROFILE = sandbox;
  process.env.KONOHA_DB_PATH = path.join(sandbox, '.konoha', 'konoha.db');
  process.env.KONOHA_SEMANTIC_SEARCH = '0';

  let skillCount = 0;
  let chunkCount = 0;
  let indexed = 0;
  try {
    const migrate = require('../dist/src/migrate');
    for (const fn of ['runMigration', 'migrateSingleSkill', 'migrate_skills']) {
      assert.strictEqual(typeof migrate[fn], 'function', `src/migrate must export ${fn}`);
    }
    assert.strictEqual(migrate.runMigration.constructor.name, 'AsyncFunction', 'runMigration must be awaitable');

    const options = {
      skillsDir: path.join(ROOT, 'src', 'templates', 'skills'),
      skipEmbeddings: true,
      timeBudgetSeconds: 300
    };

    const result = await migrate.runMigration(options);
    assert.strictEqual(result.ok, true, `migration must succeed, got ${JSON.stringify(result)}`);
    assert.ok(result.indexed > 0, 'migration must index at least one entry');
    assert.ok(fs.existsSync(result.dbPath), 'migration must create the database');
    assert.ok(result.dbPath.startsWith(sandbox), 'migration must write into the sandbox DB');
    indexed = result.indexed;

    const Database = require('@konoha/kernel').SqliteDatabase;
    const conn = new Database(result.dbPath, { readOnly: true });
    try {
      skillCount = conn.prepare('SELECT COUNT(*) AS n FROM skills').get().n;
      chunkCount = conn.prepare('SELECT COUNT(*) AS n FROM skill_chunks').get().n;
      const userVersion = Object.values(conn.prepare('PRAGMA user_version').get())[0];

      assert.ok(skillCount > 0, 'skills table must be populated');
      assert.strictEqual(chunkCount, 0, 'skipEmbeddings must leave skill_chunks empty');
      const ftsCount = conn.prepare('SELECT COUNT(*) AS n FROM skills_fts').get().n;
      assert.ok(ftsCount > 0, 'skills_fts must be populated');

      const { CURRENT_SCHEMA_VERSION } = require('@konoha/kernel').dbSchemaFacade;
      assert.strictEqual(Number(userVersion), Number(CURRENT_SCHEMA_VERSION),
        `PRAGMA user_version must equal schema ${CURRENT_SCHEMA_VERSION}, got ${userVersion}`);
    } finally {
      conn.close();
    }

    const again = await migrate.runMigration(options);
    assert.strictEqual(again.ok, true, 're-running migration must stay successful');

    const conn2 = new Database(result.dbPath, { readOnly: true });
    try {
      const reSkillCount = conn2.prepare('SELECT COUNT(*) AS n FROM skills').get().n;
      assert.strictEqual(reSkillCount, skillCount, 're-running migration must not duplicate skill rows');
    } finally {
      conn2.close();
    }

    console.log('  ok   migrate/embed paths are spawn-free');
    console.log(`  ok   in-process migration indexed ${indexed} entries (skills=${skillCount}, chunks=${chunkCount})`);
    console.log('  ok   re-running migration is idempotent');
  } finally {
    for (const [key, value] of Object.entries(prevEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    tryRmSyncWithRetry(sandbox, { label: 'test_install_migrate_fn', maxRetries: 10, retryDelayMs: 100 });
  }
}

function runMigrateCmd(args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [MIGRATE_JS, ...args], {
    encoding: 'utf-8',
    cwd: ROOT,
    timeout: 120000,
    env: { ...process.env, ...env }
  });
}

function runMigrateFallback(): void {
  console.log('\n=== 2. Progressive Fallback & Deferred Reference Indexing ===');
  const tmpSkillsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-migrate-fallback-skills-'));
  const tmpDbPath = path.join(os.tmpdir(), `konoha-migrate-fallback-${process.pid}.db`);

  try {
    const mkSkill = (name: string, refCount: number) => {
      const dir = path.join(tmpSkillsDir, name);
      fs.mkdirSync(path.join(dir, 'references'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'SKILL.md'),
        `---\nname: ${name}\ndescription: Test skill ${name} for fallback regression.\n---\n\n# ${name}\nBody for ${name}.\n`,
        'utf8'
      );
      for (let i = 1; i <= refCount; i += 1) {
        fs.writeFileSync(path.join(dir, 'references', `ref-${i}.md`), `# Reference ${i}\nContent for ${name} reference ${i}.\n`, 'utf8');
      }
    };
    mkSkill('alpha-skill', 3);
    mkSkill('beta-skill', 2);
    mkSkill('genin-skill', 1);

    const onlyRun = runMigrateCmd([
      '--clean', '--db-path', tmpDbPath, '--skills-dir', tmpSkillsDir,
      '--require-skill', 'genin-skill', '--skip-embeddings', '--skills-only'
    ]);
    assert.strictEqual(onlyRun.status, 0, `migrate --skills-only failed: ${onlyRun.stderr || onlyRun.stdout}`);
    const onlyOut = `${onlyRun.stdout}`;
    assert.match(onlyOut, /References deferred \(--skills-only\): \d+ files skipped/, 'expected deferred-reference output');
    assert.doesNotMatch(onlyOut, /✓ references\//, 'references must not be migrated under --skills-only');

    const Database = require('@konoha/kernel').SqliteDatabase;
    const checkDb = new Database(tmpDbPath);
    let rows: Array<{ name: string }> = [];
    try {
      rows = checkDb.prepare('SELECT DISTINCT name FROM skills').all();
    } finally {
      checkDb.close();
    }
    const refs = rows.map((r) => r.name).filter((r) => r.includes('/'));
    assert.strictEqual(refs.length, 0, `no reference rows expected under --skills-only, got: ${refs.join(',')}`);

    const budgetDb = `${tmpDbPath}.budget`;
    try {
      const budgetRun = runMigrateCmd([
        '--clean', '--db-path', budgetDb, '--skills-dir', tmpSkillsDir,
        '--require-skill', 'genin-skill', '--skip-embeddings'
      ], { KONOHA_MIGRATE_TIME_BUDGET: '0.001' });
      assert.strictEqual(budgetRun.status, 0, `migrate with budget failed: ${budgetRun.stderr || budgetRun.stdout}`);
      const budgetOut = `${budgetRun.stdout}`;
      assert.match(budgetOut, /Time budget reached; \d+ skills deferred/, 'expected budget deferral output');
      assert.match(budgetOut, /Migrating: genin-skill/, 'required skill must be migrated despite budget');
    } finally {
      if (fs.existsSync(budgetDb)) rmSyncWithRetry(budgetDb, { force: true });
    }

    const fullDb = `${tmpDbPath}.full`;
    try {
      const fullRun = runMigrateCmd([
        '--clean', '--db-path', fullDb, '--skills-dir', tmpSkillsDir,
        '--require-skill', 'genin-skill', '--skip-embeddings'
      ]);
      assert.strictEqual(fullRun.status, 0, `full migrate failed: ${fullRun.stderr || fullRun.stdout}`);
      assert.match(`${fullRun.stdout}`, /✓ references\//, 'references must be migrated in full mode');
    } finally {
      if (fs.existsSync(fullDb)) rmSyncWithRetry(fullDb, { force: true });
    }

    const readImpl = (rel: string): string => {
      const ts = path.join(ROOT, rel.replace(/\.js$/, '.ts'));
      return fs.existsSync(ts) ? fs.readFileSync(ts, 'utf8') : (fs.existsSync(path.join(ROOT, rel)) ? fs.readFileSync(path.join(ROOT, rel), 'utf8') : '');
    };
    const cli = readImpl('dist/bin/cli.js') +
      readImpl('bin/commands/init.js') +
      readImpl('bin/commands/init_migration.js') +
      readImpl('bin/commands/migrate.js');
    assert.match(cli, /skillsOnly:\s*true/, 'final fallback must pass skillsOnly: true');
    assert.match(cli, /skipEmbeddings:\s*true/, 'final fallback must pass skipEmbeddings: true');
    assert.match(cli, /Reference indexing deferred/, 'cli.js must warn about deferred references');
    assert.match(cli, /Run "konoha migrate" again to finish remaining references\./, 'cmdMigrate must warn instead of hard-exit on timeout');
    const retryGate = /if \(run\.status !== 0 && !migrationArgs\.includes\('--skip-embeddings'\)\)/;
    assert.doesNotMatch(cli, retryGate, 'skip-embeddings retry must be unconditional');
    console.log('  ok   progressive --skills-only, time budget, full migration, and Stage 5 escalation verified');
  } finally {
    if (fs.existsSync(tmpSkillsDir)) rmSyncWithRetry(tmpSkillsDir, { recursive: true, force: true });
    if (fs.existsSync(tmpDbPath)) rmSyncWithRetry(tmpDbPath, { force: true });
  }
}

function runUpgradeTimeoutBudgets(): void {
  console.log('\n=== 3. Upgrade, Install & Migrate Timeout Budgets ===');
  const MIGRATE_BUDGET_MS = 1800000;
  const SLOW_NETWORK_MS = 3600000;
  const SHORT_GUARD_MS = 60000;

  const SOURCES: Record<string, string> = {
    upgrade: path.join(ROOT, 'bin', 'commands', 'upgrade.ts'),
    upgradePm: path.join(ROOT, 'bin', 'lib', 'upgrade_pm.ts'),
    upgradeRegistry: path.join(ROOT, 'bin', 'lib', 'upgrade_registry.ts'),
    install: path.join(ROOT, 'bin', 'lib', 'runtime_install.ts'),
    deployInstaller: path.join(ROOT, 'src', 'deploy_installer.ts'),
    runtimeShims: path.join(ROOT, 'bin', 'lib', 'runtime_shims.ts'),
    mcp: path.join(ROOT, 'bin', 'lib', 'runtime_mcp.ts'),
    paths: path.join(ROOT, 'bin', 'lib', 'paths.ts'),
    init: path.join(ROOT, 'bin', 'commands', 'init.ts'),
    initMigration: path.join(ROOT, 'bin', 'commands', 'init_migration.ts'),
    migrate: path.join(ROOT, 'bin', 'commands', 'migrate.ts'),
    doctorServices: path.join(ROOT, 'bin', 'commands', 'doctor_services.ts'),
    runtimeLifecycle: path.join(ROOT, 'bin', 'lib', 'runtime_lifecycle.ts'),
    uiBuild: path.join(ROOT, 'bin', 'lib', 'ui_build.ts'),
    extension: path.join(ROOT, 'bin', 'lib', 'extension.ts'),
    rtkInstaller: path.join(ROOT, 'src', 'rtk_installer.ts'),
    skillManager: path.join(ROOT, 'src', 'skill_manager.ts'),
    skillsController: path.join(ROOT, 'src', 'web', 'controllers', 'skills_controller.ts')
  };

  let failures = 0;
  let checks = 0;
  const read = (src: string) => fs.readFileSync(SOURCES[src], 'utf8').split('\n');
  const locate = (lines: string[], pattern: RegExp) => {
    const hits: Array<{ lineNo: number; line: string }> = [];
    lines.forEach((line, index) => {
      if (pattern.test(line)) hits.push({ lineNo: index + 1, line: line.trim() });
    });
    return hits;
  };
  const BUDGET_CONSTANTS: Record<number, string[]> = {
    [MIGRATE_BUDGET_MS]: ['MIGRATION_TIMEOUT_MS', 'FIXED_MIGRATE_TIMEOUT_MS'],
    [SLOW_NETWORK_MS]: ['INSTALLER_TIMEOUT_MS', 'INSTALL_BUILD_MIGRATE_TIMEOUT_MS', 'FIXED_INSTALLER_TIMEOUT_MS'],
    180000: ['AISLOP_GATE_TIMEOUT_MS'],
    30000: ['GIT_TIMEOUT_MS', 'CLI_PROBE_TIMEOUT_MS']
  };
  const hasCanonicalBudget = (line: string, expectedMs: number): boolean => {
    if (new RegExp(`\\b${expectedMs}\\b`).test(line)) return true;
    return (BUDGET_CONSTANTS[expectedMs] || []).some((name) => line.includes(name));
  };

  const expectTimeout = (src: string, pattern: RegExp, expectedMs: number, label: string, { allowConstant = false } = {}) => {
    const hits = locate(read(src), pattern);
    checks += 1;
    if (hits.length === 0) {
      failures += 1;
      console.error(`  FAIL ${label}: no match for ${pattern} in ${src}`);
      return;
    }
    const bad = hits.filter((h) => (allowConstant ? !hasCanonicalBudget(h.line, expectedMs) : !new RegExp(`\\b${expectedMs}\\b`).test(h.line)));
    if (bad.length) {
      failures += 1;
      bad.forEach((h) => console.error(`  FAIL ${label}: ${src}:${h.lineNo} does not use ${expectedMs}ms -> ${h.line}`));
      return;
    }
    console.log(`  ok   ${label} (${hits.map((h) => `${src}:${h.lineNo}`).join(', ')} = ${expectedMs}ms)`);
  };

  const expectTimeoutWindow = (src: string, pattern: RegExp, expectedMs: number, label: string, { window = 4 } = {}) => {
    const lines = read(src);
    const hits: Array<{ lineNo: number; window: string }> = [];
    lines.forEach((line, index) => {
      if (pattern.test(line)) hits.push({ lineNo: index + 1, window: lines.slice(index, index + window).join(' ') });
    });
    checks += 1;
    if (hits.length === 0) {
      failures += 1;
      console.error(`  FAIL ${label}: no match for ${pattern} in ${src}`);
      return;
    }
    const bad = hits.filter((h) => !hasCanonicalBudget(h.window, expectedMs));
    if (bad.length) {
      failures += 1;
      bad.forEach((h) => console.error(`  FAIL ${label}: ${src}:${h.lineNo} does not use ${expectedMs}ms within ${window} lines`));
      return;
    }
    console.log(`  ok   ${label} (${hits.map((h) => `${src}:${h.lineNo}`).join(', ')} = ${expectedMs}ms)`);
  };

  const expectNeverLiteralBudget = (src: string, pattern: RegExp, label: string) => {
    const hits = locate(read(src), pattern);
    checks += 1;
    if (hits.length) {
      failures += 1;
      hits.forEach((h) => console.error(`  FAIL ${label}: ${src}:${h.lineNo} still uses a sub-canonical literal -> ${h.line}`));
      return;
    }
    console.log(`  ok   ${label} (${src})`);
  };

  const expectNoStrayBudget = (src: string, allowedMs: number[]) => {
    const lines = read(src);
    const stray: Array<{ lineNo: number; line: string }> = [];
    lines.forEach((line, index) => {
      if (/hooks:/.test(line)) return;
      const match = line.match(/\b(?:timeout|timeoutMs):\s*(\d+)/);
      if (match && !allowedMs.includes(Number(match[1]))) stray.push({ lineNo: index + 1, line: line.trim() });
    });
    checks += 1;
    if (stray.length) {
      failures += 1;
      stray.forEach((s) => console.error(`  FAIL ${src}:${s.lineNo} uses an unapproved timeout budget -> ${s.line}`));
      return;
    }
    console.log(`  ok   ${src} contains only approved budgets (${allowedMs.join(', ')})`);
  };

  const collectSources = (dir: string): string[] => {
    const out: string[] = [];
    const skip = new Set(['node_modules', '.git', 'build', '.svelte-kit', 'dist', 'coverage', 'vendor', 'output', 'test-results', 'templates']);
    const walk = (current: string) => {
      let entries: import('fs').Dirent[];
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch (err) {
        console.warn(`Skipping directory ${current}:`, err instanceof Error ? err.message : String(err));
        return;
      }
      for (const entry of entries) {
        if (skip.has(entry.name)) continue;
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) {
          if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) out.push(full);
          else if (entry.name.endsWith('.js') && !fs.existsSync(full.replace(/\.js$/, '.ts'))) out.push(full);
        }
      }
    };
    walk(dir);
    return out;
  };

  const INSTALL_BUILD_MIGRATE_RE = new RegExp([
    '\\binstall\\b',
    '\\b(?:pnpm|npm|yarn|bun)\\s+(?:add|i)\\b',
    '\\badd\\s+-g\\b',
    '\\bglobal\\s+add\\b',
    '\\bcargo\\s+install\\b',
    '\\bbrew\\s+install\\b',
    '\\brun\\s+build\\b',
    '\\bmigrate\\b',
    '\\b--skip-embeddings\\b',
    '\\b--skills-only\\b',
    '\\b--rebuild-embeddings\\b'
  ].join('|'), 'i');
  const SPAWN_RE = /\b(?:execSync|execFileSync|spawnSync|execFile|exec|spawn)\s*\(/;
  const isInstallBuildMigrateCall = (line: string) => {
    if (!SPAWN_RE.test(line)) return false;
    if (/\b--version\b/.test(line) && !/\binstall\b/i.test(line)) return false;
    return INSTALL_BUILD_MIGRATE_RE.test(line);
  };

  expectTimeoutWindow('paths', /getConfigValue\('migrate_time_budget_seconds'\)/, MIGRATE_BUDGET_MS, 'MIGRATION_TIMEOUT_MS (config-derived)', { window: 4 });
  expectTimeoutWindow('paths', /getConfigValue\('install_build_migrate_timeout_ms'\)/, SLOW_NETWORK_MS, 'INSTALL_BUILD_MIGRATE_TIMEOUT_MS (config-derived)', { window: 4 });
  expectTimeoutWindow('paths', /getConfigValue\('install_timeout_ms'\)/, SLOW_NETWORK_MS, 'INSTALLER_TIMEOUT_MS (config-derived)', { window: 4 });

  checks += 1;
  const defaults = require(path.join(ROOT, 'dist', 'bin', 'lib', 'config_defaults'));
  assert.strictEqual(defaults.CONFIG_DEFAULTS.migrate_time_budget_seconds, 1800);
  assert.strictEqual(defaults.CONFIG_DEFAULTS.install_timeout_ms, SLOW_NETWORK_MS);
  assert.strictEqual(defaults.CONFIG_DEFAULTS.install_build_migrate_timeout_ms, SLOW_NETWORK_MS);
  console.log(`  ok   CONFIG_DEFAULTS migrate=1800s, installer=${SLOW_NETWORK_MS}ms`);

  expectTimeout('upgradeRegistry', /controller\.abort\(\)/, 30000, 'HTTP metadata fetch abort');
  expectTimeout('upgradePm', /spawnPmSync\(candidate, \['--version'\].*timeout: \d+/, 30000, 'CLI version probe');
  expectTimeoutWindow('upgradePm', /timeout: options\.timeout \?\? \d+/, 30000, 'PM spawn helper default timeout', { window: 16 });
  expectTimeout('upgradePm', /spawnPmSync\(yarnCmd, \['global', 'dir'\].*timeout: \d+/, 30000, 'yarn global root lookup');
  expectTimeout('upgradePm', /spawnPmSync\(resolvedCmd, \['root', '-g'\].*timeout: \d+/, 30000, 'global root lookup');
  expectTimeout('upgrade', /^      timeout: \d+,$/, 60000, 'installed version read');
  expectTimeoutWindow('upgrade', /const spawnOptions\b/, SLOW_NETWORK_MS, 'package install', { window: 5 });
  expectTimeout('install', /execSync\('(pnpm|npm) run build'.*timeout: (?:\d+|INSTALL_BUILD_MIGRATE_TIMEOUT_MS)/, SLOW_NETWORK_MS, 'web build', { allowConstant: true });
  expectTimeout('deployInstaller', /timeout: (?:\d+|INSTALLER_TIMEOUT_MS), stdio: 'ignore'/, SLOW_NETWORK_MS, 'runtime dependency install', { allowConstant: true });
  expectTimeout('init', /safeTimeoutMs: (?:MIGRATION_TIMEOUT_MS|\d+)/, MIGRATE_BUDGET_MS, 'init migration budget', { allowConstant: true });
  expectNeverLiteralBudget('runtimeLifecycle', /timeout: (?:120000|180000|60000)\b/, 'runtime lifecycle migrate uses no sub-canonical literal');
  expectTimeout('uiBuild', /execSync\(pmCmd,.*timeout:/, SLOW_NETWORK_MS, 'apps/web install', { allowConstant: true });
  expectTimeout('uiBuild', /execSync\('npm install',.*timeout:/, SLOW_NETWORK_MS, 'apps/web install fallback', { allowConstant: true });
  expectTimeout('uiBuild', /execSync\(buildCmd,.*timeout:/, SLOW_NETWORK_MS, 'apps/web build', { allowConstant: true });
  expectTimeout('uiBuild', /execSync\('npm run build',.*timeout:/, SLOW_NETWORK_MS, 'apps/web build fallback', { allowConstant: true });
  expectTimeout('extension', /install\.ps1.*timeout:/, SLOW_NETWORK_MS, 'uv install (windows download)', { allowConstant: true });
  expectTimeout('extension', /ExecutionPolicy Bypass -File.*timeout:/, SLOW_NETWORK_MS, 'uv install (windows script)', { allowConstant: true });
  expectTimeout('extension', /winget install.*timeout:/, SLOW_NETWORK_MS, 'uv install (winget fallback)', { allowConstant: true });
  expectTimeout('extension', /install\.sh.*timeout:/, SLOW_NETWORK_MS, 'uv install (posix download)', { allowConstant: true });
  expectTimeout('extension', /execSync\(`sh "\$\{scriptPath\}"`.*timeout:/, SLOW_NETWORK_MS, 'uv install (posix script)', { allowConstant: true });
  expectTimeoutWindow('rtkInstaller', /spawnSync\(cargo, \['install'/, SLOW_NETWORK_MS, 'rtk cargo install');
  expectTimeoutWindow('rtkInstaller', /spawnSync\(cargo, \['install'/, SLOW_NETWORK_MS, 'rtk cargo install (fallback)');
  expectTimeoutWindow('rtkInstaller', /spawnSync\('brew', \['install'/, SLOW_NETWORK_MS, 'rtk brew install');
  expectTimeoutWindow('rtkInstaller', /spawnSync\('sh', \[verifiedScript\]/, SLOW_NETWORK_MS, 'rtk installer script');
  expectTimeoutWindow('runtimeShims', /buildWinCmdInvocation\('npm\.cmd', \['config', 'get', 'prefix'\]\)/, 30000, 'npm prefix lookup');
  expectTimeoutWindow('runtimeShims', /spawnSync\('npm', \['config', 'get', 'prefix'\]/, 30000, 'npm prefix lookup (exec form)');
  expectTimeout('mcp', /timeout: \d+, env: childEnv/, SHORT_GUARD_MS, 'MCP registration spawn');
  expectTimeout('mcp', /const timeoutMs = options\.timeoutMs \|\| \d+/, SHORT_GUARD_MS, 'MCP handshake default timeout');
  checks += 1;
  const mcpHandshakeSpawns = locate(read('mcp'), /timeout:\s*timeoutMs,\s*env:\s*cleanEnv/);
  if (mcpHandshakeSpawns.length < 2) {
    failures += 1;
    console.error(`  FAIL MCP handshake spawns: expected >= 2 timeout: timeoutMs calls in mcp, found ${mcpHandshakeSpawns.length}`);
  } else {
    console.log(`  ok   MCP handshake spawns (${mcpHandshakeSpawns.map((h) => `mcp:${h.lineNo}`).join(', ')} -> timeoutMs)`);
  }

  const approved = [SLOW_NETWORK_MS, MIGRATE_BUDGET_MS, SHORT_GUARD_MS, 30000, 180000];
  expectNoStrayBudget('upgrade', approved);
  expectNoStrayBudget('upgradePm', approved);
  expectNoStrayBudget('upgradeRegistry', approved);
  expectNoStrayBudget('install', approved);
  expectNoStrayBudget('deployInstaller', [...approved, 5000]);
  expectNoStrayBudget('runtimeShims', approved);
  expectNoStrayBudget('mcp', [...approved, 5000]);

  const files = [path.join(ROOT, 'bin'), path.join(ROOT, 'src')].flatMap(collectSources);
  const violations: Array<{ file: string; lineNo: number; line: string }> = [];
  let inspected = 0;
  for (const file of files) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      if (!isInstallBuildMigrateCall(lines[i])) continue;
      inspected += 1;
      const win = lines.slice(i, Math.min(i + 8, lines.length)).join(' ');
      if (!hasCanonicalBudget(win, SLOW_NETWORK_MS) && !hasCanonicalBudget(win, MIGRATE_BUDGET_MS)) {
        violations.push({ file: path.relative(ROOT, file), lineNo: i + 1, line: lines[i].trim() });
      }
    }
  }
  checks += 1;
  if (violations.length) {
    failures += 1;
    violations.forEach((v) => console.error(`  FAIL repo sweep: ${v.file}:${v.lineNo} install/build/migrate/embed call lacks a ${SLOW_NETWORK_MS}ms budget -> ${v.line}`));
  } else {
    console.log(`  ok   repo-wide sweep: ${inspected} install/build/migrate/embed call(s) across ${files.length} file(s) all budget ${SLOW_NETWORK_MS}ms`);
  }

  checks += 1;
  assert.ok(SLOW_NETWORK_MS > SHORT_GUARD_MS, 'slow-network budget must strictly exceed short guard');
  console.log(`  ok   ${checks - failures}/${checks} timeout budget checks passed`);
  assert.strictEqual(failures, 0, `${failures} timeout budget assertion(s) failed`);
}

async function run(): Promise<void> {
  console.log('Running test_install_migrate merged suite...');
  await runMigrateEmbedFunctions();
  runMigrateFallback();
  runUpgradeTimeoutBudgets();
  console.log('\nAll test_install_migrate assertions passed cleanly!');
}

run().catch((err) => {
  console.error('test_install_migrate failed:', err);
  process.exit(1);
});
