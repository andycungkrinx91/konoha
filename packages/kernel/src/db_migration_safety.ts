/**
 * src/db_migration_safety.ts — Fail-closed pre-migration backup, header/B-tree
 * verification, and rollback helpers for Konoha SQLite schema migrations.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { hasCanonicalCodeChunksLayout } from './code_intel_ddl';
import { hasCanonicalMemoryBrainLayout, type SqliteConnectionLike } from './memory_brain_ddl';
import { backupVaultSidecars, resolveBackupVaultSidecars, restoreVaultSidecars } from './vault_sidecars';

const SQLITE_HEADER_MAGIC = 'SQLite format 3\0';

interface ReadOnlySqliteConnection extends SqliteConnectionLike {
  isOpen?: boolean;
  close(): void;
}

type DatabaseSyncConstructor = new (
  location: string,
  options?: { readOnly?: boolean; allowExtension?: boolean }
) => ReadOnlySqliteConnection;

export interface BackupConnLike extends SqliteConnectionLike {
  name?: string;
}

export interface VerifyBackupResult {
  ok: true;
  backupPath: string;
  sizeBytes: number;
}

export interface PreMigrationBackupOptions {
  currentVersion?: number;
  targetVersion?: number;
}

export interface PreMigrationBackupResult {
  created: boolean;
  backupPath: string | null;
  skipped: boolean;
}

export type BackupProviderResult =
  | boolean
  | string
  | { ok?: boolean; success?: boolean; targetPath?: string; backupPath?: string }
  | null
  | undefined;

export type BackupDatabaseFn = (label: string | null, dbPath: string) => BackupProviderResult;

interface NameRow {
  name: string;
}

interface ForeignKeyRow {
  table: string;
}

interface TableColumnRow {
  name: string;
  pk: number;
}

function _loadDatabaseSyncReadOnly(): DatabaseSyncConstructor {
  const originalEmitWarning = process.emitWarning;
  process.emitWarning = function suppressSqliteWarning(warning: string | Error, ...rest: unknown[]): void {
    const text = typeof warning === 'string' ? warning : String((warning && warning.message) || '');
    if (text.includes('SQLite is an experimental feature')) return;
    (originalEmitWarning as (...args: unknown[]) => void).call(process, warning, ...rest);
  } as typeof process.emitWarning;
  try {
    return (require('node:sqlite') as { DatabaseSync: DatabaseSyncConstructor }).DatabaseSync;
  } finally {
    process.emitWarning = originalEmitWarning;
  }
}

/**
 * Verifies a pre-migration SQLite backup file exists, is a regular non-symlink
 * file of at least 100 bytes with valid SQLite magic header, and passes integrity_check.
 * Fails closed by throwing PRE_MIGRATION_BACKUP_FAILED on any mismatch.
 */
function verifySqliteBackupFile(backupPath: unknown): VerifyBackupResult {
  if (!backupPath || typeof backupPath !== 'string') {
    throw new Error('PRE_MIGRATION_BACKUP_FAILED: backup path is missing');
  }
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(backupPath);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`PRE_MIGRATION_BACKUP_FAILED: cannot stat backup '${backupPath}': ${msg}`);
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`PRE_MIGRATION_BACKUP_FAILED: backup is not a regular file '${backupPath}'`);
  }
  if (stat.size < 100) {
    throw new Error(`PRE_MIGRATION_BACKUP_FAILED: backup file is empty/truncated (${stat.size} bytes)`);
  }

  let fd: number | null = null;
  const header = Buffer.alloc(16);
  try {
    fd = fs.openSync(backupPath, 'r');
    fs.readSync(fd, header, 0, 16, 0);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`PRE_MIGRATION_BACKUP_FAILED: cannot read SQLite header from '${backupPath}': ${msg}`);
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
  if (header.toString('utf8', 0, 16) !== SQLITE_HEADER_MAGIC) {
    throw new Error(`PRE_MIGRATION_BACKUP_FAILED: invalid SQLite header magic in '${backupPath}'`);
  }

  let roDb: ReadOnlySqliteConnection | null = null;
  try {
    const DatabaseSync = _loadDatabaseSyncReadOnly();
    roDb = new DatabaseSync(backupPath, { readOnly: true, allowExtension: false });
    roDb.exec('PRAGMA trusted_schema = OFF; PRAGMA cell_size_check = ON;');
    const row = roDb.prepare('PRAGMA integrity_check;').get() as Record<string, unknown> | undefined;
    const verdict = row ? Object.values(row)[0] : null;
    if (verdict !== 'ok') {
      throw new Error(`integrity_check returned '${String(verdict)}'`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`PRE_MIGRATION_BACKUP_FAILED: backup integrity check failed (${msg})`);
  } finally {
    if (roDb && roDb.isOpen) {
      try { roDb.close(); } catch { /* ignore */ }
    }
  }
  return { ok: true, backupPath, sizeBytes: stat.size };
}

