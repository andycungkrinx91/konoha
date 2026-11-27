/**
 * Canonical database access layer for Konoha (konoha.db) using the built-in node:sqlite driver.
 * Owns DB_PATH, connection pragmas, vector extension loading, and the unified schema.
 */

'use strict';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import Database = require('./sqlite_driver');
import * as dbSchema from './db_schema';
import type { BackupDatabaseFn } from './db_migration_safety';
import { loadOptionalHostModule, requireHostModule } from './host_module_loader';
import { swallow } from './swallowed_error';

// Single canonical declaration of DB_PATH.
// KONOHA_DB_PATH env override (set by the test runner / test suites) isolates
// test runs from the production database — without it, SDLC/workflow tests
// wrote hundreds of junk task rows into ~/.konoha/konoha.db, flooding the
// web UI /tasks dashboard.
let currentDbPath: string = process.env.KONOHA_DB_PATH
  ? path.normalize(process.env.KONOHA_DB_PATH)
  : path.normalize(path.join(os.homedir(), '.konoha', 'konoha.db'));

interface OpenRawConnectionOptions {
  fileMustExist?: boolean;
}

interface BackupDatabaseResult {
  success: boolean;
  targetPath: string;
  sizeBytes: number;
}

interface RebuildFtsResult {
  rebuilt: boolean;
  reason?: string;
  tables: string[];
}

function _migrateLegacySkillsDb(dir: string, targetPath: string): void {
  if (fs.existsSync(targetPath)) return;
  const legacyPath = path.join(dir, 'skills.db');
  if (!fs.existsSync(legacyPath)) return;
  try {
    fs.copyFileSync(legacyPath, targetPath);
    if (fs.existsSync(legacyPath + '-wal')) {
      try { fs.copyFileSync(legacyPath + '-wal', targetPath + '-wal'); } catch (_) { /* intentional best-effort fallback */ }
    }
    if (fs.existsSync(legacyPath + '-shm')) {
      try { fs.copyFileSync(legacyPath + '-shm', targetPath + '-shm'); } catch (_) { /* intentional best-effort fallback */ }
    }
  } catch (_) { /* intentional best-effort fallback */ }
}

function _loadVectorSearchExtension(db: Database): void {
  try {
    const vectorSearch = loadOptionalHostModule<{
      isSemanticSearchEnabled?: () => boolean;
      loadVectorExtension?: (conn: Database) => boolean;
    }>('vector_search');
    if (!vectorSearch) return;
    const enabled = vectorSearch.isSemanticSearchEnabled && vectorSearch.isSemanticSearchEnabled();
    if (enabled && typeof vectorSearch.loadVectorExtension === 'function') {
      vectorSearch.loadVectorExtension(db);
    }
  } catch (_) { /* intentional best-effort fallback */ }
}

/**
 * Opens connection, sets PRAGMA journal_mode=WAL, foreign_keys=ON, busy_timeout=5000,
 * synchronous=NORMAL, and conditionally loads sqlite-vector extension if present and enabled.
 */
function _applyConnectionPragmas(db: Database): Database {
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  return db;
}

/**
 * Low-level open with no legacy-skill migration and no vector extension load.
 * The akatsuki-lab connector (src/workflow/akatsuki/lab_db.js) owns its own
 * schema, so it must never inherit main-DB behaviour.
 */
function openRawConnection(dbPath: string, options: OpenRawConnectionOptions = {}): Database {
  if (typeof dbPath !== 'string' || !dbPath.trim()) {
    throw new Error('openRawConnection requires an explicit database path.');
  }
  const targetPath = path.normalize(path.resolve(dbPath));
  // Existing-file-only open: SQLite's mode=rw fails instead of creating, so the
  // check and the open are one atomic operation (no TOCTOU window). The URL
  // encoder is required — a raw path containing ? or # would be misparsed and
  // SQLite would silently create a different file. No directory is created
  // here: a missing parent simply makes the open fail, which is the point.
  if (options.fileMustExist) {
    return _applyConnectionPragmas(
      new Database(`${pathToFileURL(targetPath).href}?mode=rw`, { uri: true })
    );
  }
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return _applyConnectionPragmas(new Database(targetPath));
}

