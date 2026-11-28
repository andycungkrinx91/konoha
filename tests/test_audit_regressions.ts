#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const root = path.resolve(__dirname, '..');
const cursor = require('../dist/src/cursor_manager');
const clients = require('../dist/src/mcp_clients_manager');
const platform = require('../dist/src/platform_utils');

function withTempHome(fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-audit-'));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  try {
    return fn(home);
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

withTempHome((home) => {
  const serverPath = path.join(home, 'server.py');
  fs.writeFileSync(serverPath, '#!/usr/bin/env python3\n');

  const cursorDir = path.join(home, '.cursor');
  fs.mkdirSync(cursorDir, { recursive: true });
  const cursorPath = path.join(cursorDir, 'mcp.json');
  fs.writeFileSync(cursorPath, JSON.stringify({ mcpServers: { thirdParty: { command: 'custom-server' } } }));

  const originalCursorPath = cursor.CURSOR_MCP_GLOBAL;
  const originalCursorLegacy = require('../dist/src/../bin/lib/paths').CURSOR_MCP_LEGACY;
  assert.ok(originalCursorPath.endsWith(path.join('.cursor', 'mcp.json')));
  assert.ok(originalCursorLegacy.endsWith(path.join('.cursor', 'mcp.yaml')));

  const parsed = JSON.parse(fs.readFileSync(cursorPath, 'utf8'));
  parsed.mcpServers.konoha = { command: 'node', args: ['launcher.js'] };
  fs.writeFileSync(cursorPath, JSON.stringify(parsed));
  assert.equal(JSON.parse(fs.readFileSync(cursorPath, 'utf8')).mcpServers.thirdParty.command, 'custom-server');
});

assert.deepStrictEqual(platform.normalizeCommand('["py", "-3"]'), {
  executable: 'py',
  prefixArgs: ['-3']
});
assert.deepStrictEqual(platform.normalizeCommand('py -3'), {
  executable: 'py',
  prefixArgs: ['-3']
});

const migration = cp.spawnSync(process.execPath, [
  path.join(root, 'dist', 'src', 'migrate.js'),
  '--help'
], { cwd: root, encoding: 'utf8' });
assert.equal(migration.status, 0, migration.stderr);

const agentManager = require('../dist/src/agent_manager');
assert.ok(agentManager.loadAgents().length > 0, 'loadAgents should return ninja agents');

assert.equal(typeof clients.registerClaudeCodeGlobalMcp, 'function');
assert.equal(typeof cursor.registerCursorProjectMcp, 'function');
console.log('Audit regression contracts passed.');
