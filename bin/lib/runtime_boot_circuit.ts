/**
 * bin/lib/runtime_boot_circuit.ts — persisted circuit-breaker state machine
 * for runtime MCP boot verification (`<runtimeDir>/.boot_probe_circuit.json`).
 *
 * Transitions:
 *   closed -> open (after `failureThreshold` consecutive failures, default 3)
 *   open -> half-open (on `explicitRecovery: true` or after `cooldownMs`)
 *   half-open -> closed (only after complete boot verification succeeds)
 *   half-open -> open (immediately if the recovery probe fails)
 */

const fs = require('fs');
const path = require('path');
const { swallow } = require('@konoha/kernel');

type CircuitStateName = 'closed' | 'open' | 'half-open';

const BOOT_CIRCUIT_FILENAME = '.boot_probe_circuit.json';
const DEFAULT_CIRCUIT_FAILURE_THRESHOLD = 3;
const DEFAULT_CIRCUIT_COOLDOWN_MS = 60000;

interface BootProbeCircuitState {
  state: CircuitStateName;
  consecutiveFailures: number;
  failureThreshold: number;
  cooldownMs: number;
  lastFailureAt?: string;
  lastFailureEpochMs?: number;
  lastFailureStage?: string;
  lastFailureError?: string;
  openedAt?: string;
  openedAtEpochMs?: number;
  lastSuccessAt?: string;
  updatedAt: string;
}

interface CircuitEvalOptions {
  explicitRecovery?: boolean;
  failureThreshold?: number;
  cooldownMs?: number;
  nowMs?: number;
}

interface CircuitEvalResult {
  allowed: boolean;
  state: BootProbeCircuitState;
  reason?: string;
}

function getCircuitFilePath(runtimeDir: string): string {
  return path.join(runtimeDir, BOOT_CIRCUIT_FILENAME);
}

function createInitialCircuitState(
  options: { failureThreshold?: number; cooldownMs?: number; nowMs?: number } = {}
): BootProbeCircuitState {
  const failureThreshold = typeof options.failureThreshold === 'number' && options.failureThreshold > 0
    ? options.failureThreshold
    : DEFAULT_CIRCUIT_FAILURE_THRESHOLD;
  const cooldownMs = typeof options.cooldownMs === 'number' && options.cooldownMs >= 0
    ? options.cooldownMs
    : DEFAULT_CIRCUIT_COOLDOWN_MS;
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  return {
    state: 'closed',
    consecutiveFailures: 0,
    failureThreshold,
    cooldownMs,
    updatedAt: new Date(nowMs).toISOString()
  };
}

function normalizeCircuitState(
  raw: unknown,
  options: { failureThreshold?: number; cooldownMs?: number; nowMs?: number } = {}
): BootProbeCircuitState {
  const base = createInitialCircuitState(options);
  if (!raw || typeof raw !== 'object') return base;
  const rec = raw as Record<string, unknown>;
  const validState: CircuitStateName =
    rec.state === 'open' || rec.state === 'half-open' || rec.state === 'closed'
      ? rec.state
      : 'closed';
  const consecutiveFailures = typeof rec.consecutiveFailures === 'number' && Number.isFinite(rec.consecutiveFailures) && rec.consecutiveFailures >= 0
    ? rec.consecutiveFailures
    : 0;
  return {
    state: validState,
    consecutiveFailures,
    failureThreshold: base.failureThreshold,
    cooldownMs: base.cooldownMs,
    ...(typeof rec.lastFailureAt === 'string' ? { lastFailureAt: rec.lastFailureAt } : {}),
    ...(typeof rec.lastFailureEpochMs === 'number' ? { lastFailureEpochMs: rec.lastFailureEpochMs } : {}),
    ...(typeof rec.lastFailureStage === 'string' ? { lastFailureStage: rec.lastFailureStage } : {}),
    ...(typeof rec.lastFailureError === 'string' ? { lastFailureError: rec.lastFailureError } : {}),
    ...(typeof rec.openedAt === 'string' ? { openedAt: rec.openedAt } : {}),
    ...(typeof rec.openedAtEpochMs === 'number' ? { openedAtEpochMs: rec.openedAtEpochMs } : {}),
    ...(typeof rec.lastSuccessAt === 'string' ? { lastSuccessAt: rec.lastSuccessAt } : {}),
    updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : base.updatedAt
  };
}

