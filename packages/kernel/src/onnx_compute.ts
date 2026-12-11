'use strict';

/**
 * packages/kernel/src/onnx_compute.ts — Install-time & runtime CUDA GPU detection
 * for `onnxruntime-node` (GitHub Issue #62).
 *
 * `onnxruntime-node` 1.30.0 ships prebuilt CPU binaries for every OS/arch, but its
 * `postinstall` script defaults to downloading ~250 MB of CUDA 12 EP `.so` files
 * from NuGet on `linux/x64` even when no NVIDIA GPU or CUDA runtime exists.
 *
 * This module detects NVIDIA CUDA capability deterministically:
 *  - CPU-only or non-CUDA iGPU hosts -> sets `ONNXRUNTIME_NODE_INSTALL=skip`
 *    (and npm_config equivalents) so installs complete reliably on CPU.
 *  - NVIDIA CUDA hosts -> preserves CUDA EP install, with explicit CPU fallback
 *    helpers when NuGet drops the connection (`ECONNRESET` / socket hang up).
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import { spawnSync } from 'node:child_process';

export type OnnxComputeMode = 'cpu' | 'cuda';
export type OnnxDetectionSource = 'env_override' | 'platform_default' | 'cuda_probe' | 'cpu_fallback';

export interface CudaDetectionResult {
  mode: OnnxComputeMode;
  hasCudaGpu: boolean;
  cudaRequiredForInstall: boolean;
  gpuName: string | null;
  cudaVersion: string | null;
  source: OnnxDetectionSource;
  reason: string;
  envOverrides: Record<string, string>;
}

export interface DetectCudaOptions {
  env?: NodeJS.ProcessEnv;
  platform?: string;
  arch?: string;
  probeCommand?: (cmd: string, args: string[]) => string | null;
  existsSync?: (filePath: string) => boolean;
}

const LINUX_CUDA_LIB_PATHS: readonly string[] = [
  '/usr/lib/x86_64-linux-gnu/libcuda.so.1',
  '/usr/lib64/libcuda.so.1',
  '/usr/lib/libcuda.so.1',
  '/usr/local/cuda/lib64/libcudart.so',
  '/usr/local/cuda-12/lib64/libcudart.so'
];

const CPU_SKIP_ENV: Readonly<Record<string, string>> = Object.freeze({
  ONNXRUNTIME_NODE_INSTALL: 'skip',
  npm_config_onnxruntime_node_install: 'skip',
  ONNXRUNTIME_NODE_INSTALL_CUDA: 'skip',
  npm_config_onnxruntime_node_install_cuda: 'skip'
});

const ONNX_CUDA_POSTINSTALL_ERR_RE = new RegExp(
  [
    'Microsoft\\.ML\\.OnnxRuntime\\.Gpu',
    'api\\.nuget\\.org',
    'libonnxruntime_providers_cuda',
    'onnxruntime-node[^\\n]*postinstall',
    'onnxruntime-node[^\\n]*script[\\\\/]install',
    'Failed to download from https?:\\/\\/[^\\s]*nuget',
    'CUDA 11 is no longer supported'
  ].join('|'),
  'i'
);

const ONNX_NETWORK_RESET_RE = /ECONNRESET|socket hang up|ETIMEDOUT|ESOCKETTIMEDOUT|EAI_AGAIN|Failed to download/i;

function defaultProbeCommand(cmd: string, args: string[]): string | null {
  try {
    const res = spawnSync(cmd, args, {
      encoding: 'utf8',
      timeout: 2500,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    if (res.error || res.status !== 0 || !res.stdout) return null;
    const trimmed = res.stdout.trim();
    return trimmed || null;
  } catch {
    return null;
  }
}

function parseCudaVersionFromText(text: string | null): string | null {
  if (!text) return null;
  const smiMatch = text.match(/CUDA Version:\s*(\d+(?:\.\d+)?)/i);
  if (smiMatch?.[1]) return smiMatch[1];
  const nvccMatch = text.match(/release\s+(\d+(?:\.\d+)?)/i);
  if (nvccMatch?.[1]) return nvccMatch[1];
  return null;
}

function parseExplicitEnvOverride(env: NodeJS.ProcessEnv): CudaDetectionResult | null {
  const ortFlag = String(
    env.ONNXRUNTIME_NODE_INSTALL ??
    env.npm_config_onnxruntime_node_install ??
    env.ONNXRUNTIME_NODE_INSTALL_CUDA ??
    env.npm_config_onnxruntime_node_install_cuda ??
    ''
  ).trim().toLowerCase();

  if (ortFlag === 'skip') {
    return {
      mode: 'cpu',
      hasCudaGpu: false,
      cudaRequiredForInstall: false,
      gpuName: null,
      cudaVersion: null,
      source: 'env_override',
      reason: 'Explicit ONNXRUNTIME_NODE_INSTALL=skip override active.',
      envOverrides: { ...CPU_SKIP_ENV }
    };
  }
  if (ortFlag === 'cuda12' || ortFlag === 'true' || ortFlag === '1' || ortFlag === 'on' || ortFlag === 'v12') {
    return {
      mode: 'cuda',
      hasCudaGpu: true,
      cudaRequiredForInstall: true,
      gpuName: null,
      cudaVersion: '12',
      source: 'env_override',
      reason: `Explicit ONNXRUNTIME_NODE_INSTALL=${ortFlag} override active.`,
      envOverrides: {}
    };
  }

  const konohaCompute = String(env.KONOHA_ONNX_COMPUTE || '').trim().toLowerCase();
  if (konohaCompute === 'cpu') {
    return {
      mode: 'cpu',
      hasCudaGpu: false,
      cudaRequiredForInstall: false,
      gpuName: null,
      cudaVersion: null,
      source: 'env_override',
      reason: 'Explicit KONOHA_ONNX_COMPUTE=cpu override active.',
      envOverrides: { ...CPU_SKIP_ENV }
    };
  }
  if (konohaCompute === 'cuda' || konohaCompute === 'gpu') {
    return {
      mode: 'cuda',
      hasCudaGpu: true,
      cudaRequiredForInstall: true,
      gpuName: null,
      cudaVersion: null,
      source: 'env_override',
      reason: `Explicit KONOHA_ONNX_COMPUTE=${konohaCompute} override active.`,
      envOverrides: {}
    };
  }
  return null;
}

/**
 * Detect whether the current host has an NVIDIA CUDA GPU suitable for
 * `onnxruntime-node`'s Linux x64 CUDA 12 execution provider download.
 */
