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
import * as path from 'node:path';
import store = require('./store');
import type { SqliteDatabase as Database } from '@konoha/kernel';
import { loadClientDetectionOptional } from '../host_bridges.js';
import type IndexerMod = require('./indexer');

// ponytail: cap the first-use pass so a query cannot stall on a 20k-file tree.
// Raise it, or raise `timeoutMs`, once a caller needs a large root inline.
const AUTO_INDEX_MAX_FILES = 10000;
const AUTO_INDEX_TIMEOUT_MS = 60000;

// Concurrent first-use queries on the same root share one pass; the indexer has
// no lock of its own, and both would otherwise walk and write the whole tree.
const inFlightIndexes = new Map<string, Promise<Record<string, unknown> | null>>();
const _lastIndexErrors = new Map<string, string>();

function _recordIndexError(rootPath: string, err: unknown): void {
  const key = path.resolve(rootPath);
  const msg = err instanceof Error ? err.message : String(err);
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

function _indexOptions(rootPath: string, conn: Database, timeoutMs?: number): Parameters<(typeof IndexerMod)['indexRepository']>[0] {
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

/** Async twin of `ensureRootIndexed`: yields so other tools stay responsive. */
async function ensureRootIndexedAsync(conn: Database, rootPath: string, timeoutMs?: number): Promise<Record<string, unknown> | null> {
  if (!rootPath) return null;
  const callerConn = (conn && (conn as { open?: boolean }).open !== false) ? conn : store.openConnection();
  const existing = store.getRoot(callerConn, rootPath);
  if (isUsableRoot(existing)) return existing || null;
  if (!_shouldIndex(rootPath)) return hasCommittedSnapshot(existing) ? (existing || null) : null;
  const key = path.resolve(rootPath);
  const pending = inFlightIndexes.get(key);
  if (pending) {
    await pending;
    const targetConn = (callerConn && (callerConn as { open?: boolean }).open !== false) ? callerConn : store.openConnection();
    const row = store.getRoot(targetConn, rootPath);
    return (isUsableRoot(row) || hasCommittedSnapshot(row)) ? (row || null) : null;
  }
  const run = (async (): Promise<Record<string, unknown> | null> => {
    const sharedConn = store.openConnection();
    try {
      const indexer = _indexer();
      if (!indexer) return hasCommittedSnapshot(existing) ? (existing || null) : null;
      await indexer.indexRepositoryAsync(_indexOptions(rootPath, sharedConn, timeoutMs));
      _clearIndexError(rootPath);
    } catch (err) {
      _recordIndexError(rootPath, err);
      const fallback = store.getRoot(sharedConn, rootPath) || existing;
      return hasCommittedSnapshot(fallback) ? (fallback || null) : null;
    } finally {
      inFlightIndexes.delete(key);
    }
    const row = store.getRoot(sharedConn, rootPath);
    return (isUsableRoot(row) || hasCommittedSnapshot(row)) ? (row || null) : null;
  })();
  inFlightIndexes.set(key, run);
  const result = await run;
  if (!result) return hasCommittedSnapshot(existing) ? (existing || null) : null;
  const verifyConn = (callerConn && (callerConn as { open?: boolean }).open !== false) ? callerConn : store.openConnection();
  const row = store.getRoot(verifyConn, rootPath);
  return (isUsableRoot(row) || hasCommittedSnapshot(row)) ? (row || null) : result;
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
  isUsableRoot,
  ensureRootIndexed,
  ensureRootIndexedAsync,
  describeMissingRoot
};
