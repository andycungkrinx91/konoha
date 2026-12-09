'use strict';

/**
 * First-use indexing for code-intel queries.
 *
 * `code_search` against a real directory that was never indexed used to dead-end
 * with `root not indexed`, forcing the caller to guess that `code_index` runs
 * first. A query that names an existing directory is a request to answer from
 * it, so index it once and answer.
 *
 * Two entry points, because they carry different obligations: the sync one
 * blocks the caller (CLI, sync tool dispatch) and the async one yields the
 * event loop so `tools/list` still answers during a first-use index.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import store = require('./store');
import type { SqliteDatabase as Database } from '@konoha/kernel';
import { loadClientDetectionOptional } from '../host_bridges.js';
import { isIdeInstallationDir, realpathOrSelf } from '../file_tools/common.js';
import type IndexerMod = require('./indexer');

// ponytail: cap the first-use pass so a query cannot stall on a 20k-file tree.
// Raise it, or raise `timeoutMs`, once a caller needs a large root inline.
const AUTO_INDEX_MAX_FILES = 10000;
const AUTO_INDEX_TIMEOUT_MS = 60000;
const TWO_PHASE_TEST_THRESHOLD = 400;

// Concurrent first-use queries on the same root share one pass; the indexer has
// no lock of its own, and both would otherwise walk and write the whole tree.
const inFlightIndexes = new Map<string, Promise<Record<string, unknown> | null>>();
const _scheduledPrewarms = new Set<string>();
const _phase2Timers = new Map<string, ReturnType<typeof setTimeout>>();
const _phase2Promises = new Map<string, Promise<Record<string, unknown> | null>>();
const MAX_LAST_INDEX_ERRORS = 128;
const _lastIndexErrors = new Map<string, string>();

function _recordIndexError(rootPath: string, err: unknown): void {
  const key = path.resolve(rootPath);
  const msg = err instanceof Error ? err.message : String(err);
  if (_lastIndexErrors.has(key)) _lastIndexErrors.delete(key);
  while (_lastIndexErrors.size >= MAX_LAST_INDEX_ERRORS) {
    const oldestKey = _lastIndexErrors.keys().next().value;
    if (oldestKey === undefined) break;
    _lastIndexErrors.delete(oldestKey);
  }
  _lastIndexErrors.set(key, msg);
  process.stderr.write(`[auto_index] Failed to index ${key}: ${msg}\n`);
}

function _clearIndexError(rootPath: string): void {
  _lastIndexErrors.delete(path.resolve(rootPath));
}

function hasCommittedSnapshot(row: Record<string, unknown> | null | undefined): boolean {
  if (!row) return false;
  const committedFiles = Number(row.file_count ?? row.files ?? 0);
  return Boolean(row.indexed_at) && committedFiles > 0;
}

// `store.getRoot` returns a row whatever its status. `ensureRoot` creates one as
// `stale` with `indexed_at NULL` before the first pass finishes, so status alone
// cannot tell "partially indexed" from "never finished": a timed-out pass would
// otherwise answer every later query from an empty index.
function isUsableRoot(row: Record<string, unknown> | null | undefined): boolean {
  if (!row) return false;
  const status = String(row.status || '');
  if (status === 'fresh') return true;
  return status === 'stale' && Boolean(row.indexed_at);
}

function _readOnlySession(): boolean {
  // @genin, @chunin, and @advisor run under strict read-only enforcement. Auto-indexing on
  // a read would be exactly the index write that guard exists to prevent, so a
  // read-only caller gets the actionable error instead of a silent write.
  if (process.env.KONOHA_READONLY === '1' || process.env.KONOHA_READ_ONLY === '1') return true;
  try {
    const clientDetection = loadClientDetectionOptional();
    if (!clientDetection) return false;
    const active = String(clientDetection.detectActiveAgent() || '').trim().toLowerCase().replace(/^@/, '');
    return active === 'genin' || active === 'chunin' || active === 'advisor';
  } catch (_) {
    return false;
  }
}

function _isClosedDbError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /not open|closed|SQLITE_MISUSE|cannot open/i.test(msg);
}

function _openUsableConn(preferred?: Database | null): Database | null {
  if (preferred && (preferred as { open?: boolean }).open !== false) return preferred;
  try {
    const conn = store.openConnection();
    return conn && (conn as { open?: boolean }).open !== false ? conn : null;
  } catch (err) {
    if (_isClosedDbError(err)) return null;
    throw err;
  }
}

function _isSamePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** Reject filesystem roots, HOME/USERPROFILE/homedir, and IDE install dirs for implicit prewarm. */
function isUnsafeFallbackRoot(rootPath: unknown): boolean {
  if (typeof rootPath !== 'string' || !rootPath.trim()) return true;
  const resolvedInput = path.resolve(rootPath);
  const resolved = realpathOrSelf(resolvedInput);
  if (path.parse(resolved).root === resolved) return true;
  if (isIdeInstallationDir(resolvedInput) || isIdeInstallationDir(resolved)) return true;
  const candidates = [os.homedir(), process.env.HOME, process.env.USERPROFILE];
  for (const raw of candidates) {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed) continue;
    const candidate = path.resolve(trimmed);
    const candidateReal = realpathOrSelf(candidate);
    if (_isSamePath(resolved, candidate) || _isSamePath(resolved, candidateReal)) return true;
  }
  return false;
}

