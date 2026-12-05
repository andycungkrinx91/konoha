'use strict';

/**
 * Shared setup for the query layer: root resolution and search preparation.
 *
 * Split out of `query.js` because both concerns are about *deciding what to
 * read* — which root, which limit, which filter — and every handler repeats
 * them. Keeping them here also keeps the auto-index contract in one place:
 * a first-use index is blocking on the sync path and awaited on the async one.
 */

import store = require('./store');
import autoIndex = require('./auto_index');
import { SEARCH_MAX_HITS } from './config';
import type { SqliteDatabase as Database } from '@konoha/kernel';

export interface SearchSetupOptions {
  query?: string;
  conn?: Database;
  limit?: unknown;
  filter?: unknown;
  rootPath?: string;
  rootResolved?: Record<string, unknown> | null;
  indexTimeoutMs?: number;
  [key: string]: unknown;
}

export interface SearchEarlyReturn {
  query: string;
  hits: unknown[];
  degraded: boolean;
  semantic_status: string;
  semantic_applied: boolean;
  reranked: boolean;
  total: number;
  error?: string;
}

export type PreparedSearchSetup =
  | { earlyReturn: SearchEarlyReturn }
  | {
    earlyReturn?: undefined;
    query: string;
    conn: Database;
    limit: number;
    contentKind: string | null;
    root: Record<string, unknown> | null;
    rootHash: string | null;
  };

/** Resolve a root path to its index row, indexing an existing directory on first use. */
function resolveRoot(conn: Database, rootPath: string | null | undefined): Record<string, unknown> | null {
  if (!rootPath) return null;
  // `ensureRootIndexed` re-checks the row's status, so a `failed` or `indexing`
  // row is retried rather than answered from.
  return autoIndex.ensureRootIndexed(conn, rootPath);
}

function prepareSearchSetup(options: SearchSetupOptions, semanticStatus: string): PreparedSearchSetup {
  const query = options.query;
  const baseEmpty = { hits: [] as unknown[], degraded: false, semantic_status: semanticStatus, semantic_applied: false, reranked: false, total: 0 };
  if (!query || !String(query).trim()) {
    return { earlyReturn: { query: '', ...baseEmpty } };
  }
  const conn = options.conn || store.openConnection();
  const rawLimit = Number(options.limit);
  const limit = Number.isFinite(rawLimit)
    ? Math.max(1, Math.min(Math.floor(rawLimit), SEARCH_MAX_HITS))
    : SEARCH_MAX_HITS;
  const contentKind = store.normalizeContentFilter(options.filter);
  const root = options.rootResolved !== undefined
    ? options.rootResolved
    : (options.rootPath ? resolveRoot(conn, options.rootPath) : null);
  if (options.rootPath && !root) {
    return { earlyReturn: { query, ...baseEmpty, error: autoIndex.describeMissingRoot(conn, options.rootPath) } };
  }
  return { query, conn, limit, contentKind, root, rootHash: root ? String(root.root_hash || '') : null };
}

/**
 * Indexing a root on first use is I/O-heavy, so the async path must not do it
 * inside the sync setup — that would block the event loop and stall `tools/list`.
 */
async function prepareSearchSetupAsync(options: SearchSetupOptions, semanticStatus: string): Promise<PreparedSearchSetup> {
  if (!options.rootPath || options.rootResolved !== undefined) {
    return prepareSearchSetup(options, semanticStatus);
  }
  const conn = options.conn || store.openConnection();
  let rootResolved: Record<string, unknown> | null | undefined = store.getRoot(conn, options.rootPath);
  if (!autoIndex.isUsableRoot(rootResolved)) {
    rootResolved = await autoIndex.ensureRootIndexedAsync(conn, options.rootPath, options.indexTimeoutMs);
  }
  // Pin the resolution even when it is null: falling back to the sync setup
  // would re-run the whole index on the event loop, which is the stall this
  // function exists to avoid.
  return prepareSearchSetup({ ...options, conn, rootResolved: rootResolved || null }, semanticStatus);
}

export {
  resolveRoot,
  prepareSearchSetup,
  prepareSearchSetupAsync
};
export const describeMissingRoot = autoIndex.describeMissingRoot;
