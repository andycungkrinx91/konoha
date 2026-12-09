'use strict';

/**
 * Remediation regression cases extracted for test_upgrade_client_migration_and_synced_init:
 * packaging launcher parity, Pi/OpenCode/hook migration, workspace mirrors,
 * legacy v1/v2 SQLite persona_memories migration, init auto-setup marker parity,
 * advisor_monitor fallback resolution, short-circuit upgrade checks, and v2.2.25 transition bridge.
 */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./fs_cleanup.ts');
const { writeFakeCli } = require('./fake_cli.ts');

const ROOT = path.resolve(__dirname, '..', '..');

function parseResultMarker<T>(stdout: string): T {
  const marker = '__RESULT__';
  const line = stdout.split(/\r?\n/).find((entry) => entry.startsWith(marker));
  if (line === undefined) {
    throw new assert.AssertionError({
      message: `Missing ${marker} payload in subprocess output:\n${stdout}`,
      operator: 'ok'
    });
  }
  return JSON.parse(line.slice(marker.length)) as T;
}

function runNodeScriptWithHome(homeDir: string, scriptBody: string, extraEnv: Record<string, string> = {}) {
  const res = spawnSync(process.execPath, ['-e', scriptBody], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120000,
    env: {
      ...process.env,
      HOME: homeDir,
      USERPROFILE: homeDir,
      KONOHA_DB_PATH: path.join(homeDir, '.konoha', 'konoha.db'),
      KONOHA_TEST_SANDBOX: '1',
      KONOHA_SEMANTIC_SEARCH: '0',
      KONOHA_SKIP_UV_INSTALL: '1',
      KONOHA_SKIP_RTK_INSTALL: '1',
      ...extraEnv
    }
  });
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}

function testPackageJsonIncludesLauncher(): void {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { files?: string[] };
  const filesList = Array.isArray(pkg.files) ? pkg.files : [];
  assert.ok(filesList.includes('src/file_tools_launcher.sh'), 'package.json files array must include src/file_tools_launcher.sh');
  assert.ok(fs.existsSync(path.join(ROOT, 'src', 'file_tools_launcher.sh')), 'src/file_tools_launcher.sh must exist in repository');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-launcher-check-'));
  try {
    const { checkAndRepairFile } = require(path.join(ROOT, 'dist', 'bin', 'commands', 'doctor_runtime.js')) as {
      checkAndRepairFile: (srcName: string, destPath: string, label: string, ctx: {
        record: (name: string, status: string, details: string) => void;
        incrementRepairs: () => void;
        markError: () => void;
      }, sourceDir?: string) => void;
    };

    const destOk = path.join(tmpDir, 'ok', 'file_tools_launcher.sh');
    const okRecords: Array<{ status: string; details: string }> = [];
    let okErrors = 0;
    checkAndRepairFile(
      'file_tools_launcher.sh', destOk, 'File Tools Launcher (file_tools_launcher.sh)',
      { record: (_n, status, details) => okRecords.push({ status, details }), incrementRepairs: () => {}, markError: () => { okErrors += 1; } },
      path.join(ROOT, 'src')
    );
    assert.strictEqual(okErrors, 0, 'checkAndRepairFile must succeed when src/file_tools_launcher.sh exists');
    assert.strictEqual(okRecords[0]?.status, 'REPAIRED');
    assert.ok(fs.existsSync(destOk));

    const emptyPkgSrc = path.join(tmpDir, 'missing-src');
    fs.mkdirSync(emptyPkgSrc, { recursive: true });
    const destFail = path.join(tmpDir, 'fail', 'file_tools_launcher.sh');
    const failRecords: Array<{ status: string; details: string }> = [];
    let failErrors = 0;
    checkAndRepairFile(
      'file_tools_launcher.sh', destFail, 'File Tools Launcher (file_tools_launcher.sh)',
      { record: (_n, status, details) => failRecords.push({ status, details }), incrementRepairs: () => {}, markError: () => { failErrors += 1; } },
      emptyPkgSrc
    );
    assert.strictEqual(failErrors, 1, 'missing launcher source must fail closed and mark error');
    assert.strictEqual(failRecords[0]?.status, 'FAILED');
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
  console.log('  ok   (a) package.json ships src/file_tools_launcher.sh and doctor_runtime verifies/fails closed');
}

function testMigrateCoversPiOpenCodeAndHooks(): void {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-mig-clients-'));
  try {
    const files: Array<[string, string]> = [
      [path.join(homeDir, '.pi', 'agent', 'mcp.json'), JSON.stringify({
        mcpServers: { konoha: { command: 'node', args: [path.join(homeDir, '.konoha', 'src', 'index.js')] } }
      })],
      [path.join(homeDir, '.opencode', 'config.json'), JSON.stringify({
        mcp: { konoha: { command: ['node', path.join(homeDir, '.konoha', 'src', 'file_tools_mcp.js')] } }
      })],
      [path.join(homeDir, '.gemini', 'config', 'hooks.json'), JSON.stringify({
        'konoha-prompt-hook': { PreInvocation: [{ type: 'command', command: `node "${path.join(homeDir, '.konoha', 'src', 'prompt_hook.js')}"` }] }
      })],
      [path.join(homeDir, '.cursor', 'hooks.json'), JSON.stringify({
        version: 1, hooks: { sessionStart: [{ command: `node "${path.join(homeDir, '.konoha', 'src', 'cursor_bootstrap.js')}"` }] }
      })],
      [path.join(homeDir, '.claude', 'settings.json'), JSON.stringify({
        hooks: { SessionStart: [{ hooks: [{ command: `node "${path.join(homeDir, '.konoha', 'bin', 'cli.js')}" status` }] }] }
      })]
    ];
    for (const [p, content] of files) {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content, 'utf8');
    }

    const res = runNodeScriptWithHome(homeDir, `
      const { migrateLegacyClientConfigPaths } = require(${JSON.stringify(path.join(ROOT, 'dist', 'bin', 'commands', 'doctor_clients.js'))});
      const first = migrateLegacyClientConfigPaths();
      const second = migrateLegacyClientConfigPaths();
      process.stdout.write(JSON.stringify({ first, second }));
    `);
    assert.strictEqual(res.status, 0, `migrateLegacyClientConfigPaths subprocess failed:\n${res.stderr}`);
    const parsed = JSON.parse(res.stdout) as {
      first: { migrated: string[]; errors: string[] };
      second: { migrated: string[]; errors: string[] };
    };
    assert.strictEqual(parsed.first.errors.length, 0);
    for (const [p] of files) assert.ok(parsed.first.migrated.includes(p), `expected ${p} to be migrated`);
    assert.deepStrictEqual(parsed.second.migrated, [], 'second pass must be idempotent');

    const hasDistSubpath = (filePath: string, ...segments: string[]): boolean => {
      const content = fs.readFileSync(filePath, 'utf8');
      const joined = path.join('.konoha', 'dist', ...segments);
      const jsonEscaped = JSON.stringify(joined).slice(1, -1);
      return content.includes(joined) || content.includes(jsonEscaped);
    };
    assert.ok(hasDistSubpath(files[0][0], 'src', 'file_tools_mcp.js'));
    assert.ok(hasDistSubpath(files[1][0], 'src', 'file_tools_mcp.js'));
    assert.ok(hasDistSubpath(files[2][0], 'src', 'prompt_hook.js'));
    assert.ok(hasDistSubpath(files[3][0], 'src', 'cursor_bootstrap.js'));
    assert.ok(hasDistSubpath(files[4][0], 'bin', 'cli.js'));
  } finally {
    rmSyncWithRetry(homeDir, { recursive: true, force: true });
  }
  console.log('  ok   (b) migrateLegacyClientConfigPaths covers Pi, OpenCode legacy, and hook configs');
}

