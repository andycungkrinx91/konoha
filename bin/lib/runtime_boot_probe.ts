/**
 * bin/lib/runtime_boot_probe.ts — does the synced runtime actually run?
 *
 * `konoha upgrade` used to verify itself with a version string, which stays
 * green while `~/.konoha/dist/src/file_tools_mcp.js` dies on a missing
 * workspace package (`Cannot find module '@konoha/motion'`, issue #41). This
 * boots both deployed servers (`file_tools_mcp.js` and `server.js`) over stdio
 * independently, classifies stage-specific failures, applies bounded retries for
 * transient startup errors, and guards repeated failures with a persisted
 * circuit breaker (`<runtimeDir>/.boot_probe_circuit.json`).
 */

import { messageOf } from './cli_types.js';
import type { RuntimeBootStage, SmokeOptions, SmokeTestResult } from './runtime_mcp.js';
import {
  evaluateCircuitBeforeProbe,
  recordCircuitFailure,
  recordCircuitSuccess
} from './runtime_boot_circuit.js';
import type { BootProbeCircuitState } from './runtime_boot_circuit.js';

const path = require('path');

/** 15s is enough for a POSIX cold `tools/list` and short enough to never wedge an upgrade. */
const RUNTIME_MCP_BOOT_TIMEOUT_MS = 15000;
/** Windows Defender + NTFS cold-start needs extra headroom on first boot. */
const WINDOWS_RUNTIME_MCP_BOOT_TIMEOUT_MS = 30000;
/** `src/mcp_tool_manifest.json` declares 60+ canonical tools; fewer means a partial load. */
const MIN_RUNTIME_MCP_TOOLS = 60;
const DEFAULT_MAX_TRANSIENT_RETRIES = 2;
const DEFAULT_RETRY_BACKOFF_MS = 250;

type RuntimeBootFailureStage = RuntimeBootStage | 'circuit_open';

interface RuntimeBootResult {
  ok: boolean;
  error?: string;
  toolCount?: number;
  stage?: RuntimeBootFailureStage;
  initializeOk?: boolean;
  durationMs?: number;
  circuitOpen?: boolean;
  circuitState?: BootProbeCircuitState;
  entrypoints?: {
    file_tools_mcp: SmokeTestResult;
    server: SmokeTestResult;
  };
}

interface ProbeRuntimeMcpOptions {
  timeoutMs?: number;
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  explicitRecovery?: boolean;
  failureThreshold?: number;
  cooldownMs?: number;
  nowMs?: number;
  maxRetries?: number;
  retryBackoffMs?: number;
  sleepSync?: (ms: number) => void;
  smokeTest?: (useLauncher?: boolean, opts?: SmokeOptions) => SmokeTestResult;
  probeRunner?: SmokeOptions['probeRunner'];
  killTree?: SmokeOptions['killTree'];
}

function resolveRuntimeBootTimeoutMs(
  options: { timeoutMs?: number; platform?: NodeJS.Platform; env?: Record<string, string | undefined> } = {}
): number {
  if (typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0) {
    return options.timeoutMs;
  }
  const env = options.env ?? process.env;
  const rawEnv = env?.KONOHA_MCP_BOOT_TIMEOUT_MS;
  if (rawEnv !== undefined && String(rawEnv).trim() !== '') {
    const parsed = Number(rawEnv);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.floor(parsed);
    }
  }
  const platform = options.platform ?? process.platform;
  return platform === 'win32' ? WINDOWS_RUNTIME_MCP_BOOT_TIMEOUT_MS : RUNTIME_MCP_BOOT_TIMEOUT_MS;
}

