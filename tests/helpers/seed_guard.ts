'use strict';

/**
 * Fail-fast guard for suites that require the pre-populated golden seed database.
 * Prevents opaque ERR_SQLITE_ERROR crashes when run directly outside tests/run_all.ts.
 */

const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { describeMissingSentinels, seedIsComplete } = require('./seed_sentinels.ts');

export interface SqliteProbeConnection {
  prepare: (sql: string) => {
    all: () => Array<Record<string, unknown>>;
    get: () => Record<string, unknown> | undefined;
  };
  close: () => void;
}

export type SqliteProbeCtor = new (
  p: string,
  opts?: { readonly?: boolean }
) => SqliteProbeConnection;

export interface SeedGuardOptions {
  homeDir?: string;
  dbPath?: string;
  requiredTables?: string[];
  requireSeededData?: boolean;
  requireFullSeed?: boolean;
  sqliteCtor?: SqliteProbeCtor;
}

export interface SeedGuardResult {
  ok: boolean;
  suiteName: string;
  dbPath: string;
  reason?: string;
}

const DEFAULT_REQUIRED_TABLES = ['skills', 'agents', 'tool_calls', 'bridges'];

function _resolveSuiteName(suiteFileOrName?: string): string {
  const raw = suiteFileOrName || process.argv[1] || 'test_suite.ts';
  return path.basename(raw);
}

function formatStandaloneSeedHint(suiteFileOrName?: string): string {
  const suiteName = _resolveSuiteName(suiteFileOrName);
  return `run via: CI=true node tests/run_all.ts ${suiteName}`;
}

function _loadSqliteCtor(customCtor?: SqliteProbeCtor): SqliteProbeCtor {
  if (customCtor) return customCtor;
  const repoRoot = path.resolve(__dirname, '..', '..');
  const kernel = require(path.join(repoRoot, 'packages', 'kernel', 'dist', 'index.js')) as {
    SqliteDatabase: SqliteProbeCtor;
  };
  return kernel.SqliteDatabase;
}

function _missingTables(conn: SqliteProbeConnection, requiredTables: string[]): string[] {
  const rows = conn.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
  const present = new Set(rows.map((r) => String(r.name || '')));
  return requiredTables.filter((t) => !present.has(t));
}

function _hasPopulatedRows(conn: SqliteProbeConnection, tablesToCount: string[]): boolean {
  for (const table of tablesToCount) {
    if (!/^[a-zA-Z0-9_]+$/.test(table)) continue;
    const row = conn.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get();
    if (!row || Number(row.cnt || 0) <= 0) {
      return false;
    }
  }
  return true;
}

/**
 * Evaluate whether the runtime environment provides an initialized golden seed database.
 */
function evaluateGoldenSeedRequirement(
  suiteFileOrName?: string,
  options: SeedGuardOptions = {}
): SeedGuardResult {
  const suiteName = _resolveSuiteName(suiteFileOrName);
  const homeDir = options.homeDir || process.env.HOME || process.env.USERPROFILE || os.homedir();
  const dbPath = options.dbPath || process.env.KONOHA_DB_PATH || path.join(homeDir, '.konoha', 'konoha.db');
  const hint = formatStandaloneSeedHint(suiteName);
  const requiredTables = Array.isArray(options.requiredTables) && options.requiredTables.length > 0
    ? options.requiredTables
    : DEFAULT_REQUIRED_TABLES;
  const requireSeededData = options.requireSeededData !== false;

  if (!dbPath || !fs.existsSync(dbPath)) {
    return {
      ok: false,
      suiteName,
      dbPath: String(dbPath || ''),
      reason: `[${suiteName}] Missing golden seed database at ${dbPath}; ${hint}`
    };
  }

  let conn: SqliteProbeConnection | null = null;
  try {
    const SqliteCtor = _loadSqliteCtor(options.sqliteCtor);
    conn = new SqliteCtor(dbPath, { readonly: true });

    const missingTables = _missingTables(conn, requiredTables);
    if (missingTables.length > 0) {
      return {
        ok: false,
        suiteName,
        dbPath,
        reason: `[${suiteName}] Database at ${dbPath} is missing golden seed table(s): ${missingTables.join(', ')}; ${hint}`
      };
    }

    if (requireSeededData) {
      const seededCheckTables = ['skills', 'agents'].filter((t) => requiredTables.includes(t));
      if (seededCheckTables.length > 0 && !_hasPopulatedRows(conn, seededCheckTables)) {
        return {
          ok: false,
          suiteName,
          dbPath,
          reason: `[${suiteName}] Database at ${dbPath} has unpopulated seed table(s) (${seededCheckTables.join(', ')}); ${hint}`
        };
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      suiteName,
      dbPath,
      reason: `[${suiteName}] Golden seed database unavailable at ${dbPath} (${msg}); ${hint}`
    };
  } finally {
    if (conn) {
      try { conn.close(); } catch (_) { /* already closing probe connection */ }
    }
  }

  if (options.requireFullSeed && !seedIsComplete(homeDir)) {
    const missing = describeMissingSentinels(homeDir);
    return {
      ok: false,
      suiteName,
      dbPath,
      reason: `[${suiteName}] Incomplete golden seed in ${homeDir} (missing: ${missing.join(', ')}); ${hint}`
    };
  }

  return { ok: true, suiteName, dbPath };
}

/**
 * Fail fast when a golden-seed-dependent suite is run standalone without a seeded DB.
 */
function assertGoldenSeed(suiteFileOrName?: string, options: SeedGuardOptions = {}): SeedGuardResult {
  const res = evaluateGoldenSeedRequirement(suiteFileOrName, options);
  if (!res.ok) {
    console.error(res.reason);
    process.exit(1);
  }
  return res;
}

module.exports = {
  formatStandaloneSeedHint,
  evaluateGoldenSeedRequirement,
  assertGoldenSeed
};
