#!/usr/bin/env node
'use strict';

/**
 * Lazy Konoha tool surface: ordinary OpenCode turns must not carry Konoha MCP
 * schemas, while the /konoha command and its dedicated agent keep them.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const opencodeManager = require(path.join(REPO_ROOT, 'dist', 'src', 'opencode_manager.js'));
const clientCommands = require(path.join(REPO_ROOT, 'dist', 'src', 'client_commands.js'));

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_lazy_tools_'));
const configPath = path.join(home, '.config', 'opencode', 'opencode.json');
const commandPath = path.join(home, '.config', 'opencode', 'command', 'konoha.md');

try {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify({ mcp: {} }, null, 2), 'utf8');

  const setup = opencodeManager.ensureOpenCodeSetup({
    pythonCmd: 'node',
    serverPath: path.join(REPO_ROOT, 'dist', 'src', 'file_tools_mcp.js'),
    silent: true,
    skipDetection: true,
    force: true,
    home
  });
  assert.strictEqual(setup.ok, true, 'OpenCode setup must succeed');

  const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  for (const primary of ['build', 'plan']) {
    assert.strictEqual(
      cfg.agent?.[primary]?.tools?.['konoha_*'],
      false,
      `${primary} must not advertise Konoha MCP tools on ordinary turns`
    );
    assert.strictEqual(cfg.agent?.[primary]?.tools?.['aislop_*'], false, `${primary} must not advertise aislop tools either`);
  }
  assert.strictEqual(cfg.agent?.['konoha-workflow']?.mode, 'primary', 'konoha-workflow must be a primary agent');
  assert.strictEqual(cfg.agent?.['konoha-workflow']?.tools?.['konoha_*'], true, 'konoha-workflow must keep Konoha tools');
  assert.strictEqual(cfg.mcp?.konoha?.enabled, true, 'Konoha MCP server config must stay installed');
  console.log('  ok   build/plan gate Konoha tools, konoha-workflow keeps them');

  // Subagents still receive Konoha tools; gating must not leak into them.
  const genin = cfg.agent?.genin;
  assert.ok(genin, 'genin subagent must stay registered');
  assert.notStrictEqual(genin.tools?.['konoha_*'], false, 'subagents must keep Konoha tools');
  console.log('  ok   subagents are not gated');

  clientCommands.deployKonohaCommands({ home, clients: ['opencode'] });
  const body = fs.readFileSync(commandPath, 'utf8');
  assert.ok(/^agent:\s*konoha-workflow$/m.test(body), '/konoha command must bind the konoha-workflow agent');
  assert.ok(body.includes('konoha.sannin'), '/konoha command must keep the workflow instructions');
  console.log('  ok   /konoha command binds konoha-workflow');

  // Re-running setup must be idempotent and must not duplicate agent entries.
  opencodeManager.ensureOpenCodeSetup({
    pythonCmd: 'node',
    serverPath: path.join(REPO_ROOT, 'dist', 'src', 'file_tools_mcp.js'),
    silent: true,
    skipDetection: true,
    force: true,
    home
  });
  const again = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.strictEqual(again.agent?.['konoha-workflow']?.tools?.['konoha_*'], true, 'second setup must stay gated/idempotent');
  assert.strictEqual(again.agent?.build?.tools?.['konoha_*'], false, 'second setup must keep build gated');
  const pluginPath = path.join(home, '.config', 'opencode', 'plugins', 'konoha.ts');
  assert.ok(fs.existsSync(pluginPath), 'OpenCode setup must deploy ~/.config/opencode/plugins/konoha.ts');
  const pluginSrc = fs.readFileSync(pluginPath, 'utf8');
  assert.ok(pluginSrc.includes('tool.execute.before') && pluginSrc.includes('konohaEvaluateWriteGuard'), 'OpenCode plugin must enforce tool.execute.before and spawn_pending write guard');
  console.log('  ok   setup is idempotent and plugin deployed');

  console.log('\nLazy Konoha tool surface tests passed.\n');
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}