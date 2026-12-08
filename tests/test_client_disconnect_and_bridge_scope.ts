#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

console.log('Running test_client_disconnect_and_bridge_scope.js...');

const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-scope-test-'));

try {
  // Test antigravity_manager removeAntigravityConfig and ensureAntigravitySetup
  const agManager = require('../dist/src/antigravity_manager');
  assert.strictEqual(typeof agManager.removeAntigravityConfig, 'function', 'removeAntigravityConfig should be exported');
  assert.strictEqual(typeof agManager.ensureAntigravitySetup, 'function', 'ensureAntigravitySetup should be exported');

  const geminiConfigDir = path.join(tempHome, '.gemini', 'config');
  fs.mkdirSync(geminiConfigDir, { recursive: true });
  const mcpConfigFile = path.join(geminiConfigDir, 'mcp_config.json');

  // Seed with Konoha servers
  fs.writeFileSync(mcpConfigFile, JSON.stringify({
    mcpServers: {
      konoha: { command: 'node', args: ['server.js'] },
      semble: { command: 'uvx', args: ['semble'] },
      aislop: { command: 'npx', args: ['aislop'] },
      other_custom_server: { command: 'custom' }
    }
  }, null, 2));

  // Override HOME temporarily
  const origHome = process.env.HOME;
  process.env.HOME = tempHome;

  // Run removeAntigravityConfig
  const removeRes = agManager.removeAntigravityConfig(true, { home: tempHome });
  assert.strictEqual(removeRes.ok, true);

  const parsedAfterRemove = JSON.parse(fs.readFileSync(mcpConfigFile, 'utf8'));
  assert.strictEqual(parsedAfterRemove.mcpServers.konoha, undefined, 'konoha should be removed');
  assert.strictEqual(parsedAfterRemove.mcpServers.semble, undefined, 'semble should be removed');
  assert.strictEqual(parsedAfterRemove.mcpServers.aislop, undefined, 'aislop should be removed');
  assert.ok(parsedAfterRemove.mcpServers.other_custom_server, 'other custom servers must be preserved');
  console.log('  ✓ antigravity_manager removeAntigravityConfig verified.');

  // Verify ensureAntigravitySetup prunes legacy servers from both primary and secondary Antigravity MCP configs
  const ideDir = path.join(tempHome, '.gemini', 'antigravity-ide');
  const ideMcpFile = path.join(ideDir, 'mcp_config.json');
  fs.mkdirSync(ideDir, { recursive: true });
  for (const cfgTarget of [mcpConfigFile, ideMcpFile]) {
    fs.writeFileSync(cfgTarget, JSON.stringify({
      mcpServers: {
        'skills-db': { command: 'node', args: ['old1.js'] },
        'konoha-files': { command: 'node', args: ['old2.js'] },
        semble: { command: 'uvx', args: ['semble'] },
        user_custom: { command: 'custom' }
      }
    }, null, 2));
  }
  const setupRes = agManager.ensureAntigravitySetup({
    silent: true,
    home: tempHome,
    konohaHome: path.join(tempHome, '.konoha')
  });
  assert.strictEqual(setupRes.ok, true, 'ensureAntigravitySetup must succeed');
  for (const cfgTarget of [mcpConfigFile, ideMcpFile]) {
    const afterSetup = JSON.parse(fs.readFileSync(cfgTarget, 'utf8'));
    for (const legacyName of ['skills-db', 'konoha-files', 'semble']) {
      assert.strictEqual(afterSetup.mcpServers[legacyName], undefined, `${legacyName} must be pruned from ${cfgTarget}`);
    }
    assert.ok(afterSetup.mcpServers.konoha, `konoha must be configured in ${cfgTarget}`);
    assert.ok(afterSetup.mcpServers.user_custom, `user_custom must be preserved in ${cfgTarget}`);
  }
  console.log('  ✓ antigravity_manager ensureAntigravitySetup legacy MCP pruning verified.');

  // Test mcp_clients_manager removeCommandCodeConfig
  const mcpClients = require('../dist/src/mcp_clients_manager');
  assert.strictEqual(typeof mcpClients.removeCommandCodeConfig, 'function', 'removeCommandCodeConfig should be exported');

  const ccDir = path.join(tempHome, '.commandcode');
  fs.mkdirSync(ccDir, { recursive: true });
  const ccMcpFile = path.join(ccDir, 'mcp.json');
  fs.writeFileSync(ccMcpFile, JSON.stringify({
    mcpServers: {
      konoha: { command: 'node' },
      semble: { command: 'uvx' },
      user_tool: { command: 'tool' }
    }
  }, null, 2));

  const removeCcRes = mcpClients.removeCommandCodeConfig(true, { home: tempHome });
  assert.strictEqual(removeCcRes.ok, true);
  const parsedCcAfter = JSON.parse(fs.readFileSync(ccMcpFile, 'utf8'));
  assert.strictEqual(parsedCcAfter.mcpServers.konoha, undefined, 'konoha should be removed from commandcode');
  assert.strictEqual(parsedCcAfter.mcpServers.semble, undefined, 'semble should be removed from commandcode');
  assert.ok(parsedCcAfter.mcpServers.user_tool, 'user_tool must be preserved in commandcode');
  console.log('  ✓ mcp_clients_manager removeCommandCodeConfig verified.');

  // Test cursor_manager removeCursorConfig cleans up accidental konoha-bridge
  const cursorMgr = require('../dist/src/cursor_manager');
  const cursorExtDir = path.join(tempHome, '.cursor', 'extensions');
  fs.mkdirSync(cursorExtDir, { recursive: true });
  const dummyBridgeExt = path.join(cursorExtDir, 'andycungkrinx91.konoha-bridge-test');
  fs.mkdirSync(dummyBridgeExt, { recursive: true });
  assert.ok(fs.existsSync(dummyBridgeExt));

  cursorMgr.removeCursorConfig(true, { home: tempHome });
  assert.strictEqual(fs.existsSync(dummyBridgeExt), false, 'konoha-bridge extension should be purged from ~/.cursor/extensions');
  console.log('  ✓ cursor_manager removeCursorConfig purges konoha-bridge extension from Cursor.');

  // Test dist/bin/cli.js invariants: konoha-bridge VSIX auto-installer is removed in 2.2.1
  const extensionLib = require('../dist/bin/lib/extension');
  assert.strictEqual(extensionLib.installExtensionViaCli, undefined, 'installExtensionViaCli must be removed in 2.2.1');
  assert.strictEqual(extensionLib.autoInstallKonohaBridgeExtension, undefined, 'autoInstallKonohaBridgeExtension must be removed in 2.2.1');
  console.log('  ✓ bin/lib/extension.js VSIX installer removal verified.');

  // Test agent_contract.ts invariants
  const contractSource = fs.readFileSync(path.join(__dirname, '..', 'packages', 'domain', 'src', 'agent_contract.ts'), 'utf8');
  assert.match(contractSource, /Konoha-Bridge extension scoping invariant/, 'agent contract must include Konoha-Bridge extension scoping invariant');
  assert.match(contractSource, /is exclusively for Antigravity IDE/, 'agent contract must state extension is exclusively for Antigravity IDE');
  console.log('  ✓ agent_contract.js Konoha-Bridge scoping invariant verified.');

  // H5: removeClaudeCodeConfig strips hooks & unlinks blocker/guard scripts
  const claudeCode = require('../dist/src/mcp_clients/claude_code');
  const claudeDir = path.join(tempHome, '.claude');
  const localBin = path.join(tempHome, '.local', 'bin');
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.mkdirSync(localBin, { recursive: true });
  fs.writeFileSync(path.join(localBin, 'konoha-native-blocker.js'), '// blocker');
  fs.writeFileSync(path.join(localBin, 'konoha-bash-guard.js'), '// guard');
  const claudeSettings = path.join(claudeDir, 'settings.json');
  fs.writeFileSync(claudeSettings, JSON.stringify({
    permissions: { allow: ['mcp__konoha__sannin', 'Read'] },
    hooks: {
      PreToolUse: [
        { matcher: '^(Read)$', hooks: [{ type: 'command', command: 'node konoha-native-blocker.js' }] },
        { matcher: 'Bash', hooks: [{ type: 'command', command: 'node konoha-bash-guard.js' }] },
        { matcher: 'Bash', hooks: [{ type: 'command', command: 'rtk hook claude' }] },
        { matcher: 'Write', hooks: [{ type: 'command', command: 'user-custom-hook.sh' }] }
      ],
      UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node workflow_reminder.js' }] }],
      SessionStart: [{ matcher: 'resume', hooks: [{ type: 'command', command: 'node workflow_reminder.js' }] }]
    }
  }));
  claudeCode.removeClaudeCodeConfig(true, { home: tempHome });
  const parsedClaude = JSON.parse(fs.readFileSync(claudeSettings, 'utf8'));
  assert.strictEqual(parsedClaude.hooks.PreToolUse.length, 1, 'H5: only non-Konoha user hooks remain in PreToolUse');
  assert.strictEqual(parsedClaude.hooks.UserPromptSubmit.length, 0, 'H5: UserPromptSubmit reminder removed');
  assert.strictEqual(parsedClaude.hooks.SessionStart.length, 0, 'H5: SessionStart reminder removed');
  assert.strictEqual(fs.existsSync(path.join(localBin, 'konoha-native-blocker.js')), false, 'H5: blocker script unlinked');
  assert.strictEqual(fs.existsSync(path.join(localBin, 'konoha-bash-guard.js')), false, 'H5: bash guard script unlinked');

  // H6: removeAntigravityConfig removes hooks.json konoha entries while preserving user hooks
  const agHooksFile = path.join(geminiConfigDir, 'hooks.json');
  fs.writeFileSync(agHooksFile, JSON.stringify({
    'konoha-prompt-hook': { PreInvocation: [{ type: 'command', command: 'node prompt_hook.js' }] },
    'konoha-tool-sanitize': { PreToolUse: [{ hooks: [{ type: 'command', command: 'node antigravity_tool_sanitize_hook.js' }] }] },
    customUserHook: { PreToolUse: [{ hooks: [{ type: 'command', command: 'my-linter.sh' }] }] }
  }));
  agManager.removeAntigravityConfig(true, { home: tempHome });
  const parsedAgHooks = JSON.parse(fs.readFileSync(agHooksFile, 'utf8'));
  assert.strictEqual(parsedAgHooks['konoha-prompt-hook'], undefined, 'H6: konoha-prompt-hook removed');
  assert.strictEqual(parsedAgHooks['konoha-tool-sanitize'], undefined, 'H6: konoha-tool-sanitize removed');
  assert.ok(parsedAgHooks.customUserHook, 'H6: user hooks preserved');

  // M4: removeCommandCodeConfig clears SessionStart workflow_reminder & unlinks blocker script
  const ccSettingsFile = path.join(ccDir, 'settings.json');
  fs.writeFileSync(path.join(localBin, 'konoha-native-blocker-cc.js'), '// cc blocker');
  fs.writeFileSync(ccSettingsFile, JSON.stringify({
    hooks: {
      PreToolUse: [{ hooks: [{ type: 'command', command: 'node konoha-native-blocker-cc.js' }] }],
      SessionStart: [{ hooks: [{ type: 'command', command: 'node workflow_reminder.js' }] }, { hooks: [{ type: 'command', command: 'user-cc.sh' }] }]
    }
  }));
  mcpClients.removeCommandCodeConfig(true, { home: tempHome });
  const parsedCcSettings = JSON.parse(fs.readFileSync(ccSettingsFile, 'utf8'));
  assert.strictEqual(parsedCcSettings.hooks.PreToolUse.length, 0, 'M4: PreToolUse blocker removed');
  assert.strictEqual(parsedCcSettings.hooks.SessionStart.length, 1, 'M4: SessionStart workflow_reminder removed while keeping user hook');
  assert.strictEqual(fs.existsSync(path.join(localBin, 'konoha-native-blocker-cc.js')), false, 'M4: blocker script unlinked');

  process.env.HOME = origHome;
} finally {
  fs.rmSync(tempHome, { recursive: true, force: true });
}

console.log('\nAll test_client_disconnect_and_bridge_scope.js tests passed!');