function testUpgradeInvokesClientMigrationAndWorkspaceMirrors(): void {
  const { collectUpgradeChoices } = require(path.join(ROOT, 'dist', 'bin', 'lib', 'upgrade_prompts.js')) as {
    collectUpgradeChoices: (args: string[]) => Promise<{ injectConfigs: boolean; migrateClientPaths: boolean }>;
  };
  const upgradeSrc = fs.readFileSync(path.join(ROOT, 'bin', 'commands', 'upgrade.ts'), 'utf8');
  assert.ok(upgradeSrc.includes('syncMigratedClientPaths'), 'upgrade.ts must wire syncMigratedClientPaths');

  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-upg-sync-'));
  try {
    fs.mkdirSync(path.join(homeDir, '.konoha', 'bin', 'commands'), { recursive: true });
    fs.mkdirSync(path.join(homeDir, '.pi', 'agent'), { recursive: true });
    fs.mkdirSync(path.join(homeDir, '.opencode'), { recursive: true });
    fs.mkdirSync(path.join(homeDir, '.agents', 'skills'), { recursive: true });
    fs.writeFileSync(path.join(homeDir, '.konoha', 'bin', 'cli.js'), '// stale v2.2.25 cli.js shim\n', 'utf8');
    fs.writeFileSync(path.join(homeDir, '.konoha', 'bin', 'commands', 'stale_legacy.js'), '// stale command\n', 'utf8');
    fs.writeFileSync(
      path.join(homeDir, '.pi', 'agent', 'mcp.json'),
      JSON.stringify({ mcpServers: { konoha: { command: 'node', args: [path.join(homeDir, '.konoha', 'src', 'index.js')] } } }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(homeDir, '.opencode', 'config.json'),
      JSON.stringify({ mcp: { cli: { command: ['node', path.join(homeDir, '.konoha', 'bin', 'cli.js')] } } }),
      'utf8'
    );

    const res = runNodeScriptWithHome(homeDir, `
      (async () => {
        const { collectUpgradeChoices } = require(${JSON.stringify(path.join(ROOT, 'dist', 'bin', 'lib', 'upgrade_prompts.js'))});
        const choices = await collectUpgradeChoices(['--yes']);
        const { runForcedRuntimeSync } = require(${JSON.stringify(path.join(ROOT, 'dist', 'bin', 'lib', 'upgrade_verify.js'))});
        const syncResult = await runForcedRuntimeSync(${JSON.stringify(ROOT)}, undefined, { migrateClientPaths: choices.migrateClientPaths });
        process.stdout.write('\\n__RESULT__' + JSON.stringify({ choices, syncResult }) + '\\n');
      })().catch((err) => { console.error(err); process.exit(1); });
    `);
    assert.strictEqual(res.status, 0, `runForcedRuntimeSync failed:\n${res.stderr}\n${res.stdout}`);
    const out = parseResultMarker<{
      choices: { injectConfigs: boolean; migrateClientPaths: boolean };
      syncResult: { ok: boolean; migratedConfigs?: string[]; migrationErrors?: string[] };
    }>(res.stdout);
    assert.strictEqual(out.choices.injectConfigs, false, 'injectConfigs must remain false for unsolicited clients');
    assert.strictEqual(out.choices.migrateClientPaths, true, 'migrateClientPaths must default to true');
    assert.strictEqual(out.syncResult.ok, true, `runForcedRuntimeSync expected ok=true, got ${JSON.stringify(out.syncResult)}`);
    assert.ok(out.syncResult.migratedConfigs?.includes(path.join(homeDir, '.pi', 'agent', 'mcp.json')));
    assert.ok(out.syncResult.migratedConfigs?.includes(path.join(homeDir, '.opencode', 'config.json')));
    assert.ok(!fs.existsSync(path.join(homeDir, '.konoha', 'bin')), 'legacy ~/.konoha/bin/ mirror must be removed');
    assert.ok(!fs.existsSync(path.join(homeDir, '.konoha', 'src')), 'legacy ~/.konoha/src/ mirror must be removed');
    assert.ok(fs.existsSync(path.join(homeDir, '.konoha', 'dist', 'bin', 'cli.js')), 'compiled ~/.konoha/dist/bin/cli.js must be installed');
    const rootKonohaEntries = fs.readdirSync(path.join(homeDir, '.konoha'), { withFileTypes: true });
    assert.deepStrictEqual(rootKonohaEntries.filter((e) => e.name.endsWith('.js')).map((e) => e.name), [], '~/.konoha/ root must contain zero .js files');
    assert.deepStrictEqual(rootKonohaEntries.filter((e) => e.isSymbolicLink() && e.name !== 'node_modules').map((e) => e.name), [], '~/.konoha/ root must contain zero runtime mirror symlinks');
    for (const relPkg of [
      path.join('packages', 'contracts', 'src', 'index.ts'),
      path.join('packages', 'primitives', 'dist', 'index.js'),
      path.join('packages', 'kernel', 'dist', 'index.js'),
      path.join('packages', 'domain', 'dist', 'index.js'),
      path.join('packages', 'adapters', 'dist', 'index.js'),
      path.join('apps', 'mcp-server', 'dist', 'index.js'),
      path.join('apps', 'cli', 'dist', 'index.js')
    ]) {
      assert.ok(fs.existsSync(path.join(homeDir, '.konoha', relPkg)), `runtime mirror must copy workspace entry: ${relPkg}`);
    }
    const { buildShimContents } = require(path.join(ROOT, 'dist', 'bin', 'lib', 'runtime_shims.js')) as {
      buildShimContents: (src: string, pkg: string, nodeCmd: string) => Record<string, string>;
    };
    const shims = buildShimContents(
      path.join(homeDir, '.konoha', 'dist', 'bin', 'cli.js'),
      path.join(ROOT, 'dist', 'bin', 'cli.js'),
      process.execPath
    );
    assert.ok(shims.konoha.includes(path.join('.konoha', 'dist', 'bin', 'cli.js').replace(/\\/g, '/')));
  } finally {
    rmSyncWithRetry(homeDir, { recursive: true, force: true });
  }
  assert.strictEqual(typeof collectUpgradeChoices, 'function');
  console.log('  ok   (c) upgrade sync migrates client configs, mirrors workspaces, and replaces stale shim');
}

function testLegacyV1V2PersonaMemoriesMigration(): void {
  const SqliteDriver = require(path.join(ROOT, 'packages', 'kernel', 'dist', 'sqlite_driver.js'));
  const { setupSchema, validateCanonicalSchema, CURRENT_SCHEMA_VERSION } = require(
    path.join(ROOT, 'packages', 'kernel', 'dist', 'db_schema.js')
  );
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-v1-mem-'));
  try {
    const v1Path = path.join(tmpDir, 'legacy_v1.db');
    const v1Conn = new SqliteDriver(v1Path);
    v1Conn.exec(`
      CREATE TABLE persona_memories (
        id TEXT PRIMARY KEY, agent_name TEXT NOT NULL, memory_type TEXT NOT NULL,
        title TEXT NOT NULL, content TEXT NOT NULL, tags TEXT, importance INTEGER DEFAULT 1,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      INSERT INTO persona_memories (id, agent_name, memory_type, title, content, tags, importance, created_at, updated_at)
      VALUES ('v1_m1', 'anbu', 'fact', 'Legacy rule', 'No project_hash or session_id yet', 'tag1', 2, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
    `);
    setupSchema(v1Conn);
    const v1Row = v1Conn.prepare('SELECT id, project_hash, session_id, title FROM persona_memories WHERE id = ?').get('v1_m1') as Record<string, unknown>;
    assert.strictEqual(v1Row.project_hash, null);
    assert.strictEqual(v1Row.session_id, '');
    assert.strictEqual(v1Row.title, 'Legacy rule');
    assert.strictEqual(v1Conn.prepare('PRAGMA user_version').get().user_version, CURRENT_SCHEMA_VERSION);
    assert.deepStrictEqual(validateCanonicalSchema(v1Conn), { valid: true, errors: [] });
    assert.ok((v1Conn.prepare('PRAGMA foreign_key_list(persona_memories)').all() as Array<{ table: string }>).some((fk) => fk.table === 'projects'));
    v1Conn.close();

    const v2Path = path.join(tmpDir, 'legacy_v2.db');
    const v2Conn = new SqliteDriver(v2Path);
    v2Conn.exec(`
      CREATE TABLE projects (
        project_hash TEXT PRIMARY KEY, project_path TEXT NOT NULL, project_name TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      INSERT INTO projects (project_hash, project_path, project_name, created_at, updated_at)
      VALUES ('proj_ok', '/tmp/proj', 'proj', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
      CREATE TABLE persona_memories (
        id TEXT PRIMARY KEY, project_hash TEXT DEFAULT '', agent_name TEXT NOT NULL,
        memory_type TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      INSERT INTO persona_memories VALUES ('v2_valid', 'proj_ok', 'anbu', 'fact', 'Valid', 'Keep', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
      INSERT INTO persona_memories VALUES ('v2_empty', '', 'anbu', 'fact', 'EmptyProj', 'Normalize null', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
      INSERT INTO persona_memories VALUES ('v2_orphan', 'proj_missing', 'anbu', 'fact', 'Orphan', 'Prune', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
    `);
    setupSchema(v2Conn);
    assert.strictEqual(v2Conn.prepare('SELECT project_hash FROM persona_memories WHERE id = ?').get('v2_valid').project_hash, 'proj_ok');
    assert.strictEqual(v2Conn.prepare('SELECT project_hash FROM persona_memories WHERE id = ?').get('v2_empty').project_hash, null);
    assert.strictEqual(v2Conn.prepare('SELECT id FROM persona_memories WHERE id = ?').get('v2_orphan'), undefined);
    assert.deepStrictEqual(v2Conn.prepare('PRAGMA foreign_key_check').all(), []);
    assert.deepStrictEqual(validateCanonicalSchema(v2Conn), { valid: true, errors: [] });
    v2Conn.close();

    const badPath = path.join(tmpDir, 'bad_mem.db');
    const badConn = new SqliteDriver(badPath);
    badConn.exec('CREATE TABLE persona_memories (id TEXT PRIMARY KEY, title TEXT NOT NULL);');
    assert.throws(() => setupSchema(badConn), /PERSONA_MEMORIES_FK_MIGRATION_FAILED/);
    badConn.close();
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
  console.log('  ok   (d) legacy v1/v2 persona_memories DBs migrate cleanly and malformed tables fail closed');
}

function testInitAutoSetupMarkerParity(): void {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-init-parity-'));
  try {
    const cliDist = path.join(ROOT, 'dist', 'bin', 'cli.js');
    const initRes = spawnSync(process.execPath, [cliDist, 'init', '--yes', '--no-embed'], {
      cwd: homeDir,
      encoding: 'utf8',
      timeout: 120000,
      env: {
        ...process.env,
        HOME: homeDir,
        USERPROFILE: homeDir,
        KONOHA_DB_PATH: path.join(homeDir, '.konoha', 'konoha.db'),
        KONOHA_TEST_SANDBOX: '1',
        KONOHA_SKIP_UV_INSTALL: '1',
        KONOHA_SKIP_RTK_INSTALL: '1'
      }
    });
    assert.strictEqual(initRes.status, 0, `init --yes --no-embed failed:\n${initRes.stderr}\n${initRes.stdout}`);

    const doneMarker = path.join(homeDir, '.konoha', '.autosetup-done');
    const stateFile = path.join(homeDir, '.konoha', '.auto_setup_state.json');
    assert.ok(fs.existsSync(doneMarker), '.autosetup-done marker must be written by konoha init');
    assert.ok(fs.existsSync(stateFile), '.auto_setup_state.json marker must be written by konoha init');

    const pkgVer = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
    const stateJson = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as { version?: string; agentsMtime?: number };
    assert.strictEqual(stateJson.version, pkgVer);
    assert.strictEqual(typeof stateJson.agentsMtime, 'number');

    const checkRes = runNodeScriptWithHome(homeDir, `
      const path = require('node:path');
      const { checkAutoSetupNeeded } = require(${JSON.stringify(path.join(ROOT, 'dist', 'bin', 'lib', 'runtime_lifecycle.js'))});
      const home = process.env.HOME || process.env.USERPROFILE;
      const statePath = path.join(home, '.konoha', '.auto_setup_state.json');
      const agentsYaml = path.join(home, '.agents', 'agents.yaml');
      const same = checkAutoSetupNeeded(false, statePath, ${JSON.stringify(pkgVer)}, agentsYaml);
      const changed = checkAutoSetupNeeded(false, statePath, '9.9.9', agentsYaml);
      process.stdout.write(JSON.stringify({ same, changed }));
    `);
    assert.strictEqual(checkRes.status, 0, `checkAutoSetupNeeded check failed:\n${checkRes.stderr}`);
    const checked = JSON.parse(checkRes.stdout) as {
      same: { needed: boolean; versionChanged: boolean };
      changed: { needed: boolean; versionChanged: boolean };
    };
    assert.deepStrictEqual(checked.same, { needed: false, versionChanged: false }, 'doctor after init must skip redundant auto-setup');
    assert.deepStrictEqual(checked.changed, { needed: true, versionChanged: true }, 'version mismatch must invalidate auto-setup state');
  } finally {
    rmSyncWithRetry(homeDir, { recursive: true, force: true });
  }
  console.log('  ok   (e) init writes both auto-setup markers cleanly and avoids redundant doctor backfill');
}

function testAdvisorMonitorFallbackPath(): void {
  const src = fs.readFileSync(
    path.join(ROOT, 'packages', 'domain', 'src', 'workflow', 'kage-reviewer', 'advisor_monitor.ts'),
    'utf8'
  );
  assert.ok(
    !/resolveDomainRepoRoot\(\),\s*'src'/.test(src) && !/repoRoot,\s*'src'/.test(src),
    'must not reference deleted src/*.js fallback directly under repoRoot'
  );
  assert.ok(src.includes("'dist', 'workflow', 'kage-reviewer', 'structured_judgment.js'"), 'must reference compiled dist output');
  for (const relCandidate of [
    path.join('packages', 'domain', 'dist', 'workflow', 'kage-reviewer', 'structured_judgment.js'),
    path.join('dist', 'src', 'workflow', 'kage-reviewer', 'structured_judgment.js')
  ]) {
    const absCandidate = path.join(ROOT, relCandidate);
    assert.ok(fs.existsSync(absCandidate), `compiled fallback candidate must exist: ${relCandidate}`);
    const loaded = require(absCandidate) as { judgeDrift?: unknown };
    assert.strictEqual(typeof loaded.judgeDrift, 'function', `${relCandidate} must export judgeDrift`);
  }
  console.log('  ok   advisor_monitor fallback references compiled dist outputs cleanly');
}

function testAlreadyCurrentUpgradeShortCircuit(): void {
  const { isAlreadyCurrentRegistryRelease } = require(path.join(ROOT, 'dist', 'bin', 'lib', 'upgrade_verify.js')) as {
    isAlreadyCurrentRegistryRelease: (input: {
      hasOverride: boolean; forceReinstall: boolean; latestKnown: boolean;
      latestVer: string | null; cleanTarget: string; installedSource: string | null; installedVersion: string | null;
    }) => boolean;
  };
  const cases: Array<[Parameters<typeof isAlreadyCurrentRegistryRelease>[0], boolean, string]> = [
    [{ hasOverride: false, forceReinstall: false, latestKnown: true, latestVer: '2.2.25', cleanTarget: '2.2.26', installedSource: 'installed', installedVersion: '2.2.26' }, true, 'pre-publish 2.2.26 with published latest 2.2.25 must skip redundant npm install'],
    [{ hasOverride: false, forceReinstall: false, latestKnown: true, latestVer: '2.2.26', cleanTarget: '2.2.26', installedSource: 'installed', installedVersion: '2.2.26' }, true, 'matching published version 2.2.26 must skip redundant npm install unless forced'],
    [{ hasOverride: false, forceReinstall: true, latestKnown: true, latestVer: '2.2.26', cleanTarget: '2.2.26', installedSource: 'installed', installedVersion: '2.2.26' }, false, '--force must never skip package installation'],
    [{ hasOverride: true, forceReinstall: false, latestKnown: true, latestVer: '2.2.26', cleanTarget: '2.2.26', installedSource: 'installed', installedVersion: '2.2.26' }, false, 'KONOHA_UPGRADE_TARGET tarball override must never skip package installation'],
    [{ hasOverride: false, forceReinstall: false, latestKnown: false, latestVer: null, cleanTarget: '2.2.26', installedSource: 'installed', installedVersion: '2.2.26' }, false, 'failed/offline registry lookup must not falsely claim the package is up to date'],
    [{ hasOverride: false, forceReinstall: false, latestKnown: true, latestVer: '2.2.27', cleanTarget: '2.2.27', installedSource: 'installed', installedVersion: '2.2.26' }, false, 'newer available release (2.2.27 > 2.2.26) must install the update'],
    [{ hasOverride: false, forceReinstall: false, latestKnown: true, latestVer: '2.2.26', cleanTarget: '2.2.26', installedSource: 'unverified', installedVersion: null }, false, 'unverified/missing global package must fail closed instead of skipping install']
  ];
  for (const [input, expected, msg] of cases) {
    assert.strictEqual(isAlreadyCurrentRegistryRelease(input), expected, msg);
  }
  const upgradeSrc = fs.readFileSync(path.join(ROOT, 'bin', 'commands', 'upgrade.ts'), 'utf8');
  assert.ok(
    upgradeSrc.includes('isAlreadyCurrentRegistryRelease') && upgradeSrc.includes("args.includes('--force')"),
    'upgrade.ts must wire isAlreadyCurrentRegistryRelease and --force detection'
  );
  console.log('  ok   already-current registry upgrade skips redundant install and fails closed on force/override/offline/stale');
}

function testDirectV25TransitionBridgeAndShimShadowing(): void {
  const { PACK_BRIDGE_MARKER, buildV25BridgeScriptSource, preparePackBridge, cleanupPackBridge } = require(
    path.join(ROOT, 'scripts', 'pack_v25_bridge.ts')
  ) as {
    PACK_BRIDGE_MARKER: string;
    buildV25BridgeScriptSource: () => string;
    preparePackBridge: (repoRoot: string) => string;
    cleanupPackBridge: (repoRoot: string) => boolean;
  };
  const { updateExistingShim, buildShimContents, getCandidateShimDirs } = require(
    path.join(ROOT, 'dist', 'bin', 'lib', 'runtime_shims.js')
  ) as typeof import('../../bin/lib/runtime_shims.js');

  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_v25_bridge_repo_'));
  const mockHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_v25_bridge_home_'));
  try {
    const prepared = preparePackBridge(tmpRepo);
    assert.ok(fs.existsSync(prepared) && fs.readFileSync(prepared, 'utf8').includes(PACK_BRIDGE_MARKER));
    assert.strictEqual(cleanupPackBridge(tmpRepo), true);
    assert.strictEqual(fs.existsSync(prepared), false);
    fs.mkdirSync(path.dirname(prepared), { recursive: true });
    fs.writeFileSync(prepared, '// custom user script\n', 'utf8');
    assert.strictEqual(cleanupPackBridge(tmpRepo), false, 'cleanup must never delete non-bridge scripts');

    const isolatedBridgeDir = path.join(tmpRepo, 'empty-pkg', 'bin');
    fs.mkdirSync(isolatedBridgeDir, { recursive: true });
    const orphanBridge = path.join(isolatedBridgeDir, 'cli.js');
    fs.writeFileSync(orphanBridge, buildV25BridgeScriptSource(), 'utf8');
    const stubBin = path.join(tmpRepo, 'empty-bin');
    fs.mkdirSync(stubBin, { recursive: true });
    writeFakeCli(stubBin, 'npm', { exitCode: 1 });
    writeFakeCli(stubBin, 'pnpm', { exitCode: 1 });
    const sandboxHome = path.join(tmpRepo, 'nohome');
    const failProbe = spawnSync(process.execPath, [orphanBridge, '--version'], {
      cwd: tmpRepo,
      encoding: 'utf8',
      timeout: 15000,
      env: {
        HOME: sandboxHome,
        USERPROFILE: sandboxHome,
        APPDATA: path.join(sandboxHome, 'AppData', 'Roaming'),
        LOCALAPPDATA: path.join(sandboxHome, 'AppData', 'Local'),
        PNPM_HOME: path.join(sandboxHome, 'pnpm'),
        PATH: stubBin,
        KONOHA_UPGRADE_SOURCE_ROOT: '',
        KONOHA_PACK_BRIDGE_SOURCE_ROOT: '',
        NPM_CONFIG_PREFIX: ''
      }
    });
    const hostModules = path.resolve(process.execPath, '..', process.platform === 'win32' ? 'node_modules' : path.join('..', 'lib', 'node_modules'));
    const hostGlobalDist = ['konoha-mcp', 'konoha'].some((pkg) => fs.existsSync(path.join(hostModules, pkg, 'dist', 'bin', 'cli.js')));
    if (hostGlobalDist) {
      console.log('  skip   bridge fail-closed probe: host has a global Konoha beside node');
    } else {
      assert.notStrictEqual(failProbe.status, 0, 'bridge without dist/bin/cli.js must fail closed');
      assert.ok(failProbe.stderr.includes('Cannot locate Konoha dist/bin/cli.js'));
    }

    const runtimeDir = path.join(mockHome, '.konoha');
    fs.mkdirSync(path.join(runtimeDir, 'bin', 'commands'), { recursive: true });
    const homeBridge = path.join(runtimeDir, 'bin', 'cli.js');
    fs.writeFileSync(homeBridge, buildV25BridgeScriptSource(), 'utf8');
    fs.writeFileSync(path.join(runtimeDir, 'bin', 'commands', 'stale_v25_only.js'), '// stale\n');
    const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { version: string };
    fs.writeFileSync(path.join(runtimeDir, 'package.json'), JSON.stringify({ name: 'konoha-mcp', version: rootPkg.version }));

    const piMcp = path.join(mockHome, '.pi', 'agent', 'mcp.json');
    const opencodeCfg = path.join(mockHome, '.opencode', 'config.json');
    fs.mkdirSync(path.dirname(piMcp), { recursive: true });
    fs.mkdirSync(path.dirname(opencodeCfg), { recursive: true });
    fs.writeFileSync(piMcp, JSON.stringify({ mcpServers: { konoha: { command: 'node', args: [`${runtimeDir}/src/index.js`] } } }));
    fs.writeFileSync(opencodeCfg, JSON.stringify({ mcp: { konoha: { command: ['node', `${runtimeDir}/bin/cli.js`] } } }));

    const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (p: string) => { exec: (s: string) => void; prepare: (s: string) => { run: (...a: unknown[]) => void; get: (...a: unknown[]) => Record<string, unknown> }; close: () => void } };
    const dbPath = path.join(runtimeDir, 'konoha.db');
    const db = new DatabaseSync(dbPath);
    db.exec('PRAGMA foreign_keys=OFF; CREATE TABLE persona_memories (id TEXT PRIMARY KEY, agent_name TEXT NOT NULL, memory_type TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, tags TEXT, importance INTEGER DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL); PRAGMA user_version = 1;');
    db.prepare('INSERT INTO persona_memories (id, agent_name, memory_type, title, content, tags, importance, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('upgtst25', 'anbu', 'fact', 'v25 Seed', 'survives', 'qa', 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
    db.close();

    const verRes = spawnSync(process.execPath, [homeBridge, '--version'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 60000,
      env: {
        ...process.env,
        HOME: mockHome,
        USERPROFILE: mockHome,
        KONOHA_DB_PATH: dbPath,
        KONOHA_TEST_SANDBOX: '1',
        KONOHA_SEMANTIC_SEARCH: '0',
        KONOHA_SKIP_UV_INSTALL: '1',
        KONOHA_SKIP_RTK_INSTALL: '1',
        KONOHA_UPGRADE_SOURCE_ROOT: ROOT
      }
    });
    assert.strictEqual(verRes.status, 0, `bridge transition failed:\n${verRes.stderr}\n${verRes.stdout}`);
    assert.ok(verRes.stdout.includes('Current Version:'), `stdout missing Current Version:\n${verRes.stdout}`);
    assert.ok(!verRes.stdout.includes('Web UI application installed'), 'stdout must stay clean on --version');
    assert.ok(fs.existsSync(path.join(runtimeDir, 'dist', 'bin', 'cli.js')), 'dist/bin/cli.js must be synced');
    assert.ok(fs.existsSync(path.join(runtimeDir, 'packages', 'kernel', 'dist', 'index.js')), 'workspace mirrors must be synced');
    assert.strictEqual(fs.existsSync(path.join(runtimeDir, 'bin', 'commands', 'stale_v25_only.js')), false, 'stale v25 files must be pruned');
    const norm = (s: string) => s.replace(/\\\\/g, '/').replace(/\\/g, '/');
    assert.ok(norm(fs.readFileSync(piMcp, 'utf8')).includes('/.konoha/dist/src/'), 'Pi MCP config must migrate during transition');
    assert.ok(norm(fs.readFileSync(opencodeCfg, 'utf8')).includes('/.konoha/dist/bin/cli.js'), 'OpenCode config must migrate during transition');
    assert.ok(fs.existsSync(path.join(runtimeDir, '.autosetup-done')), '.autosetup-done must be written during transition');

    const dbAfter = new DatabaseSync(dbPath);
    const uv = dbAfter.prepare('PRAGMA user_version').get();
    const row = dbAfter.prepare('SELECT id, project_hash, session_id FROM persona_memories WHERE id = ?').get('upgtst25');
    dbAfter.close();
    assert.strictEqual(uv.user_version, 11);
    assert.strictEqual(row.id, 'upgtst25');

    const localBin = path.join(mockHome, '.local', 'bin');
    fs.mkdirSync(localBin, { recursive: true });
    const shadowShim = path.join(localBin, process.platform === 'win32' ? 'konoha.cmd' : 'konoha');
    if (process.platform === 'win32') {
      fs.writeFileSync(shadowShim, `@echo off\r\n"${process.execPath}" "${path.join(runtimeDir, 'bin', 'cli.js')}" %*\r\n`);
    } else {
      fs.symlinkSync('/nonexistent/v25/bin/cli.js', shadowShim);
    }
    const prevPath = process.env.PATH;
    try {
      process.env.PATH = `${localBin}${path.delimiter}${prevPath || ''}`;
      assert.ok(getCandidateShimDirs(process.platform === 'win32', mockHome).has(localBin), '~/.local/bin with dangling/shadow shim must be discovered');
    } finally {
      process.env.PATH = prevPath;
    }
    const distCli = path.join(runtimeDir, 'dist', 'bin', 'cli.js');
    const pkgCli = path.join(ROOT, 'dist', 'bin', 'cli.js');
    const report = { updated: [], created: [], ok: [], failed: [], sourceCli: distCli };
    const contents = buildShimContents(distCli, pkgCli, process.execPath);
    updateExistingShim(shadowShim, contents[path.basename(shadowShim)], { mode: 0o755, isWin: process.platform === 'win32', sourceCli: distCli }, report);
    const expectedShimCli = process.platform === 'win32' ? distCli : distCli.replace(/\\/g, '/');
    assert.ok(fs.readFileSync(shadowShim, 'utf8').includes(expectedShimCli), 'shadow shim must be repaired to dist/bin/cli.js');
  } finally {
    rmSyncWithRetry(tmpRepo, { recursive: true, force: true });
    rmSyncWithRetry(mockHome, { recursive: true, force: true });
  }
  console.log('  ok   v2.2.25 pack bridge transition, runtime/DB sync, and ~/.local/bin shim repair verified');
}

function testWindowsSpacePathShimsAndTornRecovery(): void {
  const {
    buildShimContents,
    getCandidateShimDirs,
    buildWinCmdInvocation,
    hasTornLegacyRuntime
  } = require(path.join(ROOT, 'dist', 'bin', 'lib', 'runtime_shims.js')) as typeof import('../../bin/lib/runtime_shims.js');

  const winSrc = 'C:\\Users\\Abdul Lathif\\.konoha\\dist\\bin\\cli.js';
  const winPkg = 'C:\\Users\\Abdul Lathif\\AppData\\Roaming\\npm\\node_modules\\konoha-mcp\\dist\\bin\\cli.js';
  const winNode = 'C:\\Program Files\\nodejs\\node.exe';
  const shims = buildShimContents(winSrc, winPkg, winNode);

  assert.ok(shims['konoha.cmd'].includes(`if exist "${winSrc}"`), 'konoha.cmd must use Windows backslashes for dist entry');
  assert.ok(shims['konoha.cmd'].includes(`else if exist "${winPkg}"`), 'konoha.cmd must use Windows backslashes for pkg fallback');
  assert.strictEqual(shims['konoha.cmd'].split(winNode).length - 1, 2, 'konoha.cmd else branch must not execute missing cli.js');
  assert.ok(shims['konoha.cmd'].includes('exit /b 1') && shims['konoha.cmd'].includes('1>&2'), 'konoha.cmd missing-entry else branch must report error and exit 1');
  assert.ok(shims['konoha.ps1'].includes(`Test-Path "${winSrc}"`), 'konoha.ps1 must use Windows backslashes');
  assert.strictEqual(shims['konoha.ps1'].split(winNode).length - 1, 2, 'konoha.ps1 else branch must not execute missing cli.js');
  assert.ok(shims['konoha.ps1'].includes('Write-Error') && shims['konoha.ps1'].includes('exit 1'));
  assert.ok(shims.konoha.includes('C:/Users/Abdul Lathif/.konoha/dist/bin/cli.js'), 'POSIX konoha wrapper must retain forward slashes');
  assert.strictEqual(shims.konoha.split('exec ').length - 1, 2, 'POSIX konoha else branch must fail clearly instead of executing missing cli.js');
  assert.strictEqual(
    buildWinCmdInvocation('C:\\Users\\Abdul Lathif\\npm\\pnpm.cmd', [
      'add',
      '--global',
      'github:andycungkrinx91/konoha#v2.2.27',
      'konoha-mcp@2.2.27',
      'C:\\Users\\Abdul Lathif\\konoha mcp_v2.tgz'
    ]),
    '""C:\\Users\\Abdul Lathif\\npm\\pnpm.cmd" "add" "--global" "github:andycungkrinx91/konoha#v2.2.27" "konoha-mcp@2.2.27" "C:\\Users\\Abdul Lathif\\konoha mcp_v2.tgz""'
  );
  for (const unsafeTok of ['bad"quote', 'x & calc', '%APPDATA%', 'a|b', 'a<b', 'a>b', 'a^b', 'a\nb', 'a\rb', 'a\0b']) {
    assert.throws(
      () => buildWinCmdInvocation('npm.cmd', [unsafeTok]),
      /Unsafe Windows cmd\.exe token/,
      `buildWinCmdInvocation must reject unsafe token: ${JSON.stringify(unsafeTok)}`
    );
  }

  const tmpWin = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_win_abdul_'));
  const savedEnv = { APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA, PNPM_HOME: process.env.PNPM_HOME, PATH: process.env.PATH };
  try {
    const fakeHome = path.join(tmpWin, 'Abdul Lathif');
    const appData = path.join(fakeHome, 'AppData', 'Roaming');
    const localAppData = path.join(fakeHome, 'AppData', 'Local');
    const pnpmHome = path.join(tmpWin, 'Abdul Lathif pnpm');
    const psOnlyDir = path.join(tmpWin, 'ps1 only dir');
    const shOnlyDir = path.join(tmpWin, 'sh only dir');
    fs.mkdirSync(psOnlyDir, { recursive: true });
    fs.mkdirSync(shOnlyDir, { recursive: true });
    fs.writeFileSync(path.join(psOnlyDir, 'konoha.ps1'), 'Write-Output "old"\n', 'utf8');
    fs.writeFileSync(path.join(shOnlyDir, 'konoha'), '#!/bin/sh\necho old\n', 'utf8');

    process.env.APPDATA = appData;
    process.env.LOCALAPPDATA = localAppData;
    process.env.PNPM_HOME = pnpmHome;
    process.env.PATH = `${psOnlyDir}${path.delimiter}"${shOnlyDir}"${path.delimiter}${savedEnv.PATH || ''}`;

    const dirs = getCandidateShimDirs(true, fakeHome);
    for (const expected of [path.join(appData, 'npm'), path.join(localAppData, 'npm'), path.join(localAppData, 'pnpm'), pnpmHome, path.dirname(process.execPath), psOnlyDir, shOnlyDir]) {
      assert.ok(dirs.has(expected), `Windows shim candidate dirs missing: ${expected}`);
    }

    assert.strictEqual(hasTornLegacyRuntime(path.join(tmpWin, 'missing-konoha')), false);
    const emptyKonoha = path.join(tmpWin, 'empty-konoha');
    fs.mkdirSync(emptyKonoha, { recursive: true });
    assert.strictEqual(hasTornLegacyRuntime(emptyKonoha), false);

    const cleanKonoha = path.join(tmpWin, 'clean-konoha');
    fs.mkdirSync(path.join(cleanKonoha, 'dist', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(cleanKonoha, 'dist', 'bin', 'cli.js'), '// ok\n', 'utf8');
    assert.strictEqual(hasTornLegacyRuntime(cleanKonoha), false);

    const legacyBinKonoha = path.join(tmpWin, 'legacy-bin-konoha');
    fs.mkdirSync(path.join(legacyBinKonoha, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(legacyBinKonoha, 'bin', 'cli.js'), '// stale\n', 'utf8');
    assert.strictEqual(hasTornLegacyRuntime(legacyBinKonoha), true);

    const deletedMarkerTorn = path.join(tmpWin, 'deleted-marker-torn');
    fs.mkdirSync(deletedMarkerTorn, { recursive: true });
    fs.writeFileSync(path.join(deletedMarkerTorn, 'package.json'), '{"version":"2.2.25"}\n', 'utf8');
    assert.strictEqual(hasTornLegacyRuntime(deletedMarkerTorn), true);
  } finally {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSyncWithRetry(tmpWin, { recursive: true, force: true });
  }
  console.log('  ok   Windows spaced-path shims, candidate dir discovery, cmd.exe quoting, and torn runtime detection verified');
}

function runUpgradeMigrationRemediationCases(): void {
  testPackageJsonIncludesLauncher();
  testMigrateCoversPiOpenCodeAndHooks();
  testUpgradeInvokesClientMigrationAndWorkspaceMirrors();
  testLegacyV1V2PersonaMemoriesMigration();
  testInitAutoSetupMarkerParity();
  testAdvisorMonitorFallbackPath();
  testAlreadyCurrentUpgradeShortCircuit();
  testDirectV25TransitionBridgeAndShimShadowing();
  testWindowsSpacePathShimsAndTornRecovery();
}

module.exports = { runUpgradeMigrationRemediationCases };
