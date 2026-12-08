'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const REPO_ROOT = path.resolve(__dirname, '..');

function runSafeClientInstallAndUserPreservationChecks() {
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
    const serverPath = path.join(REPO_ROOT, 'src', 'server.js');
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
    assert.ok(!afterGitignore.includes('PLAN.md') && !afterGitignore.includes('.omp/plans'), 'Unrelated project .gitignore must never receive Konoha plan block');
  } finally {
    rmSyncWithRetry(sandboxRoot, { recursive: true, force: true });
  }
}

function runTests() {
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
    runFullInstallationLifecycle({
      konohaRoot,
      homeDir,
      projectRoot,
      skipEmbeddings: true,
      skipUi: true,
      installStep: async () => { stageOrder.push('install'); },
      initStep: async () => { stageOrder.push('init'); }
    }).then((res) => {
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
      assert.strictEqual(
        dbMig.schemaVersion,
        dbMig.expectedSchemaVersion,
        'user_version must equal the schema version, not the app version'
      );
      assert.notStrictEqual(
        dbMig.schemaVersion,
        2218,
        'user_version must never be pinned to the 2.2.18 app version'
      );
      assert.match(dbMig.appVersion, /^\d+\.\d+\.\d+$/, 'app version is reported separately');

      // syncTemplateSkills is a real sync, not a no-op; run it against a throwaway
      // home so the assertion never depends on (or mutates) the developer's $HOME.
      const syncHome = path.join(tmpBase, 'sync-home');
      fs.mkdirSync(syncHome, { recursive: true });
      const synced = syncTemplateSkills({ home: syncHome });
      assert.ok(synced > 0, 'syncTemplateSkills must install template skills into the target home');
      assert.ok(
        fs.existsSync(path.join(syncHome, '.pi', 'agent', 'skills')),
        'template skills must land under the target home, never the real one'
      );

      return collectUpgradeChoices(['--yes']).then((choices) => {
        assert.strictEqual(choices.injectConfigs, false, 'Upgrade must never auto-inject client configs (require explicit konoha init --client=<name>)');
        runSafeClientInstallAndUserPreservationChecks();
        require('./helpers/install_remediation_cases.ts').runInstallRemediationCases();
        console.log('PASS: test_install_lifecycle_and_db_preservation.js');
      });
    }).catch((err) => {
      console.error(err);
      process.exit(1);
    }).finally(() => {
      if (prevKonohaHome === undefined) delete process.env.KONOHA_HOME;
      else process.env.KONOHA_HOME = prevKonohaHome;
      if (prevDatabasePath === undefined) delete process.env.KONOHA_DB_PATH;
      else process.env.KONOHA_DB_PATH = prevDatabasePath;
      fs.rmSync(tmpBase, { recursive: true, force: true });
    });
  } catch (err) {
    if (prevKonohaHome === undefined) delete process.env.KONOHA_HOME;
    else process.env.KONOHA_HOME = prevKonohaHome;
    if (prevDatabasePath === undefined) delete process.env.KONOHA_DB_PATH;
    else process.env.KONOHA_DB_PATH = prevDatabasePath;
    fs.rmSync(tmpBase, { recursive: true, force: true });
    throw err;
  }
}

runTests();