function isTransientBootFailure(result: SmokeTestResult): boolean {
  const err = String(result.error || '');
  if (/Cannot find module|ENOENT|\bmissing\b/i.test(err)) {
    return false;
  }
  if (
    result.stage === 'insufficient_tools'
    || result.stage === 'premature_exit'
    || result.stage === 'missing_initialize'
    || result.stage === 'missing_tools_list'
  ) {
    return false;
  }
  if (result.stage === 'startup_timeout') {
    return true;
  }
  return /\b(?:EBUSY|EAGAIN|ETIMEDOUT)\b/i.test(err);
}

function defaultSleepSync(ms: number): void {
  if (!Number.isFinite(ms) || ms <= 0) return;
  const arr = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(arr, 0, 0, Math.floor(ms));
}

function normalizeEntrypointResult(raw: SmokeTestResult): SmokeTestResult {
  if (raw.ok && typeof raw.toolCount === 'number' && raw.toolCount < MIN_RUNTIME_MCP_TOOLS) {
    return {
      ...raw,
      ok: false,
      stage: 'insufficient_tools',
      error: `tools/list returned ${raw.toolCount} tools (expected at least ${MIN_RUNTIME_MCP_TOOLS})`
    };
  }
  return raw;
}

function probeEntrypointWithRetry(
  smokeFn: (useLauncher?: boolean, opts?: SmokeOptions) => SmokeTestResult,
  smokeOpts: SmokeOptions,
  options: ProbeRuntimeMcpOptions
): SmokeTestResult {
  const maxRetries = typeof options.maxRetries === 'number' && options.maxRetries >= 0
    ? Math.floor(options.maxRetries)
    : DEFAULT_MAX_TRANSIENT_RETRIES;
  const baseBackoffMs = typeof options.retryBackoffMs === 'number' && options.retryBackoffMs >= 0
    ? options.retryBackoffMs
    : DEFAULT_RETRY_BACKOFF_MS;
  const sleepFn = options.sleepSync || defaultSleepSync;

  let lastResult: SmokeTestResult = { ok: false, error: 'probe did not run', stage: 'spawn_error' };
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    lastResult = normalizeEntrypointResult(smokeFn(false, smokeOpts));
    if (lastResult.ok) return lastResult;
    if (!isTransientBootFailure(lastResult) || attempt >= maxRetries) {
      return lastResult;
    }
    const delayMs = baseBackoffMs * (attempt + 1);
    if (delayMs > 0) sleepFn(delayMs);
  }
  return lastResult;
}