function needsSchemaMigrationOrRepair(
  conn: SqliteConnectionLike,
  currentVersion: number,
  targetVersion: number
): boolean {
  const existingTables = new Set(
    (conn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as NameRow[])
      .map((r) => r.name)
  );
  if (existingTables.size === 0) return false;
  if (currentVersion < targetVersion) return true;

  if (existingTables.has('persona_memories')) {
    const fks = conn.prepare('PRAGMA foreign_key_list(persona_memories)').all() as ForeignKeyRow[];
    if (!fks.some((fk) => fk.table === 'projects')) return true;
  }
  if (existingTables.has('active_sessions')) {
    const cols = conn.prepare('PRAGMA table_info(active_sessions)').all() as TableColumnRow[];
    if (!cols.some((c) => c.name === 'project_hash') || !cols.some((c) => c.name === 'session_id' && c.pk > 0)) {
      return true;
    }
  }
  if (existingTables.has('code_chunks') && !hasCanonicalCodeChunksLayout(conn)) {
    return true;
  }
  if (existingTables.has('persona_memories') && !hasCanonicalMemoryBrainLayout(conn)) {
    return true;
  }
  return false;
}

/**
 * Creates and verifies an online backup before any schema-altering migration runs on disk.
 * Never swallows errors; throws PRE_MIGRATION_BACKUP_FAILED fail-closed.
 */
function createAndVerifyPreMigrationBackup(
  conn: BackupConnLike,
  backupDatabaseFn?: BackupDatabaseFn | null,
  options: PreMigrationBackupOptions = {}
): PreMigrationBackupResult {
  const dbPath = conn && typeof conn.name === 'string' ? conn.name : null;
  if (!dbPath || dbPath === ':memory:' || !fs.existsSync(dbPath)) {
    return { created: false, backupPath: null, skipped: true };
  }
  const st = fs.statSync(dbPath, { throwIfNoEntry: false });
  if (!st || !st.isFile() || st.size < 100) {
    return { created: false, backupPath: null, skipped: true };
  }
  if (!needsSchemaMigrationOrRepair(conn, options.currentVersion || 0, options.targetVersion || 0)) {
    return { created: false, backupPath: null, skipped: true };
  }

  if (typeof backupDatabaseFn === 'function') {
    let res: BackupProviderResult;
    try {
      res = backupDatabaseFn(null, dbPath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`PRE_MIGRATION_BACKUP_FAILED: ${msg}`);
    }
    if (res === false || (typeof res === 'object' && res !== null && (res.ok === false || res.success === false))) {
      throw new Error('PRE_MIGRATION_BACKUP_FAILED: backup provider reported failure');
    }
    const candidate = typeof res === 'string' ? res : (typeof res === 'object' && res !== null ? (res.targetPath || res.backupPath || null) : null);
    if (candidate) {
      verifySqliteBackupFile(candidate);
      backupVaultSidecars(dbPath, candidate);
      return { created: true, backupPath: candidate, skipped: false };
    }
    return { created: false, backupPath: null, skipped: false };
  }

  const backupDir = path.join(path.dirname(dbPath), 'backups');
  const stamp = `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`;
  const dest = path.join(backupDir, `konoha_pre_mig_${stamp}.db`);
  try {
    if (!fs.existsSync(backupDir)) {
      fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    }
    conn.prepare('VACUUM INTO ?').run(dest);
    try { fs.chmodSync(dest, 0o600); } catch { /* posix permission hardening */ }
    verifySqliteBackupFile(dest);
    backupVaultSidecars(dbPath, dest);
    return { created: true, backupPath: dest, skipped: false };
  } catch (err) {
    try {
      if (fs.existsSync(dest)) fs.unlinkSync(dest);
    } catch { /* cleanup invalid partial backup */ }
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.startsWith('PRE_MIGRATION_BACKUP_FAILED:')) {
      throw err;
    }
    throw new Error(`PRE_MIGRATION_BACKUP_FAILED: ${msg}`);
  }
}

function restoreFromVerifiedBackupFile(targetDbPath: string, backupPath: string): string {
  verifySqliteBackupFile(backupPath);
  resolveBackupVaultSidecars(backupPath, targetDbPath);
  const stage = `${targetDbPath}.restore-tmp-${process.pid}`;
  fs.copyFileSync(backupPath, stage);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const sidecar = `${targetDbPath}${suffix}`;
    try {
      if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
    } catch { /* ignore missing sidecar */ }
  }
  fs.renameSync(stage, targetDbPath);
  if (process.platform !== 'win32') {
    try { fs.chmodSync(targetDbPath, 0o600); } catch { /* posix permission hardening */ }
  }
  restoreVaultSidecars(backupPath, targetDbPath);
  return targetDbPath;
}

export {
  verifySqliteBackupFile,
  needsSchemaMigrationOrRepair,
  createAndVerifyPreMigrationBackup,
  restoreFromVerifiedBackupFile
};