function getConnection(dbPath: string | null = null, loadVector = true): Database {
  const rawPath = dbPath !== null ? dbPath : currentDbPath;
  // ':memory:' is a SQLite sentinel, not a filesystem path. path.normalize turns it
  // into '.\:memory:' on win32, which then opens a real file and fails.
  if (rawPath === ':memory:') {
    const memDb = new Database(':memory:');
    _applyConnectionPragmas(memDb);
    if (loadVector) _loadVectorSearchExtension(memDb);
    return memDb;
  }
  const targetPath = path.normalize(rawPath);

  const authz = requireHostModule<{ isLabDbPath: (p: string) => boolean }>('skill_authorization');
  if (authz.isLabDbPath(targetPath)) {
    const err = new Error('Use lab_db.openLabDb() for lab paths.') as Error & { code?: string };
    err.code = 'LAB_DB_ISOLATION_VIOLATION';
    throw err;
  }

  const dir = path.dirname(path.resolve(targetPath));
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  _migrateLegacySkillsDb(dir, targetPath);

  const db = new Database(targetPath);
  _applyConnectionPragmas(db);

  if (loadVector) {
    _loadVectorSearchExtension(db);
  }

  return db;
}

function hasFts5Support(conn: Partial<dbSchema.DbSchemaConnection> | null | undefined): boolean {
  return dbSchema.hasFts5Support(conn);
}

const _backupAdapter: BackupDatabaseFn = (label, srcPath) => backupDatabase(label, srcPath);

function setupSchema(conn: dbSchema.DbSchemaConnection): dbSchema.DbSchemaConnection {
  return dbSchema.setupSchema(conn, _backupAdapter);
}

function ensureSchema(conn: dbSchema.DbSchemaConnection): void {
  dbSchema.ensureSchema(conn, _backupAdapter);
}

function validateCanonicalSchema(conn: dbSchema.DbSchemaConnection): { valid: boolean; errors: string[] } {
  return dbSchema.validateCanonicalSchema(conn);
}

function _replaceNearMatch(match: string, nears: string[]): string {
  const validPattern = /^NEAR\(\s*[a-zA-Z0-9_-]+(?:\s+[a-zA-Z0-9_-]+)+(?:\s*,\s*\d+)?\s*\)$/i;
  const innerMatch = match.match(/\(([^)]*)\)/);
  const innerText = innerMatch ? innerMatch[1] : '';
  if (validPattern.test(match)) {
    const innerCleaned = innerText.trim().split(/\s+/).join(' ');
    const placeholder = `__NEAR_PLACEHOLDER_${nears.length}__`;
    nears.push(`NEAR(${innerCleaned})`);
    return placeholder;
  }
  return `near ${innerText}`;
}

function _isDanglingOperator(words: string[], i: number): boolean {
  if (i === 0 || i === words.length - 1) return true;
  const prevW = words[i - 1].toUpperCase();
  const nextW = words[i + 1].toUpperCase();
  return ['AND', 'OR', 'NOT'].includes(prevW) || ['AND', 'OR', 'NOT'].includes(nextW);
}

function _sanitizeWord(words: string[], i: number): string {
  const w = words[i];
  const wUpper = w.toUpperCase();
  if (['AND', 'OR', 'NOT'].includes(wUpper)) {
    return _isDanglingOperator(words, i) ? w.toLowerCase() : wUpper;
  }
  if (wUpper === 'NEAR') {
    return w.toLowerCase();
  }
  return w;
}