export function detectCudaCapability(options: DetectCudaOptions = {}): CudaDetectionResult {
  const env = options.env || process.env;
  const override = parseExplicitEnvOverride(env);
  if (override) return override;

  const platform = options.platform || os.platform();
  const arch = options.arch || os.arch();
  const target = `${platform}/${arch}`;

  // Only `linux/x64` triggers onnxruntime-node's NuGet CUDA 12 postinstall download.
  if (target !== 'linux/x64') {
    return {
      mode: 'cpu',
      hasCudaGpu: false,
      cudaRequiredForInstall: false,
      gpuName: null,
      cudaVersion: null,
      source: 'platform_default',
      reason: `Platform ${target} uses bundled ONNX Runtime binaries without NuGet CUDA download.`,
      envOverrides: {}
    };
  }

  const probe = options.probeCommand || defaultProbeCommand;
  const exists = options.existsSync || fs.existsSync;

  const gpuOut = probe('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader']);
  const gpuName = gpuOut ? (gpuOut.split(/\r?\n/).map((s) => s.trim()).find(Boolean) || null) : null;

  if (!gpuName) {
    return {
      mode: 'cpu',
      hasCudaGpu: false,
      cudaRequiredForInstall: false,
      gpuName: null,
      cudaVersion: null,
      source: 'cuda_probe',
      reason: 'No NVIDIA GPU detected via nvidia-smi on linux/x64; falling back to bundled CPU ONNX Runtime.',
      envOverrides: { ...CPU_SKIP_ENV }
    };
  }

  const nvccOut = probe('nvcc', ['--version']);
  const smiBanner = nvccOut ? null : probe('nvidia-smi', []);
  const cudaVersion = parseCudaVersionFromText(nvccOut) || parseCudaVersionFromText(smiBanner);
  const majorCuda = cudaVersion ? parseInt(cudaVersion.split('.')[0], 10) : NaN;
  const hasCudaLib = exists('/dev/nvidia0') && LINUX_CUDA_LIB_PATHS.some((p) => {
    try { return exists(p); } catch { return false; }
  });

  if (Number.isFinite(majorCuda) && majorCuda < 12) {
    return {
      mode: 'cpu',
      hasCudaGpu: false,
      cudaRequiredForInstall: false,
      gpuName,
      cudaVersion,
      source: 'cuda_probe',
      reason: `Detected ${gpuName} with CUDA ${cudaVersion} (< 12 required by onnxruntime-node 1.30.0); falling back to CPU.`,
      envOverrides: { ...CPU_SKIP_ENV }
    };
  }

  if (cudaVersion || hasCudaLib) {
    return {
      mode: 'cuda',
      hasCudaGpu: true,
      cudaRequiredForInstall: true,
      gpuName,
      cudaVersion,
      source: 'cuda_probe',
      reason: `Detected NVIDIA GPU (${gpuName}${cudaVersion ? `, CUDA ${cudaVersion}` : ''}); keeping CUDA EP install enabled.`,
      envOverrides: {}
    };
  }

  return {
    mode: 'cpu',
    hasCudaGpu: false,
    cudaRequiredForInstall: false,
    gpuName,
    cudaVersion: null,
    source: 'cuda_probe',
    reason: `Detected ${gpuName} without usable CUDA runtime libraries; falling back to bundled CPU ONNX Runtime.`,
    envOverrides: { ...CPU_SKIP_ENV }
  };
}

/**
 * Apply detected CPU/CUDA `onnxruntime-node` install environment variables
 * onto a child process environment without clobbering explicit user overrides.
 */
export function applyOnnxComputeInstallEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  options: Omit<DetectCudaOptions, 'env'> = {}
): { env: NodeJS.ProcessEnv; detection: CudaDetectionResult } {
  const detection = detectCudaCapability({ ...options, env: baseEnv });
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  for (const [k, v] of Object.entries(detection.envOverrides)) {
    if (!env[k]) env[k] = v;
  }
  return { env, detection };
}

/**
 * Force CPU-only `onnxruntime-node` install env vars for automatic fallback
 * retries when a CUDA-host NuGet download fails with `ECONNRESET` / timeout.
 */
export function forceOnnxCpuInstallEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...baseEnv, ...CPU_SKIP_ENV };
}

/**
 * Return true when package-manager output indicates `onnxruntime-node`'s
 * NuGet CUDA provider postinstall failed (so the caller can retry in CPU mode).
 */
export function isOnnxCudaPostinstallError(rawOutput: string): boolean {
  if (!rawOutput) return false;
  if (ONNX_CUDA_POSTINSTALL_ERR_RE.test(rawOutput)) return true;
  return /onnxruntime-node/i.test(rawOutput) && ONNX_NETWORK_RESET_RE.test(rawOutput);
}
