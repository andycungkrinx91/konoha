#!/usr/bin/env node
'use strict';

/**
 * tests/test_rtk_cross_client.js — Cross-client RTK verification test across all 6 clients:
 * Antigravity, Claude Code, Cursor, OpenCode, CommandCode, and Codex.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
// HOME first: os.homedir() reads USERPROFILE on win32 and would point at the
// real profile while the deployment code writes under HOME.
const HOME = process.env.HOME || process.env.USERPROFILE || os.homedir();

async function run() {
  console.log('Running test_rtk_cross_client tests...');

  // RTK binary detection
  const { getRtkCommand, isRtkInstalled } = require('../dist/src/platform_utils');
  const rtkCmd = getRtkCommand();
  const installed = isRtkInstalled();
  if (!installed) {
    // `rtk` is a third-party binary CI cannot install. Rule deployment below is a static
    // template copy that does not need it, so only the detection assertion is skipped.
    console.log('skip: RTK binary detection (rtk is not installed on this host)');
  } else {
    assert.ok(rtkCmd, 'RTK is installed but getRtkCommand() returned null');
    console.log('✓ RTK binary detection passed:', rtkCmd);
  }

  // Antigravity RTK deployment
  const { deployAntigravityRtkRule } = require('../dist/src/antigravity_manager');
  const resAgy = deployAntigravityRtkRule(true);
  assert.ok(resAgy && resAgy.ok, 'Antigravity RTK deployment failed: ' + JSON.stringify(resAgy));
  const agyCliRule = path.join(HOME, '.gemini', 'antigravity-cli', 'rules', 'rtk.md');
  assert.ok(
    fs.existsSync(agyCliRule),
    `Antigravity CLI rule missing at ${agyCliRule} (deployed=${resAgy.deployed}, HOME=${HOME})`
  );
  assert.ok(fs.existsSync(path.join(HOME, '.gemini', 'antigravity-ide', 'rules', 'rtk.md')));
  console.log('✓ Antigravity RTK deployment passed');

  // Claude Code RTK deployment
  const { deployClaudeCodeRtkRule, initRtkHook } = require('../dist/src/mcp_clients_manager');
  const r1 = deployClaudeCodeRtkRule(true);
  const r2 = initRtkHook(true);
  assert.ok(r1 && r1.ok, 'Claude Code RTK deployment failed');
  assert.ok(fs.existsSync(path.join(HOME, '.claude', 'rules', 'rtk.md')));
  // `rtk init` is the one step that genuinely needs the binary; it must report
  // that rather than claim a success it did not perform.
  if (installed) {
    assert.ok(r2 && r2.ok, 'Claude Code RTK hook init failed');
  } else {
    assert.strictEqual(r2 && r2.reason, 'rtk-not-installed');
  }
  console.log('✓ Claude Code RTK deployment passed');

  // Cursor RTK deployment
  const { deployCursorRtkRule } = require('../dist/src/cursor_manager');
  const resCursor = deployCursorRtkRule(true);
  assert.ok(resCursor && resCursor.ok, 'Cursor RTK deployment failed');
  assert.ok(fs.existsSync(path.join(HOME, '.cursor', 'rules', 'rtk.mdc')));
  console.log('✓ Cursor RTK deployment passed');

  // OpenCode RTK deployment
  const { deployOpenCodeRtkRule } = require('../dist/src/opencode_manager');
  const resOpenCode = deployOpenCodeRtkRule(true);
  assert.ok(resOpenCode && resOpenCode.ok, 'OpenCode RTK deployment failed');
  const opencodeRule1 = path.join(HOME, '.config', 'opencode', 'rules', 'rtk.md');
  const opencodeRule2 = path.join(HOME, '.opencode', 'rules', 'rtk.md');
  assert.ok(fs.existsSync(opencodeRule1) || fs.existsSync(opencodeRule2));
  console.log('✓ OpenCode RTK deployment passed');

  // CommandCode RTK deployment
  const { deployCommandCodeRtkRule, registerCommandCodePermissions } = require('../dist/src/mcp_clients_manager');
  const resCc = deployCommandCodeRtkRule(true);
  registerCommandCodePermissions(true);
  assert.ok(resCc && resCc.ok, 'CommandCode RTK deployment failed');
  assert.ok(fs.existsSync(path.join(HOME, '.commandcode', 'rules', 'rtk.md')));
  console.log('✓ CommandCode RTK deployment passed');

  // Codex RTK deployment
  const { deployCodexRtkRule } = require('../dist/src/codex_manager');
  const resCodex = deployCodexRtkRule(true);
  assert.ok(resCodex && resCodex.ok, 'Codex RTK deployment failed');
  assert.ok(fs.existsSync(path.join(HOME, '.codex', 'rules', 'rtk.md')));
  console.log('✓ Codex RTK deployment passed');

  // RTK contract in rules and prompts
  const geminiRule = fs.readFileSync(path.join(ROOT, 'GEMINI.md'), 'utf-8');
  assert.ok(geminiRule.includes('RTK is mandatory'));
  assert.ok(geminiRule.includes('prefix shell commands with `rtk`'));
  const { getClientContract } = require('../dist/src/agent_contract');
  const fullContract = getClientContract('antigravity');
  assert.ok(fullContract.includes('prefix shell/command execution with `rtk`'));
  console.log('✓ RTK contract in rules and prompts passed');

  console.log('\nAll test_rtk_cross_client tests passed!');
}

if (require.main === module) {
  run().catch(err => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { run };
