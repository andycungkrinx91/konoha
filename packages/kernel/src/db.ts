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
import { isLabDbPath } from './db_paths';
import { loadOptionalHostModule } from './host_module_loader';
import { swallow } from './swallowed_error';
import { backupVaultSidecars } from './vault_sidecars';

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

const SQLITE_HEADER_MAGIC = 'SQLite format 3\0';

function _hasValidSqliteHeader(filePath: string): { valid: boolean; reason?: string } {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size < 100) {
      return { valid: false, reason: `file smaller than 100-byte SQLite header (${stat.size} bytes)` };
    }
    const fd = fs.openSync(filePath, 'r');
    const headerBuf = Buffer.alloc(16);
    try {
      fs.readSync(fd, headerBuf, 0, 16, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (headerBuf.toString('utf8', 0, 16) !== SQLITE_HEADER_MAGIC) {
      return { valid: false, reason: 'missing SQLite format 3 header magic' };
    }
    return { valid: true };
  } catch (err) {
    return { valid: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

function _migrateLegacySkillsDb(dir: string, targetPath: string): void {
  if (fs.existsSync(targetPath)) return;
  const legacyPath = path.join(dir, 'skills.db');
  if (!fs.existsSync(legacyPath)) return;
  const headerCheck = _hasValidSqliteHeader(legacyPath);
  if (!headerCheck.valid) {
    process.stderr.write(
      `[konoha db] Warning: skipping corrupt legacy skills.db at ${legacyPath} (${headerCheck.reason || 'invalid SQLite header'}).\n`
    );
    return;
  }
  try {
    fs.copyFileSync(legacyPath, targetPath);
    if (fs.existsSync(legacyPath + '-wal')) {
      try { fs.copyFileSync(legacyPath + '-wal', targetPath + '-wal'); } catch (err) { swallow(err, 'db#migrateLegacyWal'); }
    }
    if (fs.existsSync(legacyPath + '-shm')) {
      try { fs.copyFileSync(legacyPath + '-shm', targetPath + '-shm'); } catch (err) { swallow(err, 'db#migrateLegacyShm'); }
    }
  } catch (err) { swallow(err, 'db#migrateLegacySkillsDb'); }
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
  } catch (err) { swallow(err, 'db#loadVectorSearchExtension'); }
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

  if (isLabDbPath(targetPath)) {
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
  if (prevW === '(' || prevW.endsWith('(') || nextW === ')' || nextW.startsWith(')')) return true;
  return ['AND', 'OR', 'NOT'].includes(prevW) || ['AND', 'OR', 'NOT'].includes(nextW);
}

function _sanitizeWord(words: string[], i: number): string {
  const w = words[i];
  const match = w.match(/^(\(*)([a-zA-Z]+)(\)*)$/);
  if (match) {
    const [, lead, core, trail] = match;
    const coreUpper = core.toUpperCase();
    if (['AND', 'OR', 'NOT'].includes(coreUpper)) {
      const dangling = Boolean(lead) || Boolean(trail) || _isDanglingOperator(words, i);
      return `${lead}${dangling ? core.toLowerCase() : coreUpper}${trail}`;
    }
    if (coreUpper === 'NEAR') {
      return `${lead}${core.toLowerCase()}${trail}`;
    }
  }
  return w;
}

function _hasBalancedParens(text: string): boolean {
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

const FTS5_OPERATORS = new Set(['AND', 'OR', 'NOT']);

function sanitizeFts5Query(query: unknown, options?: { exactPhraseBoost?: boolean }): string {
  if (!query || typeof query !== 'string') return '';
  let q = query.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  const nears: string[] = [];
  q = q.replace(/\bNEAR\s*\(([^)]*)\)/gi, (match) => _replaceNearMatch(match, nears));

  q = q.replace(/[^\p{L}\p{N}_\s*()"]/gu, ' ');
  if ((q.match(/"/g) || []).length % 2 !== 0) {
    q = q.replace(/"/g, ' ');
  }
  q = q.replace(/"\s*"/g, ' ');
  if (!_hasBalancedParens(q)) {
    q = q.replace(/[()]/g, ' ');
  }
  q = q.replace(/(?<![a-zA-Z0-9])\*/g, ' ');
  q = q.replace(/\*(?=[a-zA-Z0-9])/g, ' ');
  let prev = '';
  while (prev !== q) {
    prev = q;
    q = q.replace(/\(\s*(?:(?:AND|OR|NOT)\b\s*)*\)/gi, ' ');
  }

  for (let i = 0; i < nears.length; i++) {
    q = q.replace(`__NEAR_PLACEHOLDER_${i}__`, nears[i]);
  }

  const words = q.trim().split(/\s+/).filter(Boolean);
  const sanitizedWords = words.map((_, i) => _sanitizeWord(words, i));
  if (
    options?.exactPhraseBoost
    && nears.length === 0
    && sanitizedWords.length >= 2
    && sanitizedWords.every((w) => !FTS5_OPERATORS.has(w) && /^[\p{L}\p{N}_]+$/u.test(w))
  ) {
    return `"${sanitizedWords.join(' ')}"* OR ${sanitizedWords.map((t) => `"${t}"*`).join(' OR ')}`;
  }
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
    } catch (err) { swallow(err, 'db#rebuildSkillsFts'); }
    try {
      activeConn.exec("INSERT INTO persona_memories_fts(persona_memories_fts) VALUES('rebuild')");
      rebuiltTables.push('persona_memories_fts');
    } catch (err) { swallow(err, 'db#rebuildPersonaMemoriesFts'); }
    try {
      activeConn.exec("INSERT INTO code_chunks_fts(code_chunks_fts) VALUES('rebuild')");
      rebuiltTables.push('code_chunks_fts');
    } catch (err) { swallow(err, 'db#rebuildCodeChunksFts'); }
    return { rebuilt: rebuiltTables.length > 0, tables: rebuiltTables };
  } finally {
    if (shouldClose && activeConn) {
      try { activeConn.close(); } catch (err) { swallow(err, 'db#rebuildFtsClose'); }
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
      try { fs.chmodSync(backupDir, 0o700); } catch (err) { swallow(err, 'db#backupDirChmod'); }
    }
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    dest = path.join(backupDir, `konoha_backup_${timestamp}.db`);
  }

  dest = path.resolve(dest);
  const destDir = path.dirname(dest);
  if (!fs.existsSync(destDir)) {
    fs.mkdirSync(destDir, { recursive: true, mode: 0o700 });
  } else {
    try { fs.chmodSync(destDir, 0o700); } catch (err) { swallow(err, 'db#destDirChmod'); }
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
    const sidecarResult = backupVaultSidecars(src, dest);
    const stat = fs.statSync(dest);
    return {
      success: true,
      targetPath: dest,
      sizeBytes: stat.size,
      ...(sidecarResult.backedUp.length > 0 ? { sidecars: sidecarResult.backedUp } : {})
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

interface PooledEntry {
  key: string;
  targetPath: string;
  loadVector: boolean;
  conn: Database;
  inodeIdentity: string | null;
  activeLeases: number;
  idleTimer: NodeJS.Timeout | null;
  retired?: boolean;
}

const MAX_POOLED_CONNECTIONS = 16;
const DEFAULT_POOL_IDLE_MS = (process.platform === 'win32' || process.env.KONOHA_TEST_SANDBOX === '1') ? 0 : 250;
const _pooledConnections = new Map<string, PooledEntry>();
let _poolIdleMs = DEFAULT_POOL_IDLE_MS;
let _exitCleanupRegistered = false;

function _getFileInodeIdentity(targetPath: string): string | null {
  try {
    const st = fs.statSync(targetPath, { throwIfNoEntry: false });
    if (!st || !st.isFile()) return null;
    return `${st.dev}:${st.ino}`;
  } catch (err) {
    swallow(err, 'db#getFileInodeIdentity');
    return null;
  }
}

function _clearEntryTimer(entry: PooledEntry): void {
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
}

function _retirePooledEntry(entry: PooledEntry): void {
  _clearEntryTimer(entry);
  entry.retired = true;
  if (_pooledConnections.get(entry.key) === entry) {
    _pooledConnections.delete(entry.key);
  }
}

function _destroyPooledEntry(entry: PooledEntry): void {
  _retirePooledEntry(entry);
  if (entry.activeLeases > 0) return;
  try {
    if (entry.conn.open) entry.conn.close();
  } catch (err) {
    swallow(err, 'db#destroyPooledEntry');
  }
}

function _scheduleIdleClose(entry: PooledEntry): void {
  _clearEntryTimer(entry);
  if (entry.activeLeases > 0) return;
  if (_poolIdleMs <= 0) {
    _destroyPooledEntry(entry);
    return;
  }
  entry.idleTimer = setTimeout(() => {
    entry.idleTimer = null;
    if (entry.activeLeases <= 0) {
      _destroyPooledEntry(entry);
    }
  }, _poolIdleMs);
  entry.idleTimer.unref();
}

type DbCloseListener = (resolvedDbPath: string | null) => void;
const _dbCloseListeners = new Set<DbCloseListener>();

function registerDbCloseListener(listener: DbCloseListener): () => void {
  if (typeof listener === 'function') {
    _dbCloseListeners.add(listener);
  }
  return () => {
    _dbCloseListeners.delete(listener);
  };
}

function _notifyDbCloseListeners(resolvedDbPath: string | null): void {
  for (const listener of Array.from(_dbCloseListeners)) {
    try {
      listener(resolvedDbPath);
    } catch (err) {
      swallow(err, 'db#closeListener');
    }
  }
}

function closePooledConnections(dbPath: string | null = null): void {
  if (dbPath === null) {
    for (const entry of Array.from(_pooledConnections.values())) {
      _destroyPooledEntry(entry);
    }
    _notifyDbCloseListeners(null);
    return;
  }
  const resolved = path.resolve(path.normalize(dbPath));
  for (const entry of Array.from(_pooledConnections.values())) {
    if (entry.targetPath === resolved) {
      _destroyPooledEntry(entry);
    }
  }
  _notifyDbCloseListeners(resolved);
}

function setPoolIdleMs(ms: number): void {
  _poolIdleMs = Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : DEFAULT_POOL_IDLE_MS;
  for (const entry of Array.from(_pooledConnections.values())) {
    if (entry.activeLeases <= 0 && (_poolIdleMs <= 0 || entry.idleTimer)) {
      _scheduleIdleClose(entry);
    }
  }
}

function _isPooledEntryValid(entry: PooledEntry): boolean {
  if (!entry.conn.open || entry.conn.inTransaction) return false;
  const currentInode = _getFileInodeIdentity(entry.targetPath);
  if (entry.inodeIdentity === null) {
    if (currentInode !== null) entry.inodeIdentity = currentInode;
    return true;
  }
  return currentInode !== null && currentInode === entry.inodeIdentity;
}

function _evictOldestIdleEntry(): void {
  if (_pooledConnections.size < MAX_POOLED_CONNECTIONS) return;
  for (const entry of _pooledConnections.values()) {
    if (entry.activeLeases <= 0) {
      _destroyPooledEntry(entry);
      return;
    }
  }
}

function _wrapPooledLease(entry: PooledEntry): Database {
  let released = false;
  const releaseLease = (): void => {
    if (released) return;
    released = true;
    entry.activeLeases = Math.max(0, entry.activeLeases - 1);
    if (entry.retired) {
      if (entry.activeLeases === 0) _destroyPooledEntry(entry);
      return;
    }
    if (!entry.conn.open) {
      _destroyPooledEntry(entry);
      return;
    }
    if (entry.conn.inTransaction) {
      if (entry.activeLeases === 0) _destroyPooledEntry(entry);
      return;
    }
    if (entry.inodeIdentity === null) {
      entry.inodeIdentity = _getFileInodeIdentity(entry.targetPath);
    }
    if (entry.activeLeases === 0) {
      _scheduleIdleClose(entry);
    }
  };

  return new Proxy(entry.conn, {
    get(target, prop, receiver) {
      if (prop === 'open') return !released && target.open;
      if (prop === 'close') return () => {
        releaseLease();
        return receiver;
      };
      const val = Reflect.get(target, prop, target);
      return typeof val === 'function' ? val.bind(target) : val;
    }
  });
}

/**
 * Acquire a reusable connection handle per normalized file path and vector flag.
 * Calling `.close()` on the returned wrapper releases the lease and arms an
 * unref'd idle timer so hot-path bursts reuse one WAL connection without leaking
 * file locks on short scripts or Windows test cleanups.
 */
function acquirePooledConnection(dbPath: string | null = null, loadVector = true): Database {
  const rawPath = dbPath !== null ? dbPath : currentDbPath;
  if (rawPath === ':memory:') {
    return getConnection(':memory:', loadVector);
  }
  const targetPath = path.resolve(path.normalize(rawPath));
  const key = `${targetPath}::vec=${loadVector ? 1 : 0}`;
  let entry = _pooledConnections.get(key);
  if (entry && entry.conn.open && entry.conn.inTransaction) {
    if (entry.activeLeases > 0) {
      return getConnection(targetPath, loadVector);
    }
    _destroyPooledEntry(entry);
    entry = undefined;
  } else if (entry && !_isPooledEntryValid(entry)) {
    _destroyPooledEntry(entry);
    entry = undefined;
  }
  if (!entry) {
    _evictOldestIdleEntry();
    const conn = getConnection(targetPath, loadVector);
    entry = {
      key,
      targetPath,
      loadVector,
      conn,
      inodeIdentity: _getFileInodeIdentity(targetPath),
      activeLeases: 0,
      idleTimer: null
    };
    _pooledConnections.set(key, entry);
    if (!_exitCleanupRegistered) {
      process.once('exit', () => closePooledConnections());
      _exitCleanupRegistered = true;
    }
  }
  _clearEntryTimer(entry);
  entry.activeLeases += 1;
  return _wrapPooledLease(entry);
}

const dbExports = {
  get DB_PATH(): string {
    return currentDbPath;
  },
  set DB_PATH(val: string) {
    if (val && currentDbPath && path.resolve(path.normalize(val)) !== path.resolve(path.normalize(currentDbPath))) {
      closePooledConnections(currentDbPath);
    }
    currentDbPath = val;
    if (val) process.env.KONOHA_DB_PATH = val;
    else delete process.env.KONOHA_DB_PATH;
  },
  acquirePooledConnection,
  closePooledConnections,
  registerDbCloseListener,
  setPoolIdleMs,
  backupDatabase,
  getConnection,
  openRawConnection,
  getDb: getConnection,
  hasFts5Support,
  rebuildAllFts,
  sanitizeFts5Query,
  setupSchema,
  ensureSchema,
  validateCanonicalSchema
};

export = dbExports;