function sanitizeFts5Query(query: unknown): string {
  if (!query || typeof query !== 'string') return '';
  let q = query.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  const nears: string[] = [];
  q = q.replace(/\bNEAR\s*\(([^)]*)\)/gi, (match) => _replaceNearMatch(match, nears));

  q = q.replace(/[^\p{L}\p{N}_\s*()"]/gu, ' ');
  if ((q.match(/"/g) || []).length % 2 !== 0) {
    q = q.replace(/"/g, ' ');
  }
  if ((q.match(/\(/g) || []).length !== (q.match(/\)/g) || []).length) {
    q = q.replace(/[()]/g, ' ');
  }
  q = q.replace(/(?<![a-zA-Z0-9])\*/g, ' ');
  q = q.replace(/\*(?=[a-zA-Z0-9])/g, ' ');

  for (let i = 0; i < nears.length; i++) {
    q = q.replace(`__NEAR_PLACEHOLDER_${i}__`, nears[i]);
  }

  const words = q.trim().split(/\s+/).filter(Boolean);
  const sanitizedWords = words.map((_, i) => _sanitizeWord(words, i));
  return sanitizedWords.join(' ');
}

/**
 * Rebuilds all FTS5 full-text search indexes (skills_fts and persona_memories_fts).
 * Safe against missing tables or environments lacking FTS5 support.
 */
function rebuildAllFts(conn: Database | null = null): RebuildFtsResult {
  let shouldClose = false;
  let activeConn = conn;
  if (!activeConn) {
    activeConn = getConnection();
    shouldClose = true;
  }
  try {
    if (!hasFts5Support(activeConn)) {
      return { rebuilt: false, reason: 'fts5_not_supported', tables: [] };
    }
    const rebuiltTables: string[] = [];
    try {
      activeConn.exec("INSERT INTO skills_fts(skills_fts) VALUES('rebuild')");
      rebuiltTables.push('skills_fts');
    } catch (_) { /* skills_fts may not exist yet */ }
    try {
      activeConn.exec("INSERT INTO persona_memories_fts(persona_memories_fts) VALUES('rebuild')");
      rebuiltTables.push('persona_memories_fts');
    } catch (_) { /* persona_memories_fts may not exist yet */ }
    try {
      activeConn.exec("INSERT INTO code_chunks_fts(code_chunks_fts) VALUES('rebuild')");
      rebuiltTables.push('code_chunks_fts');
    } catch (_) { /* code_chunks_fts may not exist yet */ }
    return { rebuilt: rebuiltTables.length > 0, tables: rebuiltTables };
  } finally {
    if (shouldClose && activeConn) {
      try { activeConn.close(); } catch (_) { /* ignore close error */ }
    }
  }
}

/**
 * Creates an online SQLite database backup using VACUUM INTO.
 * Safe to execute concurrently while the daemon or transactions are active.
 */
function backupDatabase(
  targetPath: string | null = null,
  sourceDbPath: string | null = null,
  overwrite = true
): BackupDatabaseResult {
  const src = path.normalize(sourceDbPath || currentDbPath);
  if (!fs.existsSync(src)) {
    throw new Error(`Source database does not exist: ${src}`);
  }

  let dest = targetPath;
  if (!dest) {
    const backupDir = path.join(path.dirname(src), 'backups');
    if (!fs.existsSync(backupDir)) {
      fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    } else {
      try { fs.chmodSync(backupDir, 0o700); } catch (_) { /* ignore chmod error */ }
    }
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    dest = path.join(backupDir, `konoha_backup_${timestamp}.db`);
  }

  dest = path.resolve(dest);
  const destDir = path.dirname(dest);
  if (!fs.existsSync(destDir)) {
    fs.mkdirSync(destDir, { recursive: true, mode: 0o700 });
  } else {
    try { fs.chmodSync(destDir, 0o700); } catch (_) { /* ignore chmod error */ }
  }

  if (fs.existsSync(dest) && !overwrite) {
    throw new Error(`Backup target file already exists: ${dest}`);
  }

  const tempDest = path.join(
    destDir,
    `.konoha_backup_tmp_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.db`
  );
  const conn = getConnection(src, false);
  try {
    conn.prepare('VACUUM INTO ?').run(tempDest);
    try { fs.chmodSync(tempDest, 0o600); } catch (err) { swallow(err, 'db#backupChmod'); }
    if (fs.existsSync(dest)) fs.unlinkSync(dest);
    fs.renameSync(tempDest, dest);
    const stat = fs.statSync(dest);
    return {
      success: true,
      targetPath: dest,
      sizeBytes: stat.size
    };
  } catch (err) {
    try {
      if (fs.existsSync(tempDest)) fs.unlinkSync(tempDest);
    } catch (cleanupErr) {
      swallow(cleanupErr, 'db#backupCleanup');
    }
    throw err;
  } finally {
    try { conn.close(); } catch (closeErr) { swallow(closeErr, 'db#backupClose'); }
  }
}

const dbExports = {
  get DB_PATH(): string {
    return currentDbPath;
  },
  set DB_PATH(val: string) {
    currentDbPath = val;
    if (val) process.env.KONOHA_DB_PATH = val;
    else delete process.env.KONOHA_DB_PATH;
  },
  backupDatabase,
  getConnection,
  get_connection: getConnection,
  openRawConnection,
  getDb: getConnection,
  hasFts5Support,
  has_fts5_support: hasFts5Support,
  rebuildAllFts,
  sanitizeFts5Query,
  sanitize_fts5_query: sanitizeFts5Query,
  setupSchema,
  setup_schema: setupSchema,
  ensureSchema,
  ensure_schema: ensureSchema,
  validateCanonicalSchema
};

export = dbExports;
