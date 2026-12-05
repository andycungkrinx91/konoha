#!/usr/bin/env node
'use strict';

/**
 * tests/test_forma_auto_install.ts
 *
 * Verifies automatic `forma-3d` installation & upgrade handling (mirroring RTK):
 * - Skip/disable env flags (`KONOHA_SKIP_FORMA_INSTALL`, `KONOHA_FORMA_DISABLE`)
 * - Managed prefix binary discovery (`~/.konoha/tools/forma/node_modules/.bin/forma-3d`)
 * - Non-blocking offline/failure fallback to `npx -y forma-3d` on fresh install and upgrade
 * - Wiring into `bin/commands/init.ts`, `bin/commands/upgrade.ts`, and `blender_installer.ts`
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  ensureFormaInstalled,
  refreshForma,
  findManagedFormaBinary,
  isFormaInstalled,
  resolveInstalledFormaBinary
} = require('../dist/src/forma_installer');
const { getFormaStatus } = require('../dist/src/mcp/three_asset/forma_engine');
const { getToolchainStatus } = require('../dist/src/mcp/three_asset/blender_installer');

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-forma-installer-'));

function cleanup(): void {
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
}

function runTests(): void {
  console.log('Running test_forma_auto_install.ts...');

  // Skip and disable flags short-circuit without shelling out
  process.env.KONOHA_SKIP_FORMA_INSTALL = '1';
  try {
    const skipped = ensureFormaInstalled(true, { prefixDir: path.join(TMP_ROOT, 'skip-prefix') });
    assert.strictEqual(skipped.ok, false);
    assert.strictEqual(skipped.reason, 'skipped');
    assert.strictEqual(skipped.mode, 'skipped');
  } finally {
    delete process.env.KONOHA_SKIP_FORMA_INSTALL;
  }

  process.env.KONOHA_FORMA_DISABLE = '1';
  try {
    const disabled = ensureFormaInstalled(true, { prefixDir: path.join(TMP_ROOT, 'dis-prefix') });
    assert.strictEqual(disabled.ok, false);
    assert.strictEqual(disabled.reason, 'disabled');
    assert.strictEqual(disabled.mode, 'disabled');
    const disabledRefresh = refreshForma(true, { prefixDir: path.join(TMP_ROOT, 'dis-prefix') });
    assert.strictEqual(disabledRefresh.ok, false);
    assert.strictEqual(disabledRefresh.reason, 'disabled');
  } finally {
    delete process.env.KONOHA_FORMA_DISABLE;
  }
  console.log('  ✓ Skip and disable environment flags verified');

  // Managed prefix binary discovery + forma_engine integration
  const managedPrefix = path.join(TMP_ROOT, 'managed-forma');
  const managedBinDir = path.join(managedPrefix, 'node_modules', '.bin');
  fs.mkdirSync(managedBinDir, { recursive: true });
  const binName = process.platform === 'win32' ? 'forma-3d.cmd' : 'forma-3d';
  const fakeBinPath = path.join(managedBinDir, binName);
  fs.writeFileSync(fakeBinPath, '#!/bin/sh\necho ok\n', { mode: 0o755 });

  assert.strictEqual(findManagedFormaBinary(managedPrefix), fakeBinPath);
  assert.strictEqual(resolveInstalledFormaBinary(managedPrefix), fakeBinPath);
  assert.strictEqual(isFormaInstalled(managedPrefix), true);

  const already = ensureFormaInstalled(true, { prefixDir: managedPrefix });
  assert.strictEqual(already.ok, true);
  assert.strictEqual(already.reason, 'already-installed');
  assert.strictEqual(already.binaryPath, fakeBinPath);

  const prevToolsEnv = process.env.KONOHA_FORMA_TOOLS_DIR;
  process.env.KONOHA_FORMA_TOOLS_DIR = managedPrefix;
  try {
    const status = getFormaStatus();
    assert.strictEqual(status.available, true);
    assert.strictEqual(status.installed, true);
    assert.strictEqual(status.mode, 'native_bin');
    assert.strictEqual(status.command, fakeBinPath);
  } finally {
    if (prevToolsEnv === undefined) delete process.env.KONOHA_FORMA_TOOLS_DIR;
    else process.env.KONOHA_FORMA_TOOLS_DIR = prevToolsEnv;
  }
  console.log('  ✓ Managed prefix binary detection and forma_engine pickup verified');

  // Failing/offline npm install returns non-blocking npx fallback (never throws)
  const failPrefix = path.join(TMP_ROOT, 'offline-prefix');
  const failedInstall = ensureFormaInstalled(true, {
    prefixDir: failPrefix,
    npmBin: path.join(TMP_ROOT, 'nonexistent-npm-binary')
  });
  assert.strictEqual(failedInstall.ok, false);
  assert.strictEqual(failedInstall.reason, 'forma-install-failed');
  assert.ok(failedInstall.error && failedInstall.error.length > 0, 'Failure must include diagnostic error');
  assert.ok(
    failedInstall.mode === 'npx_fallback' || failedInstall.mode === 'failed',
    'Offline install must degrade cleanly to npx_fallback or failed'
  );

  // Refresh failure preserves existing managed binary cleanly
  const refreshWithExisting = refreshForma(true, {
    prefixDir: managedPrefix,
    npmBin: path.join(TMP_ROOT, 'nonexistent-npm-binary')
  });
  assert.strictEqual(refreshWithExisting.ok, true, 'Refresh failure must preserve existing installed binary');
  assert.strictEqual(refreshWithExisting.binaryPath, fakeBinPath);
  console.log('  ✓ Non-blocking offline fallback and upgrade preservation verified');

  // Toolchain status exposes forma_3d component for Web UI /3d/setup
  const toolchain = getToolchainStatus();
  assert.ok(toolchain.components && toolchain.components.forma_3d, 'Toolchain status must include components.forma_3d');
  assert.strictEqual(toolchain.components.forma_3d.name, 'Forma (forma-3d / forma-mcp)');
  assert.strictEqual(typeof toolchain.components.forma_3d.available, 'boolean');

  // Fresh install and upgrade entrypoints wire forma_installer
  const initSrc = fs.readFileSync(path.resolve(__dirname, '../bin/commands/init.ts'), 'utf8');
  const upgradeSrc = fs.readFileSync(path.resolve(__dirname, '../bin/commands/upgrade.ts'), 'utf8');
  assert.ok(initSrc.includes('deployFormaEngine') && initSrc.includes('forma_installer'), 'init.ts must invoke forma_installer');
  assert.ok(upgradeSrc.includes('forma_installer') && upgradeSrc.includes('refreshForma'), 'upgrade.ts must invoke refreshForma');
  console.log('  ✓ Init, upgrade, and toolchain status wiring verified');
}

try {
  runTests();
  console.log('All test_forma_auto_install assertions passed cleanly!');
} finally {
  cleanup();
}