function probeRuntimeMcpBoot(runtimeDir: string, options: ProbeRuntimeMcpOptions = {}): RuntimeBootResult {
  const timeoutMs = resolveRuntimeBootTimeoutMs(options);
  const circuitOpts = {
    explicitRecovery: options.explicitRecovery,
    failureThreshold: options.failureThreshold,
    cooldownMs: options.cooldownMs,
    nowMs: options.nowMs
  };
  const gate = evaluateCircuitBeforeProbe(runtimeDir, circuitOpts);
  if (!gate.allowed) {
    return {
      ok: false,
      error: gate.reason || 'boot probe circuit is open',
      stage: 'circuit_open',
      circuitOpen: true,
      circuitState: gate.state
    };
  }

  const fileToolsPath = path.join(runtimeDir, 'dist', 'src', 'file_tools_mcp.js');
  const serverPath = path.join(runtimeDir, 'dist', 'src', 'server.js');
  try {
    const smokeFn = options.smokeTest || (require('./runtime_mcp') as {
      smokeTestKonohaFilesMcp: (useLauncher?: boolean, opts?: SmokeOptions) => SmokeTestResult;
    }).smokeTestKonohaFilesMcp;

    const baseSmokeOpts: SmokeOptions = {
      timeoutMs,
      minTools: MIN_RUNTIME_MCP_TOOLS,
      ...(options.env ? { env: options.env } : {}),
      ...(options.probeRunner ? { probeRunner: options.probeRunner } : {}),
      ...(options.killTree ? { killTree: options.killTree } : {})
    };

    const probeOptions = gate.state.state === 'half-open'
      ? { ...options, maxRetries: 0 }
      : options;

    // Probe BOTH entrypoints independently so diagnostics cover both even when one fails.
    const fileToolsResult = probeEntrypointWithRetry(
      smokeFn,
      { ...baseSmokeOpts, serverPath: fileToolsPath },
      probeOptions
    );
    const serverResult = probeEntrypointWithRetry(
      smokeFn,
      { ...baseSmokeOpts, serverPath },
      probeOptions
    );

    const entrypoints = {
      file_tools_mcp: fileToolsResult,
      server: serverResult
    };

    if (fileToolsResult.ok && serverResult.ok) {
      const minTools = Math.min(fileToolsResult.toolCount || 0, serverResult.toolCount || 0);
      const circuitState = recordCircuitSuccess(runtimeDir, circuitOpts);
      return {
        ok: true,
        toolCount: minTools,
        initializeOk: true,
        entrypoints,
        circuitState
      };
    }

    let errorText: string;
    let stage: RuntimeBootStage | undefined;
    if (!fileToolsResult.ok && !serverResult.ok) {
      errorText = `${fileToolsResult.error || 'file_tools_mcp.js boot failed'}; server.js boot failed: ${serverResult.error || 'unknown error'}`;
      stage = fileToolsResult.stage || serverResult.stage;
    } else if (!fileToolsResult.ok) {
      errorText = fileToolsResult.error || 'file_tools_mcp.js boot failed';
      stage = fileToolsResult.stage;
    } else {
      errorText = `server.js boot failed: ${serverResult.error || 'unknown error'}`;
      stage = serverResult.stage;
    }

    const circuitState = recordCircuitFailure(runtimeDir, { stage, error: errorText }, circuitOpts);
    return {
      ok: false,
      error: errorText,
      ...(stage ? { stage } : {}),
      initializeOk: Boolean(fileToolsResult.initializeOk && serverResult.initializeOk),
      entrypoints,
      circuitState
    };
  } catch (err) {
    const errMsg = messageOf(err);
    const circuitState = recordCircuitFailure(runtimeDir, { stage: 'spawn_error', error: errMsg }, circuitOpts);
    return { ok: false, error: errMsg, stage: 'spawn_error', circuitState };
  }
}

/** One failure string for the upgrade gate, or null when the server boots. */
function runtimeMcpBootFailure(
  runtimeDir: string,
  options: {
    probe?: (dir: string, probeOptions?: ProbeRuntimeMcpOptions) => RuntimeBootResult;
    explicitRecovery?: boolean;
  } = {}
): string | null {
  const probe = options.probe || probeRuntimeMcpBoot;
  let result: RuntimeBootResult;
  try {
    result = options.explicitRecovery !== undefined
      ? probe(runtimeDir, { explicitRecovery: options.explicitRecovery })
      : probe(runtimeDir);
  } catch (err) {
    return `Runtime MCP server failed to boot: ${messageOf(err)}`;
  }
  if (!result.ok) {
    const stageSuffix = result.stage ? ` (stage: ${result.stage})` : '';
    return `Runtime MCP server failed to boot: ${result.error || 'unknown error'}${stageSuffix}`;
  }
  if (typeof result.toolCount === 'number' && result.toolCount < MIN_RUNTIME_MCP_TOOLS) {
    return `Runtime MCP server returned ${result.toolCount} tools (expected at least ${MIN_RUNTIME_MCP_TOOLS})`;
  }
  return null;
}

export {
  RUNTIME_MCP_BOOT_TIMEOUT_MS,
  WINDOWS_RUNTIME_MCP_BOOT_TIMEOUT_MS,
  MIN_RUNTIME_MCP_TOOLS,
  resolveRuntimeBootTimeoutMs,
  isTransientBootFailure,
  probeRuntimeMcpBoot,
  runtimeMcpBootFailure
};
export type { RuntimeBootResult, RuntimeBootFailureStage, ProbeRuntimeMcpOptions };
