'use strict';

/**
 * Merged Cluster 4 suite: PATH upgrade version verification, install layout
 * integrity & mirror cleanup, install lifecycle & DB schema preservation,
 * and client config preservation checks.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { isolateHome } = require('./helpers/isolate_home.ts');
const { assertSandbox } = require('./helpers/sandbox_guard.ts');
const { writeFakeCli } = require('./helpers/fake_cli.ts');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');

function withEnv(vars: Record<string, string | undefined>, fn: () => unknown): unknown {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function plantVersionShim(dir: string, version: string): string {
  return writeFakeCli(dir, 'konoha', { stdout: `Current Version: ${version}` });
}

function runUpgradeVersionVerification(): void {
  console.log('\n=== 1. Upgrade Version PATH Verification ===');
  const {
    resolvePathKonoha,
    readPathKonohaVersion,
    assertPathVersionMatches
  } = require('../dist/bin/lib/upgrade_verify');

  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_vv_a_'));
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_vv_b_'));
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_vv_e_'));
  try {
    const first = plantVersionShim(a, '2.2.17');
    plantVersionShim(b, '2.2.20');

    withEnv({ PATH: [a, b].join(path.delimiter) }, () => {
      assert.strictEqual(resolvePathKonoha(), first);
      const probe = readPathKonohaVersion();
      assert.strictEqual(probe.version, '2.2.17');
      assert.strictEqual(probe.path, first);
    });
    console.log('  resolves first match on PATH');

    withEnv({ PATH: [b, a].join(path.delimiter) }, () => {
      assert.strictEqual(readPathKonohaVersion().version, '2.2.20');
    });
    console.log('  honours PATH ordering');

    withEnv({ PATH: [a, b].join(path.delimiter) }, () => {
      let exitCode = 0;
      let stdoutBuf = '';
      const realExit = process.exit;
      const realWrite = process.stdout.write;
      process.exit = ((code?: number) => {
        exitCode = Number(code ?? 0);
        throw new Error('__exit__');
      }) as typeof process.exit;
      process.stdout.write = ((chunk: string | Uint8Array) => {
        stdoutBuf += String(chunk);
        return true;
      }) as typeof process.stdout.write;
      try {
        assertPathVersionMatches('2.2.20', '2.2.20');
        assert.fail('verification accepted a stale PATH');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        assert.strictEqual(msg, '__exit__', `unexpected error: ${msg}`);
      } finally {
        process.exit = realExit;
        process.stdout.write = realWrite;
      }
      assert.strictEqual(exitCode, 1, 'stale PATH must exit non-zero');
      const plain = stdoutBuf.replace(/\x1b\[[0-9;]*m/g, '');
      assert.ok(plain.includes("Upgrade verification failed: PATH 'konoha' reports v2.2.17"), `must name the failure: ${plain}`);
      assert.ok(plain.includes('reports v2.2.17'), 'must report the version PATH showed');
      assert.ok(plain.includes('npm install -g konoha-mcp@2.2.20'), 'must give the recovery command');
    });
    console.log('  stale PATH exits 1 with recovery instructions');

    withEnv({ PATH: [b, a].join(path.delimiter) }, () => {
      const probe = assertPathVersionMatches('2.2.20', '2.2.20');
      assert.strictEqual(probe.version, '2.2.20');
    });
    console.log('  matching PATH passes');

    withEnv({ PATH: empty }, () => {
      const probe = readPathKonohaVersion();
      assert.strictEqual(probe.path, null);
      assert.match(probe.error, /no konoha executable on PATH/);
    });
    console.log('  empty PATH yields a null probe with an error');

    const muteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_vv_m_'));
    try {
      writeFakeCli(muteDir, 'konoha', { stdout: 'Update available! Latest: 9.9.9' });
      withEnv({ PATH: muteDir }, () => {
        const probe = readPathKonohaVersion();
        assert.strictEqual(probe.version, null, 'must not read the registry version as the local one');
        assert.match(probe.error, /Current Version/);
      });
    } finally {
      rmSyncWithRetry(muteDir, { recursive: true, force: true });
    }
    console.log('  unlabelled output is rejected, not guessed');

    const pkgRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_vv_pkg_'));
    try {
      fs.mkdirSync(path.join(pkgRoot, 'dist', 'bin'), { recursive: true });
      fs.writeFileSync(path.join(pkgRoot, 'package.json'), JSON.stringify({ name: 'konoha-mcp', version: '2.2.20' }));
      fs.writeFileSync(path.join(pkgRoot, 'dist', 'bin', 'cli.js'), [
        "process.stdout.write('  Update available! Latest: 2.2.22\\n');",
        "process.stdout.write('  Current Version:  2.2.20\\n');"
      ].join('\n'));
      const { readInstalledVersion } = require('../dist/bin/commands/upgrade');
      const installed = readInstalledVersion(pkgRoot);
      assert.strictEqual(installed.source, 'installed');
      assert.strictEqual(installed.version, '2.2.20',
        'must read the Current Version line, not the registry version printed above it');
      assert.notStrictEqual(installed.version, '2.2.22', 'the target must not be inferred from the banner');
    } finally {
      rmSyncWithRetry(pkgRoot, { recursive: true, force: true });
    }
    console.log('  installed version comes from the labelled line, not the registry hint');
  } finally {
    for (const dir of [a, b, empty]) rmSyncWithRetry(dir, { recursive: true, force: true });
  }
}

function runInstallLayoutIntegrity(konohaDir: string): void {
  console.log('\n=== 2. Install Layout Integrity & Mirror Cleanup ===');
  const { purgeInvalidRuntimeMirrors } = require(path.join(ROOT, 'dist', 'bin', 'commands', 'doctor_runtime.js'));

  const context = {
    records: [] as Array<{ label: string; status: string; detail: unknown }>,
    repairs: 0,
    errors: 0,
    record(label: string, status: string, detail: unknown) { this.records.push({ label, status, detail }); },
    incrementRepairs() { this.repairs++; },
    markError() { this.errors++; }
  };

  for (const sub of ['mcp', 'workflow']) {
    const dir = path.join(konohaDir, sub);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.js'), "'use strict';\nrequire('./nodes/plan');\n");
  }

  purgeInvalidRuntimeMirrors(context);
  for (const sub of ['mcp', 'workflow']) {
    assert.strictEqual(fs.existsSync(path.join(konohaDir, sub)), false, `${sub} still exists`);
  }
  console.log('  PASS purge removes flattened mirrors');

  assert.strictEqual(context.repairs, 2, `expected 2 repairs, got ${context.repairs}`);
  assert.strictEqual(context.errors, 0);
  console.log('  PASS purge records a repair per removed mirror');

  const again = { records: [], repairs: 0, errors: 0, record() {}, incrementRepairs() { this.repairs++; }, markError() { this.errors++; } };
  purgeInvalidRuntimeMirrors(again);
  assert.strictEqual(again.repairs, 0);
  assert.strictEqual(again.errors, 0);
  console.log('  PASS purge is idempotent when nothing is present');

  const mcpDir = path.join(konohaDir, 'mcp');
  fs.mkdirSync(path.join(mcpDir, 'langgraph', 'nodes'), { recursive: true });
  fs.writeFileSync(path.join(mcpDir, 'langgraph', 'index.js'), 'module.exports={};\n');
  fs.writeFileSync(path.join(mcpDir, 'runtime_state.js'), 'module.exports={};\n');
  const wfDir = path.join(konohaDir, 'workflow', 'qa-automation');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.writeFileSync(path.join(wfDir, 'qa_tools.js'), 'module.exports={};\n');
  const before = { records: [], repairs: 0, errors: 0, record() {}, incrementRepairs() { this.repairs++; }, markError() { this.errors++; } };
  purgeInvalidRuntimeMirrors(before);
  assert.strictEqual(before.repairs, 0, 'complete mirror was deleted');
  assert.ok(fs.existsSync(path.join(mcpDir, 'runtime_state.js')), 'required module removed');
  assert.ok(fs.existsSync(path.join(wfDir, 'qa_tools.js')), 'required module removed');
  console.log('  PASS purge preserves a complete mirror tree');

  require(path.join(ROOT, 'dist', 'src', 'mcp', 'langgraph', 'index.js'));
  require(path.join(ROOT, 'dist', 'src', 'mcp', 'langgraph', 'nodes', 'plan.js'));
  console.log('  PASS langgraph index and nested nodes load');

  const nodesDir = path.join(ROOT, 'src', 'mcp', 'langgraph', 'nodes');
  const onDisk = new Set(fs.readdirSync(nodesDir));
  const indexTs = path.join(ROOT, 'src', 'mcp', 'langgraph', 'index.ts');
  const indexSrc = fs
    .readFileSync(fs.existsSync(indexTs) ? indexTs : path.join(ROOT, 'dist', 'src', 'mcp', 'langgraph', 'index.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const required = [...indexSrc.matchAll(/require\('\.\/nodes\/([A-Za-z0-9_-]+)'\)/g)].map((m) => m[1]);
  assert.ok(required.length > 0, 'no node requires found');
  for (const name of required) {
    assert.ok(onDisk.has(`${name}.ts`) || onDisk.has(`${name}.js`), `missing or case-mismatched: ${name}.ts/.js`);
  }
  console.log('  PASS every ./nodes/* require resolves to an exact-case file');
}

function runSafeClientInstallAndUserPreservationChecks(): void {
  const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_install_lifecycle_'));
  const sandboxHome = path.join(sandboxRoot, 'home');
  const sandboxProj = path.join(sandboxRoot, 'user_project');
  fs.mkdirSync(sandboxHome, { recursive: true });
  fs.mkdirSync(sandboxProj, { recursive: true });

  const userAgentsDir = path.join(sandboxHome, '.gemini', 'antigravity-cli', 'agents');
  const userConvsDir = path.join(sandboxHome, '.gemini', 'antigravity-cli', 'conversations');
  fs.mkdirSync(userAgentsDir, { recursive: true });
  fs.mkdirSync(userConvsDir, { recursive: true });
  const customAgentPath = path.join(userAgentsDir, 'custom_user_agent.md');
  const customConvPath = path.join(userConvsDir, 'conv_001.json');
  fs.writeFileSync(customAgentPath, '# Custom User Agent\nMust never be deleted.\n', 'utf8');
  fs.writeFileSync(customConvPath, JSON.stringify({ id: 'conv_001', preserved: true }), 'utf8');

  const userGitignore = path.join(sandboxProj, '.gitignore');
  fs.writeFileSync(userGitignore, 'node_modules/\ndist/\n', 'utf8');

  try {
    const antigravityManager = require('../dist/src/antigravity_manager');
    const cursorManager = require('../dist/src/cursor_manager');
    const mcpClientsManager = require('../dist/src/mcp_clients_manager');
    const agentManager = require('../dist/src/agent_manager');
    const { sanitizePollutedProjectGitignore } = require('../dist/src/deploy_utils');

    const setupAgents = agentManager.loadAgents();
    const serverPath = path.join(ROOT, 'src', 'server.js');
    antigravityManager.ensureAntigravityAgents(setupAgents, { home: sandboxHome });
    antigravityManager.ensureAntigravityPermissions(true, { home: sandboxHome });
    cursorManager.registerCursorMcp('node', serverPath, true, { home: sandboxHome, konohaHome: path.join(sandboxHome, '.konoha') });
    cursorManager.deployCursorGlobalRule(setupAgents, true, { home: sandboxHome });
    cursorManager.deployCursorGlobalAgents(setupAgents, true, { home: sandboxHome });
    assert.ok(fs.existsSync(path.join(sandboxHome, '.cursor', 'agents', 'sannin.md')), 'Cursor global agents must be deployed');

    mcpClientsManager.registerClaudeCodePermissions(true, { home: sandboxHome });
    mcpClientsManager.registerCommandCodePermissions(true, { home: sandboxHome });
    sanitizePollutedProjectGitignore(sandboxProj);

    assert.ok(fs.existsSync(customAgentPath), 'User custom agent must be preserved across fresh install & upgrade');
    assert.ok(fs.existsSync(customConvPath), 'User conversation history must be preserved across fresh install & upgrade');
    const afterGitignore = fs.readFileSync(userGitignore, 'utf8');
    assert.ok(!afterGitignore.includes('PLAN.md') && !afterGitignore.includes('.omp/plans'),
      'Unrelated project .gitignore must never receive Konoha plan block');
  } finally {
    rmSyncWithRetry(sandboxRoot, { recursive: true, force: true });
  }
}

async function runInstallLifecycleAndDbPreservation(): Promise<void> {
  console.log('\n=== 3. Install Lifecycle, DB Preservation & Remediations ===');
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-test-lifecycle-'));
  const prevKonohaHome = process.env.KONOHA_HOME;
  const prevDatabasePath = process.env.KONOHA_DB_PATH;
  const konohaRoot = path.join(tmpBase, '.konoha');
  const inheritedDatabasePath = path.join(tmpBase, 'inherited-db-override.db');
  process.env.KONOHA_HOME = konohaRoot;
  process.env.KONOHA_DB_PATH = inheritedDatabasePath;

  try {
    const {
      runFullInstallationLifecycle,
      runTransactionalDatabaseMigration
    } = require('../dist/bin/lib/install_lifecycle');
    const { collectUpgradeChoices } = require('../dist/bin/lib/upgrade_prompts');
    const { syncTemplateSkills } = require('../dist/bin/lib/runtime_lifecycle');

    const homeDir = path.join(tmpBase, 'home');
    const projectRoot = path.join(tmpBase, 'project');
    fs.mkdirSync(path.join(homeDir, '.cursor'), { recursive: true });
    fs.mkdirSync(projectRoot, { recursive: true });
    fs.writeFileSync(path.join(homeDir, '.cursor', 'mcp.json'), JSON.stringify({
      mcpServers: { existing_user_server: { command: 'node', args: ['user.js'] } }
    }, null, 2));

    const stageOrder: string[] = [];
    const res = await runFullInstallationLifecycle({
      konohaRoot,
      homeDir,
      projectRoot,
      skipEmbeddings: true,
      skipUi: true,
      installStep: async () => { stageOrder.push('install'); },
      initStep: async () => { stageOrder.push('init'); }
    });
    assert.strictEqual(res.ok, true, 'Full 5-stage installation lifecycle must succeed');
    assert.strictEqual(res.stages.length, 5, 'Lifecycle must execute all 5 stages');
    assert.strictEqual(res.stages[0].name, 'backup_configs');
    assert.strictEqual(res.stages[1].name, 'install_or_upgrade');
    assert.strictEqual(res.stages[2].name, 'konoha_init');
    assert.strictEqual(res.stages[3].name, 'konoha_embed_and_db_migration');
    assert.strictEqual(res.stages[4].name, 'konoha_ui_build');
    assert.strictEqual(
      res.stages[3].dbMigration.dbPath,
      path.join(konohaRoot, 'konoha.db'),
      'skill migration must use the same isolated database as schema migration'
    );
    assert.strictEqual(
      fs.existsSync(inheritedDatabasePath),
      false,
      'lifecycle migration must not follow an unrelated inherited database override'
    );
    assert.deepStrictEqual(stageOrder, ['install', 'init']);

    const dbMig = runTransactionalDatabaseMigration({ konohaRoot });
    assert.strictEqual(dbMig.ok, true);
    assert.strictEqual(dbMig.schemaVersion, dbMig.expectedSchemaVersion, 'user_version must equal the schema version, not the app version');
    assert.notStrictEqual(dbMig.schemaVersion, 2218, 'user_version must never be pinned to the 2.2.18 app version');
    assert.match(dbMig.appVersion, /^\d+\.\d+\.\d+$/, 'app version is reported separately');

    const syncHome = path.join(tmpBase, 'sync-home');
    fs.mkdirSync(syncHome, { recursive: true });
    const synced = syncTemplateSkills({ home: syncHome });
    assert.ok(synced > 0, 'syncTemplateSkills must install template skills into the target home');
    assert.ok(fs.existsSync(path.join(syncHome, '.pi', 'agent', 'skills')), 'template skills must land under the target home, never the real one');

    const choices = await collectUpgradeChoices(['--yes']);
    assert.strictEqual(choices.injectConfigs, false,
      'Upgrade must never auto-inject client configs (require explicit konoha init --client=<name>)');

    runSafeClientInstallAndUserPreservationChecks();
    require('./helpers/install_remediation_cases.ts').runInstallRemediationCases();
    console.log('  PASS install lifecycle, DB preservation, and remediation checks passed');
  } finally {
    if (prevKonohaHome === undefined) delete process.env.KONOHA_HOME;
    else process.env.KONOHA_HOME = prevKonohaHome;
    if (prevDatabasePath === undefined) delete process.env.KONOHA_DB_PATH;
    else process.env.KONOHA_DB_PATH = prevDatabasePath;
    rmSyncWithRetry(tmpBase, { recursive: true, force: true });
  }
}

async function run(): Promise<void> {
  console.log('Running test_install_layout merged suite...');
  const home = isolateHome();
  try {
    assertSandbox();
    runUpgradeVersionVerification();
    runInstallLayoutIntegrity(home.konohaDir);
    await runInstallLifecycleAndDbPreservation();
    console.log('\nAll test_install_layout assertions passed cleanly!');
  } finally {
    home.cleanup();
  }
}

run().catch((err) => {
  console.error('test_install_layout failed:', err);
  process.exit(1);
});