function readCircuitState(
  runtimeDir: string,
  options: { failureThreshold?: number; cooldownMs?: number; nowMs?: number } = {}
): BootProbeCircuitState {
  const circuitPath = getCircuitFilePath(runtimeDir);
  try {
    if (!fs.existsSync(circuitPath)) {
      return createInitialCircuitState(options);
    }
    const parsed = JSON.parse(fs.readFileSync(circuitPath, 'utf8'));
    return normalizeCircuitState(parsed, options);
  } catch (err) {
    swallow(err, 'runtime_boot_circuit:read');
    return createInitialCircuitState(options);
  }
}

function writeCircuitState(runtimeDir: string, state: BootProbeCircuitState): void {
  const circuitPath = getCircuitFilePath(runtimeDir);
  const tmpPath = `${circuitPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, circuitPath);
  } catch (err) {
    swallow(err, 'runtime_boot_circuit:write');
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch (cleanupErr) {
      swallow(cleanupErr, 'runtime_boot_circuit:write_cleanup');
    }
  }
}

function evaluateCircuitBeforeProbe(
  runtimeDir: string,
  options: CircuitEvalOptions = {}
): CircuitEvalResult {
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const current = readCircuitState(runtimeDir, options);

  if (current.state === 'closed') {
    return { allowed: true, state: current };
  }

  if (current.state === 'open') {
    const cooldownElapsed = typeof current.openedAtEpochMs === 'number'
      && (nowMs - current.openedAtEpochMs) >= current.cooldownMs;
    if (options.explicitRecovery === true || cooldownElapsed) {
      const halfOpen: BootProbeCircuitState = {
        ...current,
        state: 'half-open',
        updatedAt: new Date(nowMs).toISOString()
      };
      writeCircuitState(runtimeDir, halfOpen);
      return { allowed: true, state: halfOpen };
    }
    const stageInfo = current.lastFailureStage ? ` (stage: ${current.lastFailureStage})` : '';
    const errInfo = current.lastFailureError ? `: ${current.lastFailureError}` : '';
    return {
      allowed: false,
      state: current,
      reason: `boot probe circuit is open after ${current.consecutiveFailures} consecutive failure(s)${stageInfo}${errInfo}. Run "konoha upgrade --yes" for explicit recovery.`
    };
  }

  // half-open: allow one recovery probe attempt
  return { allowed: true, state: current };
}

function recordCircuitSuccess(
  runtimeDir: string,
  options: { failureThreshold?: number; cooldownMs?: number; nowMs?: number } = {}
): BootProbeCircuitState {
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const base = createInitialCircuitState({ ...options, nowMs });
  const next: BootProbeCircuitState = {
    ...base,
    state: 'closed',
    consecutiveFailures: 0,
    lastSuccessAt: new Date(nowMs).toISOString(),
    updatedAt: new Date(nowMs).toISOString()
  };
  writeCircuitState(runtimeDir, next);
  return next;
}

function recordCircuitFailure(
  runtimeDir: string,
  failure: { stage?: string; error?: string },
  options: { failureThreshold?: number; cooldownMs?: number; nowMs?: number } = {}
): BootProbeCircuitState {
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const current = readCircuitState(runtimeDir, { ...options, nowMs });
  const consecutiveFailures = current.consecutiveFailures + 1;
  const shouldOpen = current.state === 'half-open' || consecutiveFailures >= current.failureThreshold;
  const isoNow = new Date(nowMs).toISOString();

  const next: BootProbeCircuitState = {
    ...current,
    state: shouldOpen ? 'open' : 'closed',
    consecutiveFailures,
    lastFailureAt: isoNow,
    lastFailureEpochMs: nowMs,
    ...(failure.stage ? { lastFailureStage: failure.stage } : {}),
    ...(failure.error ? { lastFailureError: failure.error } : {}),
    ...(shouldOpen
      ? {
          openedAt: current.state === 'open' && current.openedAt ? current.openedAt : isoNow,
          openedAtEpochMs: current.state === 'open' && typeof current.openedAtEpochMs === 'number' ? current.openedAtEpochMs : nowMs
        }
      : {}),
    updatedAt: isoNow
  };
  writeCircuitState(runtimeDir, next);
  return next;
}

export {
  BOOT_CIRCUIT_FILENAME,
  DEFAULT_CIRCUIT_FAILURE_THRESHOLD,
  DEFAULT_CIRCUIT_COOLDOWN_MS,
  getCircuitFilePath,
  readCircuitState,
  writeCircuitState,
  evaluateCircuitBeforeProbe,
  recordCircuitSuccess,
  recordCircuitFailure
};
export type { CircuitStateName, BootProbeCircuitState, CircuitEvalOptions, CircuitEvalResult };
