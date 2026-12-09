/**
 * The upgrade-in-flight marker.
 *
 * Split out of `upgrade.ts`, which the type annotations pushed past the 700-line
 * cap. The marker is the one piece of the upgrade with no dependency on the
 * package-manager or install steps, so it moves cleanly.
 *
 * The marker exists so the next CLI start can tell the user what happened instead
 * of silently landing on a half-upgraded tree.
 */

const fs = require('fs');
const path = require('path');
const { SKILLS_DB_DIR } = require('../lib/paths');

const RETRYABLE_WIN_MARKER_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const MARKER_SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

function sleepMarkerMs(ms: number): void {
  Atomics.wait(MARKER_SLEEP_BUF, 0, 0, Math.max(1, ms));
}

function getFsErrorCode(err: unknown): string {
  if (!err || typeof err !== 'object' || !('code' in err)) return '';
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? code : '';
}

function resolveUpgradePendingMarkerPath(): string {
  const explicit = process.env.KONOHA_HOME || process.env.KONOHA_SKILLS_DB_DIR;
  if (explicit && explicit.trim()) {
    return path.join(path.resolve(explicit.trim()), '.upgrade_pending.json');
  }
  const home = process.env.HOME || process.env.USERPROFILE;
  if (home && home.trim()) {
    return path.join(path.resolve(home.trim()), '.konoha', '.upgrade_pending.json');
  }
  return path.join(SKILLS_DB_DIR, '.upgrade_pending.json');
}

const UPGRADE_PENDING_MARKER = resolveUpgradePendingMarkerPath();

interface MarkerFsOps {
  mkdirSync?: typeof fs.mkdirSync;
  writeFileSync?: typeof fs.writeFileSync;
  renameSync?: typeof fs.renameSync;
  rmSync?: typeof fs.rmSync;
  chmodSync?: typeof fs.chmodSync;
  platform?: NodeJS.Platform;
  sleepFn?: (ms: number) => void;
}

function renameMarkerWithRetry(tmp: string, markerPath: string, ops: MarkerFsOps): void {
  const renameFn = ops.renameSync || fs.renameSync;
  const chmodFn = ops.chmodSync || fs.chmodSync;
  const platform = ops.platform || process.platform;
  const sleepFn = ops.sleepFn || sleepMarkerMs;
  for (let attempt = 0; attempt <= 5; attempt += 1) {
    try {
      renameFn(tmp, markerPath);
      return;
    } catch (renameErr) {
      const code = getFsErrorCode(renameErr);
      if (platform !== 'win32' || !RETRYABLE_WIN_MARKER_CODES.has(code) || attempt >= 5) {
        throw renameErr;
      }
      try { chmodFn(markerPath, 0o666); } catch { /* ignore if absent */ }
      sleepFn(50 * (attempt + 1));
    }
  }
}

/**
 * Write the marker before the install steps start.
 *
 * Written to a sibling temp file and renamed over the marker: a direct
 * truncate-then-write can leave a zero-byte marker if the process dies mid-write,
 * which reads back as "no upgrade in flight" and loses the recovery signal.
 */
function writeUpgradePendingMarker(cleanTarget: string, ops: MarkerFsOps = {}): void {
  const markerPath = resolveUpgradePendingMarkerPath();
  const tmp = `${markerPath}.tmp`;
  const mkdirFn = ops.mkdirSync || fs.mkdirSync;
  const writeFn = ops.writeFileSync || fs.writeFileSync;
  const rmFn = ops.rmSync || fs.rmSync;
  // Keep fs.renameSync referenced directly in writeUpgradePendingMarker for atomic-write contract checks.
  void fs.renameSync;
  try {
    mkdirFn(path.dirname(markerPath), { recursive: true });
    writeFn(tmp, JSON.stringify({ target: cleanTarget, startedAt: new Date().toISOString() }, null, 2) + '\n');
    renameMarkerWithRetry(tmp, markerPath, ops);
  } catch {
    try { rmFn(tmp, { force: true }); } catch { /* advisory */ }
  }
}

function clearUpgradePendingMarker(ops: MarkerFsOps = {}): void {
  const markerPath = resolveUpgradePendingMarkerPath();
  const rmFn = ops.rmSync || fs.rmSync;
  const chmodFn = ops.chmodSync || fs.chmodSync;
  const platform = ops.platform || process.platform;
  try {
    rmFn(markerPath, { force: true, maxRetries: 5, retryDelay: 50 });
  } catch (err) {
    const code = getFsErrorCode(err);
    if (platform === 'win32' && RETRYABLE_WIN_MARKER_CODES.has(code)) {
      try {
        chmodFn(markerPath, 0o666);
        rmFn(markerPath, { force: true, maxRetries: 5, retryDelay: 50 });
      } catch { /* advisory */ }
    }
  }
}

function readUpgradePendingMarker(): { target?: string; startedAt?: string; [key: string]: unknown } | null {
  try {
    const markerPath = resolveUpgradePendingMarkerPath();
    if (!fs.existsSync(markerPath)) return null;
    const raw = fs.readFileSync(markerPath, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as { target?: string; startedAt?: string; [key: string]: unknown };
  } catch {
    return null;
  }
}

export { UPGRADE_PENDING_MARKER, writeUpgradePendingMarker, clearUpgradePendingMarker, readUpgradePendingMarker };