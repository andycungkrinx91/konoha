// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const extensionLib = require('../dist/bin/lib/extension');
const bridgeGateway = require('../dist/src/bridge/gateway');
const bridgeContext = require('../dist/src/bridge/context');

function run() {
  // Verify konoha-bridge VSIX auto-install functions are completely removed
  assert.strictEqual(extensionLib.autoInstallKonohaBridgeExtension, undefined, 'autoInstallKonohaBridgeExtension must be removed');
  assert.strictEqual(extensionLib.installExtensionViaCli, undefined, 'installExtensionViaCli must be removed');

  // Verify VSIX binary asset is removed
  const vsixAsset = path.resolve(__dirname, '..', 'assets', 'konoha-bridge-1.7.0.vsix');
  assert.strictEqual(fs.existsSync(vsixAsset), false, 'assets/konoha-bridge-1.7.0.vsix must be removed');

  // Verify local OpenAI-compatible Proxy Gateway is intact and functional
  assert.strictEqual(typeof bridgeGateway.startGateway, 'function', 'startGateway must be preserved');
  assert.strictEqual(typeof bridgeGateway.stopGateway, 'function', 'stopGateway must be preserved');
  assert.strictEqual(typeof bridgeContext.createContext, 'function', 'createContext must be preserved');

  const ctx = bridgeContext.createContext();
  assert.ok(ctx.sessionId, 'Bridge context must have sessionId');
  assert.strictEqual(typeof ctx.DEDUP_WINDOW_MS, 'number');

  // Verify all critical bridge handler files exist in src/bridge/ (.ts) and dist/src/bridge/ (.js)
  const bridgeSrcDir = path.resolve(__dirname, '..', 'src', 'bridge');
  const bridgeDistDir = path.resolve(__dirname, '..', 'dist', 'src', 'bridge');
  const requiredBridgeModules = [
    'gateway',
    'context',
    'server',
    'manager',
    'handlers/openai',
    'handlers/anthropic',
    'handlers/gemini',
    'handlers/proxy'
  ];

  for (const rel of requiredBridgeModules) {
    assert.ok(fs.existsSync(path.join(bridgeSrcDir, `${rel}.ts`)), `src/bridge/${rel}.ts must exist and be preserved`);
    assert.strictEqual(fs.existsSync(path.join(bridgeSrcDir, `${rel}.js`)), false, `src/bridge/${rel}.js shim must not exist`);
    assert.ok(fs.existsSync(path.join(bridgeDistDir, `${rel}.js`)), `dist/src/bridge/${rel}.js must exist after build:ts`);
  }

  console.log('✓ test_bridge_removal_proxy_preserved passed');
}

run();