function _shouldIndex(rootPath: string): boolean {
  if (!rootPath) return false;
  if (_readOnlySession()) return false;
  let stat: fs.Stats | null = null;
  try {
    stat = fs.statSync(rootPath);
  } catch (_) {
    return false;
  }
  return stat.isDirectory();
}

function _indexOptions(
  rootPath: string,
  conn: Database,
  timeoutMsOrOpts?: number | { timeoutMs?: number; twoPhase?: boolean }
): Parameters<(typeof IndexerMod)['indexRepository']>[0] {
  const timeoutMs = typeof timeoutMsOrOpts === 'number' ? timeoutMsOrOpts : timeoutMsOrOpts?.timeoutMs;
  const twoPhase = typeof timeoutMsOrOpts === 'object' && timeoutMsOrOpts !== null && timeoutMsOrOpts.twoPhase === true;
  return {
    rootPath,
    conn,
    force: false,
    verify: 'fast_stat',
    fast_stat: true,
    // A query must not pay a model load. The lexical index is complete; an
    // explicit `code_index` call adds vectors later.
    embed: false,
    maxFiles: AUTO_INDEX_MAX_FILES,
    ...(twoPhase ? { deferTestAboveFiles: TWO_PHASE_TEST_THRESHOLD } : {}),
    timeoutMs: typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) ? timeoutMs : AUTO_INDEX_TIMEOUT_MS
  };
}

function _indexer(): typeof IndexerMod | null {
  try {
    return require('./indexer') as typeof IndexerMod;
  } catch (_) {
    return null;
  }
}

/**
 * Return the root row for `rootPath`, indexing it first when the directory
 * exists but has no row. Returns null when the path is missing, not a
 * directory, or cannot be indexed — callers then emit their own error.
 */
function ensureRootIndexed(conn: Database, rootPath: string, timeoutMs?: number): Record<string, unknown> | null {
  if (!rootPath) return null;
  const activeConn = (conn && (conn as { open?: boolean }).open !== false) ? conn : store.openConnection();
  const existing = store.getRoot(activeConn, rootPath);
  if (isUsableRoot(existing)) return existing || null;
  if (!_shouldIndex(rootPath)) return hasCommittedSnapshot(existing) ? (existing || null) : null;
  const indexer = _indexer();
  if (!indexer) return hasCommittedSnapshot(existing) ? (existing || null) : null;
  try {
    indexer.indexRepository(_indexOptions(rootPath, activeConn, timeoutMs));
    _clearIndexError(rootPath);
  } catch (err) {
    _recordIndexError(rootPath, err);
    const fallback = store.getRoot(activeConn, rootPath) || existing;
    return hasCommittedSnapshot(fallback) ? (fallback || null) : null;
  }
  const row = store.getRoot(activeConn, rootPath);
  return (isUsableRoot(row) || hasCommittedSnapshot(row)) ? (row || null) : null;
}

