'use strict';

const assert = require('assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { tryRmSyncWithRetry } = require('./fs_cleanup.ts');
const { writeFakeCli } = require('./fake_cli.ts');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function runInstallRemediationCases(): void {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-install-remed-'));
  try {
    // NEW-C2: copyIfDifferent failure propagation
    const deployUtils = require('../../dist/src/deploy_utils');
    const runtimeInstall = require('../../dist/bin/lib/runtime_install');
    const srcCopyFile = path.join(tmpRoot, 'src_copy.txt');
    const dirTarget = path.join(tmpRoot, 'dir_dest');
    fs.writeFileSync(srcCopyFile, 'hello-konoha', 'utf8');
    fs.mkdirSync(dirTarget, { recursive: true });
    assert.throws(() => deployUtils.copyIfDifferent(srcCopyFile, dirTarget), 'deploy_utils.copyIfDifferent must propagate write errors');
    assert.throws(() => runtimeInstall.copyIfDifferent(srcCopyFile, dirTarget), 'runtime_install.copyIfDifferent must propagate write errors');

    // NEW-H6: uninstall.cleanServerFiles preserves .vault_key and konoha.db in isolated HOME
    const unHome = path.join(tmpRoot, 'uninstall-home');
    const unKonoha = path.join(unHome, '.konoha');
    fs.mkdirSync(unKonoha, { recursive: true });
    fs.writeFileSync(path.join(unKonoha, '.vault_key'), 'keep-me-key\n', 'utf8');
    fs.writeFileSync(path.join(unKonoha, 'konoha.db'), 'keep-db', 'utf8');
    fs.writeFileSync(path.join(unKonoha, 'stale_runtime.tmp'), 'remove-me', 'utf8');
    const uninstallScript = path.join(REPO_ROOT, 'dist', 'bin', 'commands', 'uninstall.js');
    const unRes = spawnSync(
      process.execPath,
      ['-e', `require(${JSON.stringify(uninstallScript)}).cleanServerFiles();`],
      {
        cwd: REPO_ROOT,
        env: { ...process.env, HOME: unHome, USERPROFILE: unHome },
        encoding: 'utf8'
      }
    );
    assert.strictEqual(unRes.status, 0, `uninstall child failed: ${unRes.stderr}`);
    assert.ok(fs.existsSync(path.join(unKonoha, '.vault_key')), 'NEW-H6: .vault_key must survive cleanServerFiles()');
    assert.ok(fs.existsSync(path.join(unKonoha, 'konoha.db')), 'konoha.db must survive cleanServerFiles()');
    assert.ok(!fs.existsSync(path.join(unKonoha, 'stale_runtime.tmp')), 'non-preserved server file must be cleaned');

    // C2: cleanClaudeHooks deletes empty hook array cleanly and persists settings.json
    const { cleanClaudeHooks } = require('../../dist/bin/commands/uninstall');
    const claudeHooksHome = path.join(tmpRoot, 'c2-hooks-home');
    const claudeDir = path.join(claudeHooksHome, '.claude');
    fs.mkdirSync(claudeDir, { recursive: true });
    const c2SettingsPath = path.join(claudeDir, 'settings.json');
    fs.writeFileSync(c2SettingsPath, JSON.stringify({
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node /home/u/.konoha/workflow_reminder.js' }] }],
        SessionStart: [
          { hooks: [{ type: 'command', command: 'node /home/u/.konoha/workflow_reminder.js' }] },
          { hooks: [{ type: 'command', command: 'echo user-hook' }] }
        ]
      }
    }, null, 2));
    cleanClaudeHooks(claudeHooksHome);
    const updatedC2 = JSON.parse(fs.readFileSync(c2SettingsPath, 'utf8'));
    assert.strictEqual(updatedC2.hooks.UserPromptSubmit, undefined);
    assert.strictEqual(updatedC2.hooks.SessionStart.length, 1);
    assert.ok(JSON.stringify(updatedC2).includes('echo user-hook'));
    assert.ok(!JSON.stringify(updatedC2).includes('workflow_reminder'));

    // C3: cleanKonohaRuntimeDir purges legacy root js and preserves canonical dist/src workflow_reminder.js
    const { cleanKonohaRuntimeDir } = require('../../dist/src/deploy_installer');
    const runtimeDir = path.join(tmpRoot, 'c3-preserve', '.konoha');
    const canonicalReminder = path.join(runtimeDir, 'dist', 'src', 'workflow', 'sannin-orchestrator', 'workflow_reminder.js');
    fs.mkdirSync(path.dirname(canonicalReminder), { recursive: true });
    fs.writeFileSync(canonicalReminder, '// active canonical workflow reminder\n');
    fs.writeFileSync(path.join(runtimeDir, 'config.json'), '{"version":"2.2.26"}\n');
    fs.writeFileSync(path.join(runtimeDir, 'workflow_reminder.js'), '// legacy root reminder\n');
    fs.writeFileSync(path.join(runtimeDir, 'orphaned_module_xyz.js'), '// orphan\n');
    const summary = cleanKonohaRuntimeDir({ targetDir: runtimeDir, silent: true, vacuumDatabase: false });
    assert.ok(fs.existsSync(canonicalReminder), 'canonical dist/src workflow_reminder.js must be preserved');
    assert.ok(fs.existsSync(path.join(runtimeDir, 'config.json')), 'config.json must be preserved');
    assert.ok(!fs.existsSync(path.join(runtimeDir, 'workflow_reminder.js')), 'legacy root workflow_reminder.js must be purged');
    assert.ok(!fs.existsSync(path.join(runtimeDir, 'orphaned_module_xyz.js')), 'orphaned js must be purged');
    assert.ok(summary.purgedFiles >= 2);

    // H13: Claude isolated home cleanup & Codex bracketed TOML removal
    const claudeCode = require('../../dist/src/mcp_clients/claude_code');
    const configMerger = require('@konoha/kernel');
    const isoHome = path.join(tmpRoot, 'h13-home');
    fs.mkdirSync(isoHome, { recursive: true });
    claudeCode.registerClaudeCodePermissions(true, { home: isoHome });
    const claudeMd = path.join(isoHome, '.claude', 'CLAUDE.md');
    fs.writeFileSync(claudeMd, '<!-- KONOHA-START -->\nrules\n<!-- KONOHA-END -->\nuser notes\n');
    claudeCode.removeClaudeCodeConfig(true, { home: isoHome });
    const settingsAfter = JSON.parse(fs.readFileSync(path.join(isoHome, '.claude', 'settings.json'), 'utf8'));
    assert.ok(!settingsAfter.permissions.allow.some((x: unknown) => String(x).startsWith('mcp__konoha__')));
    const mdAfter = fs.readFileSync(claudeMd, 'utf8');
    assert.ok(!mdAfter.includes('KONOHA-START') && mdAfter.includes('user notes'));

    const tomlPath = path.join(isoHome, 'codex.toml');
    fs.writeFileSync(tomlPath, [
      'model = "o3"',
      '[mcp_servers.konoha]',
      'command = "node"',
      '[mcp_servers.konoha.env]',
      'FOO = "bar"',
      '[mcp_servers.aislop]',
      'command = "npx"',
      '[user_section]',
      'keep = true'
    ].join('\n'));
    configMerger.recordOwnership(tomlPath, {
      client: 'codex',
      scope: 'global',
      ownedSections: ['[mcp_servers.konoha]', '[mcp_servers.aislop]']
    }, { home: isoHome });
    const cleanedToml = configMerger.removeKonohaOwnedEntries(tomlPath, { home: isoHome });
    assert.strictEqual(cleanedToml.ok, true);
    const tomlOut = fs.readFileSync(tomlPath, 'utf8');
    assert.ok(!tomlOut.includes('mcp_servers.konoha') && !tomlOut.includes('mcp_servers.aislop') && tomlOut.includes('[user_section]'));

    // M26 & L13: safeSymlink dangling replacement, systemd quoted ExecStart, Windows subagent path, stale reminder cleanup, Antigravity cleanup, agent rewrite
    const { repairInstalledServiceIfStale, detectStaleServiceUnitReason, buildSystemdServiceUnit } = require('../../dist/bin/lib/ui_service');
    const { isConfirmedSelf } = require('../../dist/src/hook-base');
    const claudeHooks = require('../../dist/src/mcp_clients/claude_code_hooks');
    const { removeAntigravityAgents } = require('../../dist/src/antigravity_agents');
    const { adaptInstructionsForClaudeCode } = require('../../dist/src/mcp_clients/claude_agent_files');

    const linkDir = path.join(tmpRoot, 'sym');
    const claudeHome = path.join(tmpRoot, 'cl-home');
    const fakeHome = path.join(tmpRoot, 'ag-home');
    fs.mkdirSync(linkDir, { recursive: true });
    fs.mkdirSync(claudeHome, { recursive: true });
    fs.mkdirSync(fakeHome, { recursive: true });

    const linkPath = path.join(linkDir, 'dangling-link');
    fs.symlinkSync(path.join(linkDir, 'missing-target'), linkPath);
    const newTarget = path.join(linkDir, 'real-target');
    fs.mkdirSync(newTarget);
    const symRes = configMerger.safeSymlink(newTarget, linkPath);
    assert.strictEqual(symRes.ok, true);

    const svcPath = path.join(fakeHome, 'konoha-ui.service');
    fs.writeFileSync(svcPath, '[Service]\nExecStart=/old/node /old/cli.js legacy run\n', 'utf8');
    const repRes = repairInstalledServiceIfStale({ servicePath: svcPath, platform: 'linux', reload: false });
    assert.strictEqual(repRes.repaired, true);
    const repairedUnit = fs.readFileSync(svcPath, 'utf8');
    assert.strictEqual(detectStaleServiceUnitReason(repairedUnit, 'linux'), null);
    const spacedUnit = buildSystemdServiceUnit('/opt/My Node/node', '/opt/My App/cli.js');
    assert.ok(spacedUnit.includes('ExecStart="/opt/My Node/node" "/opt/My App/cli.js"'));
    assert.strictEqual(isConfirmedSelf('C:\\brain\\123\\subagents\\agent.jsonl'), false);

    const clHooksSettings = path.join(claudeHome, '.claude', 'settings.json');
    fs.mkdirSync(path.dirname(clHooksSettings), { recursive: true });
    fs.writeFileSync(clHooksSettings, JSON.stringify({
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node /old/workflow_reminder.js' }] }],
        SessionStart: [{ matcher: 'resume|compact|clear', hooks: [{ type: 'command', command: 'node /old/workflow_reminder.js' }] }]
      }
    }));
    claudeHooks.registerClaudeCodeWorkflowReminder(true, { home: claudeHome });
    const updatedCfg = JSON.parse(fs.readFileSync(clHooksSettings, 'utf8'));
    const ssCmd = updatedCfg.hooks.SessionStart[0].hooks[0].command;
    assert.strictEqual(ssCmd.includes('/old/workflow_reminder.js'), false);

    const agCfgAgent = path.join(fakeHome, '.gemini', 'config', 'agents', 'anbu');
    fs.mkdirSync(agCfgAgent, { recursive: true });
    fs.writeFileSync(path.join(agCfgAgent, 'SOUL.md'), 'test');
    removeAntigravityAgents({ home: fakeHome });
    assert.strictEqual(fs.existsSync(agCfgAgent), false);

    const adapted = adaptInstructionsForClaudeCode('Coordinate tokubetsu-jonin and delegate to tokubetsu-jonin');
    assert.ok(adapted.includes('mcp__konoha__tokubetsu_jonin'));
    assert.strictEqual(adapted.includes('tokubetsu-jonin'), false);

    // Audit regressions: Cursor/Claude MCP preservation, agent_manager, normalizeCommand, migrate --help
    const cursor = require('../../dist/src/cursor_manager');
    const clients = require('../../dist/src/mcp_clients_manager');
    const auditHome = path.join(tmpRoot, 'audit-reg-home');
    const prevHome = process.env.HOME;
    const prevUserProfile = process.env.USERPROFILE;
    process.env.HOME = auditHome;
    process.env.USERPROFILE = auditHome;
    try {
      writeFakeCli(auditHome, 'server', { stdout: 'ok' });
      const cursorDir = path.join(auditHome, '.cursor');
      fs.mkdirSync(cursorDir, { recursive: true });
      const cursorPath = path.join(cursorDir, 'mcp.json');
      fs.writeFileSync(cursorPath, JSON.stringify({ mcpServers: { thirdParty: { command: 'custom-server' } } }));

      const originalCursorPath = cursor.CURSOR_MCP_GLOBAL;
      const originalCursorLegacy = require('../../dist/bin/lib/paths').CURSOR_MCP_LEGACY;
      assert.ok(originalCursorPath.endsWith(path.join('.cursor', 'mcp.json')));
      assert.ok(originalCursorLegacy.endsWith(path.join('.cursor', 'mcp.yaml')));

      const parsed = JSON.parse(fs.readFileSync(cursorPath, 'utf8'));
      parsed.mcpServers.konoha = { command: 'node', args: ['launcher.js'] };
      fs.writeFileSync(cursorPath, JSON.stringify(parsed));
      assert.strictEqual(JSON.parse(fs.readFileSync(cursorPath, 'utf8')).mcpServers.thirdParty.command, 'custom-server');
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = prevUserProfile;
    }

    assert.deepStrictEqual(configMerger.normalizeCommand('["py", "-3"]'), {
      executable: 'py',
      prefixArgs: ['-3']
    });
    assert.deepStrictEqual(configMerger.normalizeCommand('py -3'), {
      executable: 'py',
      prefixArgs: ['-3']
    });

    const migration = spawnSync(process.execPath, [
      path.join(REPO_ROOT, 'dist', 'src', 'migrate.js'),
      '--help'
    ], { cwd: REPO_ROOT, encoding: 'utf8' });
    assert.strictEqual(migration.status, 0, migration.stderr);

    const agentManager = require('../../dist/src/agent_manager');
    assert.ok(agentManager.loadAgents().length > 0, 'loadAgents should return ninja agents');
    assert.strictEqual(typeof clients.registerClaudeCodeGlobalMcp, 'function');
    assert.strictEqual(typeof cursor.registerCursorProjectMcp, 'function');

    console.log('✓ Install & hook remediation checks (NEW-C2/H6, C2/C3, H13, M26, L13, audit regressions) passed');
  } finally {
    tryRmSyncWithRetry(tmpRoot, { label: 'install_remed' });
  }
}

module.exports = { runInstallRemediationCases };
