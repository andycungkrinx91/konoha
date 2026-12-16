'use strict';
require('./helpers/isolate_db.ts');

/**
 * tests/test_onnx_compute_install.ts — Regression suite for GitHub Issue #62:
 * Auto-detect NVIDIA CUDA GPU vs CPU-only hosts for `onnxruntime-node` installs,
 * automatic CPU fallback on NuGet `ECONNRESET` / socket hang up, and installer script integrity.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const kernel = require('@konoha/kernel');
const upgradePm = require('../dist/bin/lib/upgrade_pm.js');

const ROOT = path.resolve(__dirname, '..');

function run() {
  console.log('Running test_onnx_compute_install (Issue #62)...');

  // CPU-only Linux x64 (no nvidia-smi, no nvcc) -> must fall back to CPU skip env
  const cpuLinux = kernel.detectCudaCapability({
    platform: 'linux',
    arch: 'x64',
    env: {},
    probeCommand: () => null,
    existsSync: () => false
  });
  assert.strictEqual(cpuLinux.mode, 'cpu');
  assert.strictEqual(cpuLinux.hasCudaGpu, false);
  assert.strictEqual(cpuLinux.envOverrides.ONNXRUNTIME_NODE_INSTALL, 'skip');
  assert.strictEqual(cpuLinux.envOverrides.npm_config_onnxruntime_node_install, 'skip');
  assert.strictEqual(cpuLinux.envOverrides.ONNXRUNTIME_NODE_INSTALL_CUDA, 'skip');
  console.log('  ✓ CPU-only Linux x64 automatically sets ONNXRUNTIME_NODE_INSTALL=skip');

  // Linux x64 with NVIDIA RTX GPU + CUDA 12.4 -> keeps GPU CUDA install enabled
  const cuda12Linux = kernel.detectCudaCapability({
    platform: 'linux',
    arch: 'x64',
    env: {},
    probeCommand: (cmd: string, args: string[]) => {
      if (cmd === 'nvidia-smi' && args.includes('--query-gpu=name')) return 'NVIDIA GeForce RTX 4090\n';
      if (cmd === 'nvcc') return 'Cuda compilation tools, release 12.4, V12.4.131\n';
      return null;
    },
    existsSync: (p: string) => p === '/dev/nvidia0' || p.includes('libcuda.so.1')
  });
  assert.strictEqual(cuda12Linux.mode, 'cuda');
  assert.strictEqual(cuda12Linux.hasCudaGpu, true);
  assert.strictEqual(cuda12Linux.gpuName, 'NVIDIA GeForce RTX 4090');
  assert.strictEqual(cuda12Linux.cudaVersion, '12.4');
  assert.deepStrictEqual(cuda12Linux.envOverrides, {});
  console.log('  ✓ NVIDIA CUDA 12+ Linux x64 keeps GPU install enabled');

  // Linux x64 with legacy CUDA 11.8 (< 12) -> falls back to CPU (onnxruntime-node 1.30.0 rejects CUDA 11)
  const cuda11Linux = kernel.detectCudaCapability({
    platform: 'linux',
    arch: 'x64',
    env: {},
    probeCommand: (cmd: string, args: string[]) => {
      if (cmd === 'nvidia-smi' && args.includes('--query-gpu=name')) return 'NVIDIA Tesla T4\n';
      if (cmd === 'nvcc') return 'Cuda compilation tools, release 11.8, V11.8.89\n';
      return null;
    },
    existsSync: () => false
  });
  assert.strictEqual(cuda11Linux.mode, 'cpu');
  assert.strictEqual(cuda11Linux.envOverrides.ONNXRUNTIME_NODE_INSTALL, 'skip');
  console.log('  ✓ Legacy CUDA 11 Linux x64 falls back to CPU safely');

  // Non-linux/x64 platforms (darwin/arm64, win32/x64, linux/arm64) -> no NuGet CUDA download needed
  for (const [platform, arch] of [['darwin', 'arm64'], ['win32', 'x64'], ['linux', 'arm64']]) {
    const res = kernel.detectCudaCapability({ platform, arch, env: {}, probeCommand: () => null, existsSync: () => false });
    assert.strictEqual(res.mode, 'cpu');
    assert.strictEqual(res.cudaRequiredForInstall, false);
  }
  console.log('  ✓ macOS, Windows, and Linux arm64 use bundled CPU platform default');

  // Explicit user overrides are honored without clobbering
  const forcedCuda = kernel.applyOnnxComputeInstallEnv({ ONNXRUNTIME_NODE_INSTALL: 'cuda12' }, {
    platform: 'linux',
    arch: 'x64',
    probeCommand: () => null,
    existsSync: () => false
  });
  assert.strictEqual(forcedCuda.detection.mode, 'cuda');
  assert.strictEqual(forcedCuda.env.ONNXRUNTIME_NODE_INSTALL, 'cuda12');

  const forcedCpu = kernel.applyOnnxComputeInstallEnv({ KONOHA_ONNX_COMPUTE: 'cpu' }, {
    platform: 'linux',
    arch: 'x64',
    probeCommand: () => 'NVIDIA H100',
    existsSync: () => true
  });
  assert.strictEqual(forcedCpu.detection.mode, 'cpu');
  assert.strictEqual(forcedCpu.env.ONNXRUNTIME_NODE_INSTALL, 'skip');
  console.log('  ✓ Explicit ONNXRUNTIME_NODE_INSTALL and KONOHA_ONNX_COMPUTE overrides respected');

  // NuGet CUDA ECONNRESET / socket hang up triggers automatic CPU fallback retry in upgrade_pm
  const nugetResetRaw = [
    'npm error command sh -c node ./script/install',
    'npm error Failed to download from https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime.gpu.linux/1.30.0/microsoft.ml.onnxruntime.gpu.linux.1.30.0.nupkg',
    'npm error Error: read ECONNRESET / socket hang up'
  ].join('\n');
  assert.strictEqual(kernel.isOnnxCudaPostinstallError(nugetResetRaw), true);

  for (const pmName of ['npm', 'pnpm', 'yarn']) {
    const retries = upgradePm.buildInstallRetryAttempts(
      { name: pmName, cmd: pmName, args: ['install', '-g', 'konoha-mcp@latest'] },
      ['install', '-g', 'konoha-mcp@latest'],
      { success: false, error: 'ECONNRESET', rawOutput: nugetResetRaw },
      { isWin: false, spawnEnv: {} }
    );
    const cpuRetry = retries.find((r: { env?: Record<string, string> }) => r.env && r.env.ONNXRUNTIME_NODE_INSTALL === 'skip');
    assert.ok(cpuRetry, `${pmName} must produce an ONNX CPU fallback retry on NuGet ECONNRESET`);
  }
  console.log('  ✓ upgrade_pm automatically retries in CPU mode on NuGet CUDA postinstall ECONNRESET');

  // Installer scripts exist and enforce ONNXRUNTIME_NODE_INSTALL=skip unconditionally
  const shPath = path.join(ROOT, 'scripts', 'install.sh');
  const psPath = path.join(ROOT, 'scripts', 'install.ps1');
  assert.ok(fs.existsSync(shPath), 'scripts/install.sh must exist');
  assert.ok(fs.existsSync(psPath), 'scripts/install.ps1 must exist');
  const shText = fs.readFileSync(shPath, 'utf8');
  const psText = fs.readFileSync(psPath, 'utf8');
  assert.ok(shText.includes('ONNXRUNTIME_NODE_INSTALL=skip'), 'install.sh must set ONNXRUNTIME_NODE_INSTALL=skip');
  assert.ok(shText.includes('npm_config_onnxruntime_node_install=skip'), 'install.sh must set npm_config_onnxruntime_node_install=skip');
  assert.ok(!shText.includes('nvidia-smi'), 'install.sh must not branch on nvidia-smi CUDA NuGet downloads');
  assert.ok(psText.includes("$env:ONNXRUNTIME_NODE_INSTALL = 'skip'"), 'install.ps1 must set ONNXRUNTIME_NODE_INSTALL=skip');
  assert.ok(psText.includes("$env:npm_config_onnxruntime_node_install = 'skip'"), 'install.ps1 must set npm_config_onnxruntime_node_install=skip');
  assert.ok(!psText.includes('nvidia-smi'), 'install.ps1 must not branch on nvidia-smi CUDA NuGet downloads');
  if (process.platform !== 'win32') {
    execFileSync('bash', ['-n', shPath], { stdio: 'pipe' });
  }
  console.log('  ✓ scripts/install.sh and scripts/install.ps1 verified');

  console.log('\nAll test_onnx_compute_install checks passed!');
}

run();
