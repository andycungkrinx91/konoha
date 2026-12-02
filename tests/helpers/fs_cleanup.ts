'use strict';

/**
 * tests/helpers/fs_cleanup.ts
 *
 * Centralized cross-platform temp directory/file cleanup helper with retry +
 * bounded backoff for transient Windows/macOS filesystem locks (EBUSY, EPERM,
 * ENOTEMPTY, EACCES, EMFILE, ENFILE). Fail-loud by default; optional best-effort
 * teardown explicitly warns instead of swallowing non-lock errors silently.
 */

const fs = require('fs');

const DEFAULT_RM_MAX_RETRIES = 12;
const DEFAULT_RM_RETRY_DELAY_MS = 100;
const DEFAULT_RM_BACKOFF_FACTOR = 1.5;
const DEFAULT_RM_MAX_DELAY_MS = 1000;

const RETRYABLE_CLEANUP_CODES = Object.freeze(
  new Set(['EBUSY', 'EPERM', 'ENOTEMPTY', 'EACCES', 'EMFILE', 'ENFILE'])
);

const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

export interface RmRetryOptions {
  recursive?: boolean;
  force?: boolean;
  maxRetries?: number;
  retryDelayMs?: number;
  backoffFactor?: number;
  maxDelayMs?: number;
  rmFn?: (targetPath: string, opts: { recursive?: boolean; force?: boolean }) => void;
  sleepFn?: (ms: number) => void;
}

export interface TryRmRetryOptions extends RmRetryOptions {
  label?: string;
  warnFn?: (message: string) => void;
  ignoreRetryablePlatforms?: readonly string[];
  platform?: string;
}

export interface RmRetryResult {
  removed: boolean;
  attempts: number;
  retries: number;
  elapsedMs: number;
}

function sleepSync(ms: number): void {
  const duration = Math.max(1, Math.round(ms));
  Atomics.wait(SLEEP_BUFFER, 0, 0, duration);
}

/** Extract the POSIX/libuv errno code from a thrown error if present. */
function getErrorCode(err: unknown): string {
  if (!err || typeof err !== 'object' || !('code' in err)) return '';
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? code : '';
}

/** True when an error reflects a transient filesystem lock worth retrying. */
function isRetryableCleanupError(err: unknown): boolean {
  return RETRYABLE_CLEANUP_CODES.has(getErrorCode(err));
}

/** Compute bounded progressive delay in milliseconds before the next retry. */
function computeRetryDelayMs(
  retryIndex: number,
  retryDelayMs = DEFAULT_RM_RETRY_DELAY_MS,
  backoffFactor = DEFAULT_RM_BACKOFF_FACTOR,
  maxDelayMs = DEFAULT_RM_MAX_DELAY_MS
): number {
  const base = Number.isFinite(retryDelayMs) && retryDelayMs >= 0 ? retryDelayMs : DEFAULT_RM_RETRY_DELAY_MS;
  const factor = Number.isFinite(backoffFactor) && backoffFactor >= 1 ? backoffFactor : DEFAULT_RM_BACKOFF_FACTOR;
  const cap = Number.isFinite(maxDelayMs) && maxDelayMs >= 0 ? maxDelayMs : DEFAULT_RM_MAX_DELAY_MS;
  const raw = Math.round(base * Math.pow(factor, Math.max(0, retryIndex)));
  return Math.max(1, Math.min(cap, raw));
}

/**
 * Remove a file or directory with bounded backoff retries on transient lock errors.
 * Throws immediately on non-retryable errors and rethrows the last error once retries exhaust.
 */
function rmSyncWithRetry(targetPath: string, options: RmRetryOptions = {}): RmRetryResult {
  if (!targetPath) {
    return { removed: true, attempts: 0, retries: 0, elapsedMs: 0 };
  }

  const recursive = options.recursive !== false;
  const force = options.force !== false;
  const maxRetries =
    typeof options.maxRetries === 'number' && Number.isInteger(options.maxRetries) && options.maxRetries >= 0
      ? options.maxRetries
      : DEFAULT_RM_MAX_RETRIES;
  const rmFn = options.rmFn || fs.rmSync;
  const sleepFn = options.sleepFn || sleepSync;
  const start = Date.now();

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      rmFn(targetPath, { recursive, force });
      return {
        removed: true,
        attempts: attempt + 1,
        retries: attempt,
        elapsedMs: Date.now() - start
      };
    } catch (err) {
      if (!isRetryableCleanupError(err) || attempt >= maxRetries) {
        throw err;
      }
      const delayMs = computeRetryDelayMs(
        attempt,
        options.retryDelayMs,
        options.backoffFactor,
        options.maxDelayMs
      );
      sleepFn(delayMs);
    }
  }

  return { removed: false, attempts: maxRetries + 1, retries: maxRetries, elapsedMs: Date.now() - start };
}

/**
 * Best-effort wrapper around `rmSyncWithRetry` for suite teardowns where Windows
 * or antivirus handles remain open past process shutdown. Non-retryable errors
 * always rethrow loudly.
 */
function tryRmSyncWithRetry(targetPath: string, options: TryRmRetryOptions = {}): boolean {
  if (!targetPath) return true;
  const warn = options.warnFn || console.warn;
  const activePlatform = options.platform || process.platform;
  try {
    rmSyncWithRetry(targetPath, options);
    return !fs.existsSync(targetPath);
  } catch (err) {
    if (!isRetryableCleanupError(err)) {
      throw err;
    }
    if (options.ignoreRetryablePlatforms && !options.ignoreRetryablePlatforms.includes(activePlatform)) {
      throw err;
    }
    const code = getErrorCode(err);
    const tag = options.label ? ` (${options.label})` : '';
    const msg = err instanceof Error ? err.message : String(err);
    const codePrefix = code && !msg.startsWith(code) ? `${code}: ` : '';
    warn(`[CLEANUP WARN] Could not remove ${targetPath}${tag}: ${codePrefix}${msg}`);
    return false;
  }
}

module.exports = {
  DEFAULT_RM_MAX_RETRIES,
  DEFAULT_RM_RETRY_DELAY_MS,
  DEFAULT_RM_BACKOFF_FACTOR,
  DEFAULT_RM_MAX_DELAY_MS,
  RETRYABLE_CLEANUP_CODES,
  getErrorCode,
  isRetryableCleanupError,
  computeRetryDelayMs,
  rmSyncWithRetry,
  tryRmSyncWithRetry
};
