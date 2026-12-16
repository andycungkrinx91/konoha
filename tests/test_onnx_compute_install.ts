'use strict';
require('./helpers/isolate_db.ts');

/**
 * tests/test_onnx_compute_install.ts — Contract suite for Phase 3 (Issue #74):
 * Install-time CUDA probing and NuGet CUDA downloads are retired; all installers
 * and package-manager helpers unconditionally enforce ONNXRUNTIME_NODE_INSTALL=skip,
 * and execution provider selection happens strictly at runtime.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const kernel = require('@konoha/kernel');
const upgradePm = require('../dist/bin/lib/upgrade_pm.js');

const ROOT = path.resolve(__dirname, '..');

function run(): void {
  console.log('Running test_onnx_compute_install (Issue #74 ONNX provider/install contract)...');

  // 1. Retired onnx_compute.ts must not exist and its exports must be removed from @konoha/kernel
  const retiredPath = path.join(ROOT, 'packages', 'kernel', 'src', 'onnx_compute.ts');
  assert.strictEqual(fs.existsSync(retiredPath), false, 'packages/kernel/src/onnx_compute.ts must be retired');

  for (const legacyExport of [
    'detectCudaCapability',
    'applyOnnxComputeInstallEnv',
    'forceOnnxCpuInstallEnv',
    'isOnnxCudaPostinstallError'
  ]) {
    assert.strictEqual(
      Object.prototype.hasOwnProperty.call(kernel, legacyExport),
      false,
      `@konoha/kernel must not export retired ${legacyExport}`
    );
  }
  console.log('  ✓ onnx_compute.ts retired and legacy exports removed from @konoha/kernel');

  // 2. Installer scripts and runtime modules must not contain nvidia-smi ONNX mode detection or NuGet CUDA downloads
  const shPath = path.join(ROOT, 'scripts', 'install.sh');
  const psPath = path.join(ROOT, 'scripts', 'install.ps1');
  const upgradePmPath = path.join(ROOT, 'bin', 'lib', 'upgrade_pm.ts');
  const deployInstallerPath = path.join(ROOT, 'src', 'deploy_installer.ts');
  const doctorRuntimePath = path.join(ROOT, 'bin', 'commands', 'doctor_runtime.ts');

  for (const filePath of [shPath, psPath, upgradePmPath, deployInstallerPath, doctorRuntimePath]) {
    assert.ok(fs.existsSync(filePath), `${path.relative(ROOT, filePath)} must exist`);
    const text = fs.readFileSync(filePath, 'utf8');
    assert.ok(!text.includes('nvidia-smi'), `${path.relative(ROOT, filePath)} must not contain nvidia-smi probing`);
    assert.ok(!text.includes('api.nuget.org'), `${path.relative(ROOT, filePath)} must not reference NuGet CUDA downloads`);
    assert.ok(!text.includes('detectCudaCapability'), `${path.relative(ROOT, filePath)} must not reference detectCudaCapability`);
    assert.ok(!text.includes('forceOnnxCpuInstallEnv'), `${path.relative(ROOT, filePath)} must not reference forceOnnxCpuInstallEnv`);
    assert.ok(!text.includes('isOnnxCudaPostinstallError'), `${path.relative(ROOT, filePath)} must not reference isOnnxCudaPostinstallError`);
  }

  const shText = fs.readFileSync(shPath, 'utf8');
  const psText = fs.readFileSync(psPath, 'utf8');
  assert.ok(shText.includes('ONNXRUNTIME_NODE_INSTALL=skip'), 'install.sh must set ONNXRUNTIME_NODE_INSTALL=skip');
  assert.ok(shText.includes('npm_config_onnxruntime_node_install=skip'), 'install.sh must set npm_config_onnxruntime_node_install=skip');
  assert.ok(psText.includes("$env:ONNXRUNTIME_NODE_INSTALL = 'skip'"), 'install.ps1 must set ONNXRUNTIME_NODE_INSTALL=skip');
  assert.ok(psText.includes("$env:npm_config_onnxruntime_node_install = 'skip'"), 'install.ps1 must set npm_config_onnxruntime_node_install=skip');

  const upgradePmText = fs.readFileSync(upgradePmPath, 'utf8');
  const deployInstallerText = fs.readFileSync(deployInstallerPath, 'utf8');
  for (const [name, text] of [['bin/lib/upgrade_pm.ts', upgradePmText], ['src/deploy_installer.ts', deployInstallerText]]) {
    assert.ok(text.includes('withOnnxInstallSkipEnv'), `${name} must define/use withOnnxInstallSkipEnv`);
    assert.ok(text.includes("ONNXRUNTIME_NODE_INSTALL: 'skip'"), `${name} must set ONNXRUNTIME_NODE_INSTALL=skip`);
    assert.ok(text.includes("npm_config_onnxruntime_node_install: 'skip'"), `${name} must set npm_config_onnxruntime_node_install=skip`);
    assert.ok(text.includes("ONNXRUNTIME_NODE_INSTALL_CUDA: 'skip'"), `${name} must set ONNXRUNTIME_NODE_INSTALL_CUDA=skip`);
    assert.ok(text.includes("npm_config_onnxruntime_node_install_cuda: 'skip'"), `${name} must set npm_config_onnxruntime_node_install_cuda=skip`);
  }

  const doctorRuntimeText = fs.readFileSync(doctorRuntimePath, 'utf8');
  assert.ok(doctorRuntimeText.includes('getRuntimeStatus'), 'doctor_runtime.ts must use getRuntimeStatus()');

  if (process.platform !== 'win32') {
    execFileSync('bash', ['-n', shPath], { stdio: 'pipe' });
  }
  console.log('  ✓ installers, upgrade_pm, deploy_installer, and doctor_runtime verified');

  // 3. upgrade_pm.buildPmSpawnEnv unconditionally sets ONNX skip env and buildInstallRetryAttempts has no CUDA retry branch
  const installEnv = upgradePm.buildPmSpawnEnv();
  assert.strictEqual(installEnv.ONNXRUNTIME_NODE_INSTALL, 'skip');
  assert.strictEqual(installEnv.npm_config_onnxruntime_node_install, 'skip');
  assert.strictEqual(installEnv.ONNXRUNTIME_NODE_INSTALL_CUDA, 'skip');
  assert.strictEqual(installEnv.npm_config_onnxruntime_node_install_cuda, 'skip');

  const nugetResetRaw = [
    'npm error command sh -c node ./script/install',
    'npm error Failed to download from https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime.gpu.linux/1.30.0/microsoft.ml.onnxruntime.gpu.linux.1.30.0.nupkg',
    'npm error Error: read ECONNRESET / socket hang up'
  ].join('\n');
  const retries = upgradePm.buildInstallRetryAttempts(
    { name: 'npm', cmd: 'npm', args: ['install', '-g', 'konoha-mcp@latest'] },
    ['install', '-g', 'konoha-mcp@latest'],
    { success: false, error: 'ECONNRESET', rawOutput: nugetResetRaw },
    { isWin: false, spawnEnv: {} }
  );
  assert.strictEqual(
    retries.some((r: { labelSuffix?: string }) => String(r.labelSuffix || '').includes('ONNX CPU fallback')),
    false,
    'upgrade_pm must not emit legacy ONNX CPU fallback retry branch'
  );
  console.log('  ✓ upgrade_pm.buildInstallEnv and retry behavior verified');

  console.log('\nAll test_onnx_compute_install checks passed!');
}

run();
