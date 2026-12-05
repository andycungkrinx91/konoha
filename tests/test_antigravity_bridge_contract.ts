#!/usr/bin/env node
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const antigravity = require('../dist/src/antigravity_manager');

const absentHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-no-ag-'));
try {
  const absent = antigravity.detectAntigravityIde({
    home: absentHome,
    env: {},
    fileExists: () => false,
    commandAvailable: () => false,
  });
  assert.strictEqual(absent.present, false);

  const cliOnly = antigravity.detectAntigravityIde({
    home: absentHome,
    env: {},
    fileExists: (p) => p.includes('antigravity-cli'),
    commandAvailable: () => false,
  });
  assert.strictEqual(cliOnly.present, false);

  const override = antigravity.detectAntigravityIde({
    home: absentHome,
    env: { KONOHA_ANTIGRAVITY_IDE: '1' },
    fileExists: () => false,
    commandAvailable: () => false,
  });
  assert.strictEqual(override.present, true);

  const ide = antigravity.detectAntigravityIde({
    home: absentHome,
    env: {},
    fileExists: (p) => p.endsWith(path.join('antigravity-ide', 'brain')),
    commandAvailable: () => false,
  });
  assert.strictEqual(ide.present, true);
} finally {
  fs.rmSync(absentHome, { recursive: true, force: true });
}

const dbScript = path.join(root, 'packages', 'kernel', 'dist', 'db_bridges.js');
const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-bridge-db-'));
try {
  const env = { ...process.env, HOME: tempHome };
  const result = spawnSync(process.execPath, [dbScript, 'upsert', JSON.stringify({
    name: 'ag-extension',
    provider: 'antigravity-extension',
  })], { cwd: root, env, encoding: 'utf8' });
  assert.strictEqual(result.status, 0, result.stderr);
  const list = spawnSync(process.execPath, [dbScript, 'list'], { cwd: root, env, encoding: 'utf8' });
  assert.strictEqual(list.status, 0, list.stderr);
  const bridges = JSON.parse(list.stdout);
  assert.deepStrictEqual(bridges[0], {
    name: 'ag-extension',
    port: 1313,
    provider: 'antigravity-extension',
    enabled: false,
    targetUrl: 'http://127.0.0.1:1313',
  });

  const invalid = spawnSync(process.execPath, [dbScript, 'upsert', JSON.stringify({
    name: 'bad-extension',
    provider: 'antigravity-extension',
    targetUrl: 'http://example.com:1313',
  })], { cwd: root, env, encoding: 'utf8' });
  assert.notStrictEqual(invalid.status, 0, 'external provider must remain loopback-only');

  const explicitlyEnabled = spawnSync(process.execPath, [dbScript, 'upsert', JSON.stringify({
    name: 'enabled-extension',
    provider: 'antigravity-extension',
    enabled: true,
  })], { cwd: root, env, encoding: 'utf8' });
  assert.strictEqual(explicitlyEnabled.status, 0, explicitlyEnabled.stderr);
  const enabledList = JSON.parse(spawnSync(process.execPath, [dbScript, 'list'], { cwd: root, env, encoding: 'utf8' }).stdout);
  assert.strictEqual(enabledList.find((bridge) => bridge.name === 'enabled-extension').enabled, true);
} finally {
  fs.rmSync(tempHome, { recursive: true, force: true });
}

const cliSource = fs.readFileSync(path.join(root, 'dist', 'bin', 'cli.js'), 'utf8') +
  fs.readFileSync(path.join(root, 'dist', 'bin', 'lib', 'extension.js'), 'utf8');
assert.doesNotMatch(cliSource, /autoInstallKonohaBridgeExtension/);
assert.doesNotMatch(cliSource, /andycungkrinx91\.konoha-bridge/);

const mcpBridgesAppPath = path.join(root, 'apps', 'mcp-server', 'src', 'file_tools_mcp_bridges.ts');
const mcpAppFallbackPath = path.join(root, 'apps', 'mcp-server', 'src', 'file_tools_mcp.ts');
const mcpBridgesPath = path.join(root, 'src', 'file_tools_mcp_bridges.ts');
const mcpFallbackPath = path.join(root, 'src', 'file_tools_mcp.ts');
const mcpSourcePath = [mcpBridgesAppPath, mcpAppFallbackPath, mcpBridgesPath, mcpFallbackPath]
  .find((candidate) => fs.existsSync(candidate)) || path.join(root, 'dist', 'src', 'file_tools_mcp.js');
const mcpSource = fs.readFileSync(mcpSourcePath, 'utf8');
assert.match(mcpSource, /provider !== 'antigravity-extension'/);
assert.match(mcpSource, /provider === 'antigravity-extension'/);

console.log('Antigravity external bridge contract passed.');
