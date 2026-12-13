import { messageOf } from './cli_types.js';
import { FIXED_INSTALLER_TIMEOUT_SECONDS, formatOperationTimeoutHandling, isTimeoutError } from '@konoha/primitives';

export interface SpawnFailureInfo {
  status?: number | null;
  signal?: string | null;
  error?: unknown;
  stderr?: unknown;
  stdout?: unknown;
}

const PM_ERROR_LINE_RE = /\b(?:ERR!|ERR_[A-Z0-9_]+|npm error|error|TimeoutError|ETIMEDOUT|ESOCKETTIMEDOUT|E404|ETARGET|EACCES|EPERM|ENOTFOUND|ECONN\w*|ENOENT|EOF|not found|failed)\b|aborted due to timeout/i;
const PM_NOISE_LINE_RE = /^(?:npm warn\b|npm error A complete log of this run\b|npm ERR! A complete log of this run\b|npm (?:error|ERR!)(?:\s+\d{3})?$|info Visit\b|info If you think this is a bug\b|warning\s)/i;

/**
 * Extract a concise multi-line diagnostic from a failed package-manager
 * subprocess without letting empty Buffers, whitespace-only stderr, or
 * trailing log-path lines mask the actual failure on stdout/stderr.
 */
export function extractPackageManagerError(res: SpawnFailureInfo): string {
  const stderr = (res.stderr ?? '').toString().trim();
  const stdout = (res.stdout ?? '').toString().trim();
  const combined = [stderr, stdout].filter(Boolean).join('\n');
  if (!combined) {
    if (res.error) return messageOf(res.error);
    if (res.signal) return `killed by ${res.signal}`;
    return `exit status ${res.status}`;
  }
  const lines = combined.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const nonNoise = lines.filter((line) => !PM_NOISE_LINE_RE.test(line));
  const pool = nonNoise.length > 0 ? nonNoise : lines;
  const errLines = pool.filter((line) => PM_ERROR_LINE_RE.test(line));
  const unique = Array.from(new Set(errLines.length > 0 ? errLines : pool.slice(-2)));
  const joined = unique.slice(0, 3).join(' | ');
  return joined.length > 360 ? `${joined.slice(0, 357)}...` : joined;
}

export function isPackageManagerTimeout(res: SpawnFailureInfo, extractedError?: string): boolean {
  return isTimeoutError(res.error) || res.signal === 'SIGTERM' || isTimeoutError(extractedError);
}

export function formatUpgradeTimeoutHandling(detail?: string | null): string {
  return formatOperationTimeoutHandling({
    operation: 'installer',
    timeoutSeconds: FIXED_INSTALLER_TIMEOUT_SECONDS,
    detail: detail || undefined,
    resumeCommand: 'konoha upgrade --yes'
  });
}