function clearPendingBackgroundWork(rootPath?: string): void {
  if (rootPath) {
    const key = path.resolve(rootPath);
    _scheduledPrewarms.delete(key);
    _lastIndexErrors.delete(key);
    const timer = _phase2Timers.get(key);
    if (timer) { clearTimeout(timer); _phase2Timers.delete(key); }
    return;
  }
  _scheduledPrewarms.clear();
  _lastIndexErrors.clear();
  for (const timer of _phase2Timers.values()) clearTimeout(timer);
  _phase2Timers.clear();
}

async function waitForBackgroundPhase2(rootPath?: string): Promise<void> {
  if (rootPath) {
    const key = path.resolve(rootPath);
    while (_phase2Timers.has(key) || _phase2Promises.has(key)) {
      const active = _phase2Promises.get(key);
      if (active) await active;
      else await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return;
  }
  while (_phase2Timers.size > 0 || _phase2Promises.size > 0) {
    const active = [..._phase2Promises.values()];
    if (active.length > 0) await Promise.all(active);
    else await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function _schedulePhase2Backfill(rootPath: string, timeoutMs?: number): void {
  const key = path.resolve(rootPath);
  const existingTimer = _phase2Timers.get(key);
  if (existingTimer) clearTimeout(existingTimer);
  const timer = setTimeout(() => {
    _phase2Timers.delete(key);
    if (!_shouldIndex(rootPath) || inFlightIndexes.has(key)) return;
    const p2Promise = (async (): Promise<Record<string, unknown> | null> => {
      try {
        const p2Conn = _openUsableConn();
        const indexer = _indexer();
        if (!p2Conn || !indexer) return null;
        await indexer.indexRepositoryAsync(_indexOptions(rootPath, p2Conn, { timeoutMs, twoPhase: false }));
        _clearIndexError(rootPath);
        const latestConn = _openUsableConn(p2Conn);
        return latestConn ? (store.getRoot(latestConn, rootPath) || null) : null;
      } catch (err) {
        if (_isClosedDbError(err)) return null;
        _recordIndexError(rootPath, err);
        return null;
      } finally {
        inFlightIndexes.delete(key);
        _phase2Promises.delete(key);
      }
    })();
    inFlightIndexes.set(key, p2Promise);
    _phase2Promises.set(key, p2Promise);
  }, 15);
  timer.unref();
  _phase2Timers.set(key, timer);
}

/** Async twin of `ensureRootIndexed`: yields so other tools stay responsive. */
async function ensureRootIndexedAsync(conn: Database, rootPath: string, timeoutMs?: number): Promise<Record<string, unknown> | null> {
  if (!rootPath) return null;
  const callerConn = _openUsableConn(conn);
  if (!callerConn) return null;
  let existing: Record<string, unknown> | undefined;
  try {
    existing = store.getRoot(callerConn, rootPath);
  } catch (err) {
    if (_isClosedDbError(err)) return null;
    throw err;
  }
  if (isUsableRoot(existing)) return existing || null;
  if (!_shouldIndex(rootPath)) return hasCommittedSnapshot(existing) ? (existing || null) : null;
  const key = path.resolve(rootPath);
  const pending = inFlightIndexes.get(key);
  if (pending) {
    await pending;
    const targetConn = _openUsableConn(callerConn);
    if (!targetConn) return hasCommittedSnapshot(existing) ? (existing || null) : null;
    try {
      const row = store.getRoot(targetConn, rootPath);
      return (isUsableRoot(row) || hasCommittedSnapshot(row)) ? (row || null) : null;
    } catch (err) {
      if (_isClosedDbError(err)) return hasCommittedSnapshot(existing) ? (existing || null) : null;
      throw err;
    }
  }
  let needsPhase2 = false;
  const run = (async (): Promise<Record<string, unknown> | null> => {
    const sharedConn = _openUsableConn();
    if (!sharedConn) return hasCommittedSnapshot(existing) ? (existing || null) : null;
    try {
      const indexer = _indexer();
      if (!indexer) return hasCommittedSnapshot(existing) ? (existing || null) : null;
      const idxResult = await indexer.indexRepositoryAsync(_indexOptions(rootPath, sharedConn, { timeoutMs, twoPhase: true }));
      needsPhase2 = Boolean(idxResult && idxResult.needsPhase2);
      _clearIndexError(rootPath);
    } catch (err) {
      if (_isClosedDbError(err)) return hasCommittedSnapshot(existing) ? (existing || null) : null;
      _recordIndexError(rootPath, err);
      const fallback = store.getRoot(sharedConn, rootPath) || existing;
      return hasCommittedSnapshot(fallback) ? (fallback || null) : null;
    } finally {
      inFlightIndexes.delete(key);
    }
    const verifyShared = _openUsableConn(sharedConn);
    if (!verifyShared) return hasCommittedSnapshot(existing) ? (existing || null) : null;
    const row = store.getRoot(verifyShared, rootPath);
    return (isUsableRoot(row) || hasCommittedSnapshot(row)) ? (row || null) : null;
  })();
  inFlightIndexes.set(key, run);
  const result = await run;
  if (needsPhase2) _schedulePhase2Backfill(rootPath, timeoutMs);
  if (!result) return hasCommittedSnapshot(existing) ? (existing || null) : null;
  const verifyConn = _openUsableConn(callerConn);
  if (!verifyConn) return result;
  try {
    const row = store.getRoot(verifyConn, rootPath);
    return (isUsableRoot(row) || hasCommittedSnapshot(row)) ? (row || null) : result;
  } catch (err) {
    if (_isClosedDbError(err)) return result;
    throw err;
  }
}

/** Fail-closed, non-blocking startup prewarm via setImmediate (never blocks initialize). */
function startBackgroundPrewarm(rootPath: string | null | undefined): boolean {
  if (!rootPath || typeof rootPath !== 'string' || !rootPath.trim()) return false;
  if (isUnsafeFallbackRoot(rootPath) || !_shouldIndex(rootPath)) return false;
  const key = path.resolve(rootPath);
  if (inFlightIndexes.has(key) || _scheduledPrewarms.has(key)) return false;
  const conn = _openUsableConn();
  if (!conn) return false;
  try {
    if (isUsableRoot(store.getRoot(conn, rootPath))) return false;
  } catch (err) {
    if (_isClosedDbError(err)) return false;
    throw err;
  }
  _scheduledPrewarms.add(key);
  const imm = setImmediate(() => {
    _scheduledPrewarms.delete(key);
    if (isUnsafeFallbackRoot(rootPath) || !_shouldIndex(rootPath)) return;
    const bgConn = _openUsableConn();
    if (!bgConn) return;
    ensureRootIndexedAsync(bgConn, rootPath).catch((err) => {
      if (!_isClosedDbError(err)) _recordIndexError(rootPath, err);
    });
  });
  if (typeof imm.unref === 'function') imm.unref();
  return true;
}

/** Actionable replacement for a bare `root not indexed: <path>`. */
function describeMissingRoot(conn: Database, rootPath: string): string {
  const key = rootPath ? path.resolve(rootPath) : '';
  const lastErr = key ? _lastIndexErrors.get(key) : undefined;
  const base = lastErr
    ? `root not indexed: ${rootPath} (index error: ${lastErr})`
    : `root not indexed: ${rootPath}`;
  let roots: string[] = [];
  try {
    const activeConn = (conn && (conn as { open?: boolean }).open !== false) ? conn : store.openConnection();
    roots = store.listRoots(activeConn).map((r) => String(r.root_path || '')).filter(Boolean);
  } catch (_) {
    return base;
  }
  if (roots.length === 0) return base;
  const shown = roots.slice(0, 3).join(', ');
  const more = roots.length > 3 ? `, +${roots.length - 3} more` : '';
  return `${base} (indexed roots: ${shown}${more})`;
}

export {
  AUTO_INDEX_MAX_FILES,
  AUTO_INDEX_TIMEOUT_MS,
  TWO_PHASE_TEST_THRESHOLD,
  isUnsafeFallbackRoot,
  isUsableRoot,
  ensureRootIndexed,
  ensureRootIndexedAsync,
  startBackgroundPrewarm,
  waitForBackgroundPhase2,
  clearPendingBackgroundWork,
  describeMissingRoot
};
