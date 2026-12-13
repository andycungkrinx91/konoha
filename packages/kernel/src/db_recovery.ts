'use strict';

/**
 * src/db_recovery.ts — SQLite Database Integrity Checking & Recovery Engine.
 *
 * Provides deterministic corruption detection, integrity verification,
 * strict path/symlink/boundary validation, isolated staging, concurrency locking,
 * atomic archiving of damaged database files, and safe restoration from
 * verified backups or the constrained in-process SQLite salvage pipeline.
 */

import fs = require('fs');
import path = require('path');
import os = require('os');
import salvageMod = require('./db_recovery_salvage.js');
import vaultSidecarsMod = require('./vault_sidecars.js');
import { resolveKernelRepoRoot } from './host_module_loader.js';
import { swallow } from './swallowed_error.js';

type SwallowedErrorMod = typeof import('./swallowed_error.js');

interface SqliteStatementSync {
  all: (...params: unknown[]) => Record<string, unknown>[];
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
}
interface SqliteDatabaseSync {
  isOpen?: boolean;
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatementSync;
  close: () => void;
}
type DatabaseSyncCtor = new (filename: string, options?: { readOnly?: boolean; allowExtension?: boolean }) => SqliteDatabaseSync;
type ValidatePathResult = { ok: true; resolved: string } | { ok: false; code: string; reason: string };
interface ValidatePathOptions { allowedRoots?: string[]; requireDbExtension?: boolean; mustExist?: boolean; }
interface RestoreDatabaseOptions {
  dbPath: string; targetPath?: string; backupPath?: string | null; force?: boolean; _simulateAtomicFailure?: boolean;
}
interface IntegrityCheckResult { ok: boolean; status: string; details: string[]; }
interface DatabaseHealthReport {
  ok: boolean; integrity: string; foreignKeyViolations: number; userVersion: number | null; schemaVersion: number; ftsAvailable: boolean;
}
interface RestoreDatabaseResult {
  restored: boolean; method: string; source: string; target: string; archived: string | null;
  restoredSidecars?: string[];
  salvagedTables?: number; salvagedRows?: number; rejectedObjects?: unknown[]; details: string;
}
type CheckResult = { ok: true } | { ok: false; code: string; reason: string };
type CodedErr = Error & { code?: string };

const SQLITE_HEADER_MAGIC = 'SQLite format 3\0';
const DB_IDENTITY_EXT_RE = /\.(?:db|sqlite|sqlite3|backup)(?:[._-][A-Za-z0-9._-]+)?$/i;
const LOCK_STALE_MS = 120000;
const ACTIVE_IN_PROCESS_LOCKS = new Set<string>();

function loadDatabaseSync(): DatabaseSyncCtor {
  const originalEmitWarning = process.emitWarning;
  process.emitWarning = function suppressSqliteWarning(warning: string | Error, ...rest: unknown[]): void {
    const text = typeof warning === 'string' ? warning : String((warning && warning.message) || '');
    if (text.includes('SQLite is an experimental feature')) return undefined;
    return (originalEmitWarning as (...args: unknown[]) => void).call(process, warning, ...rest);
  } as typeof process.emitWarning;
  try {
    return (require('node:sqlite') as { DatabaseSync: DatabaseSyncCtor }).DatabaseSync;
  } finally {
    process.emitWarning = originalEmitWarning;
  }
}

function normalizeForCompare(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isSubpathOf(childPath: string, parentDir: string): boolean {
  const normChild = normalizeForCompare(childPath);
  const normParent = normalizeForCompare(parentDir);
  if (normChild === normParent) return false;
  const rel = path.relative(normParent, normChild);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function isSameOrSubpathOf(targetPath: string, rootDir: string): boolean {
  const normTarget = normalizeForCompare(targetPath);
  const normRoot = normalizeForCompare(rootDir);
  return normTarget === normRoot || isSubpathOf(normTarget, normRoot);
}

function getForbiddenRoots(): string[] {
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  const roots = [
    '/etc', '/bin', '/sbin', '/usr/bin', '/usr/sbin', '/usr/lib', '/lib', '/lib64',
    '/proc', '/sys', '/dev', '/boot', '/root', '/var/log', '/var/run', '/var/spool',
    path.join(home, '.ssh'), path.join(home, '.gnupg'), path.join(home, '.aws'), path.join(home, '.kube')
  ];
  if (process.platform === 'win32') {
    const sysRoot = process.env.SystemRoot || 'C:\\Windows';
    roots.push(sysRoot, 'C:\\Program Files', 'C:\\Program Files (x86)');
  }
  return roots;
}

function getAllowedRoots(): string[] {
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  const realHome = os.homedir();
  const roots = [
    path.join(home, '.konoha'), path.join(realHome, '.konoha'),
    path.join(home, '.agents'), path.join(realHome, '.agents'),
    process.cwd(), resolveKernelRepoRoot(__dirname), os.tmpdir()
  ];
  if (process.platform !== 'win32') roots.push('/tmp', '/private/tmp');
  if (process.env.KONOHA_DB_PATH && !/[\x00-\x1f\x7f]/.test(process.env.KONOHA_DB_PATH)) {
    roots.push(path.dirname(path.resolve(process.env.KONOHA_DB_PATH)));
  }
  if (process.env.KONOHA_WORKSPACE) roots.push(path.resolve(process.env.KONOHA_WORKSPACE));
  if (process.env.KONOHA_ALLOWED_DB_ROOTS) {
    for (const part of process.env.KONOHA_ALLOWED_DB_ROOTS.split(path.delimiter)) {
      if (part && part.trim()) roots.push(path.resolve(part.trim()));
    }
  }
  return Array.from(new Set(roots.map((r) => path.resolve(r))));
}

function checkAncestorSymlinks(resolvedPath: string, matchedRoot: string): CheckResult {
  let current = path.dirname(resolvedPath);
  const stopRoot = path.resolve(matchedRoot);
  while (isSameOrSubpathOf(current, stopRoot)) {
    try {
      if (fs.lstatSync(current).isSymbolicLink()) {
        return { ok: false, code: 'SYMLINK_REJECTED', reason: `Ancestor directory is a symbolic link: ${current}` };
      }
    } catch (err) {
      const e = err as CodedErr;
      if (e && e.code !== 'ENOENT') return { ok: false, code: 'INVALID_PATH', reason: `Cannot inspect directory ${current}: ${e.message}` };
    }
    const parent = path.dirname(current);
    if (parent === current || normalizeForCompare(current) === normalizeForCompare(stopRoot)) break;
    current = parent;
  }

  let deepestExisting = path.dirname(resolvedPath);
  while (!fs.existsSync(deepestExisting)) {
    const next = path.dirname(deepestExisting);
    if (next === deepestExisting) break;
    deepestExisting = next;
  }
  try {
    const realAncestor = fs.realpathSync(deepestExisting);
    const realRoot = fs.existsSync(stopRoot) ? fs.realpathSync(stopRoot) : stopRoot;
    if (!isSameOrSubpathOf(realAncestor, realRoot)) {
      return { ok: false, code: 'SYMLINK_REJECTED', reason: `Real path escapes allowed boundary: ${resolvedPath}` };
    }
    for (const forbidden of getForbiddenRoots()) {
      if (isSameOrSubpathOf(realAncestor, forbidden)) {
        return { ok: false, code: 'FORBIDDEN_PATH_REJECTED', reason: `Real path resolves inside restricted directory: ${realAncestor}` };
      }
    }
  } catch (err) {
    return { ok: false, code: 'INVALID_PATH', reason: `Realpath verification failed: ${err instanceof Error ? err.message : String(err)}` };
  }
  return { ok: true };
}

function inspectExistingTargetFile(resolved: string, rawPath: string, options: ValidatePathOptions): ValidatePathResult {
  let lstat: fs.Stats | null = null;
  try {
    lstat = fs.lstatSync(resolved);
  } catch (err) {
    const e = err as CodedErr;
    if (e && e.code === 'ENOENT') {
      if (options.mustExist) {
        return { ok: false, code: 'FILE_NOT_FOUND', reason: `Database file does not exist: ${rawPath}` };
      }
    } else {
      return { ok: false, code: 'INVALID_PATH', reason: `Cannot stat path ${rawPath}: ${e.message}` };
    }
  }

  if (!lstat) return { ok: true, resolved };
  if (lstat.isSymbolicLink()) return { ok: false, code: 'SYMLINK_REJECTED', reason: `Symbolic link database file is not permitted: ${resolved}` };
  if (!lstat.isFile()) return { ok: false, code: 'NOT_REGULAR_FILE', reason: `Database path is not a regular file: ${resolved}` };
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  if (uid !== 0 && lstat.uid !== uid) {
    return { ok: false, code: 'OWNERSHIP_MISMATCH', reason: `Database file is not owned by current user: ${resolved}` };
  }
  return { ok: true, resolved };
}

function validateDatabasePath(rawPath: string, options: ValidatePathOptions = {}): ValidatePathResult {
  if (!rawPath || typeof rawPath !== 'string' || rawPath.trim() === '' || rawPath.trim() === ':memory:') {
    return { ok: false, code: 'INVALID_PATH', reason: 'dbPath must be a non-empty file path string' };
  }
  if (/[\x00-\x1f\x7f]/.test(rawPath)) return { ok: false, code: 'CONTROL_CHAR_REJECTED', reason: 'Database path contains forbidden control characters' };
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(rawPath)) {
    return { ok: false, code: 'PATH_TRAVERSAL_REJECTED', reason: `Path traversal sequences (..) are not permitted: ${rawPath}` };
  }

  const resolved = path.resolve(rawPath);
  if (getForbiddenRoots().some((forbidden) => isSameOrSubpathOf(resolved, forbidden))) {
    return { ok: false, code: 'FORBIDDEN_PATH_REJECTED', reason: `Database path is inside restricted system directory: ${resolved}` };
  }

  const allowedRoots = Array.isArray(options.allowedRoots) && options.allowedRoots.length > 0
    ? options.allowedRoots.map((r) => path.resolve(r))
    : getAllowedRoots();
  const matchedRoot = allowedRoots.find((root) => isSubpathOf(resolved, root));
  if (!matchedRoot) {
    return { ok: false, code: 'OUTSIDE_ALLOWED_BOUNDARY', reason: `Database path is outside allowed Konoha boundaries: ${resolved}` };
  }

  const baseName = path.basename(resolved);
  if (options.requireDbExtension !== false && !DB_IDENTITY_EXT_RE.test(baseName)) {
    return { ok: false, code: 'INVALID_DB_IDENTITY', reason: `File does not match expected SQLite database extension (.db, .sqlite, .sqlite3, .backup): ${baseName}` };
  }

  const ancestorCheck = checkAncestorSymlinks(resolved, matchedRoot);
  if (!ancestorCheck.ok) return ancestorCheck;

  return inspectExistingTargetFile(resolved, rawPath, options);
}

function readHeaderStatus(resolvedPath: string): { ok: true; reason: null } | { ok: false; reason: string } {
  try {
    if (fs.statSync(resolvedPath).size < 100) return { ok: false, reason: 'File smaller than minimum SQLite 100-byte header' };
    const fd = fs.openSync(resolvedPath, 'r');
    const headerBuf = Buffer.alloc(16);
    try { fs.readSync(fd, headerBuf, 0, 16, 0); } finally { fs.closeSync(fd); }
    if (headerBuf.toString('utf8', 0, 16) !== SQLITE_HEADER_MAGIC) {
      return { ok: false, reason: 'INVALID_HEADER_MAGIC: missing SQLite format 3 signature' };
    }
    return { ok: true, reason: null };
  } catch (err) {
    return { ok: false, reason: `HEADER_READ_FAILED: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function checkIntegrity(dbPath: string): IntegrityCheckResult {
  if (!dbPath || typeof dbPath !== 'string') return { ok: false, status: 'INVALID_PATH', details: ['dbPath must be a non-empty string'] };
  const pathCheck = validateDatabasePath(dbPath, { mustExist: false, requireDbExtension: true });
  if (!pathCheck.ok) return { ok: false, status: pathCheck.code || 'INVALID_PATH', details: [pathCheck.reason] };
  if (!fs.existsSync(pathCheck.resolved)) return { ok: false, status: 'FILE_NOT_FOUND', details: [`Database file does not exist: ${dbPath}`] };

  const hdr = readHeaderStatus(pathCheck.resolved);
  if (!hdr.ok) return { ok: false, status: 'CORRUPTED', details: [hdr.reason] };

  let db: SqliteDatabaseSync | null = null;
  try {
    const DatabaseSync = loadDatabaseSync();
    db = new DatabaseSync(pathCheck.resolved, { readOnly: true, allowExtension: false });
    db.exec('PRAGMA trusted_schema = OFF;');
    db.exec('PRAGMA cell_size_check = ON;');

    const quickResults = db.prepare('PRAGMA quick_check;').all().map((r) => Object.values(r)[0]);
    const quickOk = quickResults.length === 1 && quickResults[0] === 'ok';
    const fullResults = db.prepare('PRAGMA integrity_check;').all().map((r) => Object.values(r)[0]);
    const fullOk = fullResults.length === 1 && fullResults[0] === 'ok';
    if (quickOk && fullOk) return { ok: true, status: 'OK', details: ['ok'] };
    return { ok: false, status: 'CORRUPTED', details: (!fullOk ? fullResults : quickResults).map(String) };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    return { ok: false, status: 'CORRUPTED', details: [msg || 'SQLite open/pragma execution failed'] };
  } finally {
    if (db && db.isOpen) { try { db.close(); } catch (err) { swallow(err, 'db_recovery#checkIntegrityClose'); } }
  }
}

function detectCorruption(dbPath: string): { corrupt: boolean; ok: boolean; reason: string | null } {
  if (!dbPath || typeof dbPath !== 'string') return { corrupt: true, ok: false, reason: 'Invalid database path' };
  const pathCheck = validateDatabasePath(dbPath, { mustExist: false, requireDbExtension: true });
  if (!pathCheck.ok) return { corrupt: true, ok: false, reason: pathCheck.reason };
  if (!fs.existsSync(pathCheck.resolved)) return { corrupt: true, ok: false, reason: 'FILE_NOT_FOUND' };

  const hdr = readHeaderStatus(pathCheck.resolved);
  if (!hdr.ok) return { corrupt: true, ok: false, reason: hdr.reason };

  const integrity = checkIntegrity(pathCheck.resolved);
  if (!integrity.ok) return { corrupt: true, ok: false, reason: integrity.details.join('; ') };
  return { corrupt: false, ok: true, reason: null };
}

function findLatestVerifiedBackup(dbPath: string): string | null {
  const pathCheck = validateDatabasePath(dbPath, { mustExist: false, requireDbExtension: true });
  if (!pathCheck.ok) return null;

  const resolvedDb = pathCheck.resolved;
  const directBackup = `${resolvedDb}.backup`;
  if (validateDatabasePath(directBackup, { mustExist: true }).ok && checkIntegrity(directBackup).ok) return directBackup;

  const backupDir = path.join(path.dirname(resolvedDb), 'backups');
  if (!fs.existsSync(backupDir)) return null;
  try { if (fs.lstatSync(backupDir).isSymbolicLink()) return null; } catch (err) { swallow(err, 'db_recovery#backupDirStat'); return null; }

  let candidates: string[] = [];
  try {
    candidates = fs.readdirSync(backupDir)
      .filter((f) => (f.endsWith('.db') || f.endsWith('.backup')) && !f.startsWith('-'))
      .map((f) => path.join(backupDir, f))
      .filter((p) => validateDatabasePath(p, { mustExist: true }).ok)
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  } catch (err) {
    swallow(err, 'db_recovery#listBackups');
    return null;
  }

  for (const candidate of candidates) {
    if (checkIntegrity(candidate).ok) return candidate;
  }
  return null;
}

function resolveAndValidateBackup(resolvedDbPath: string, explicitBackup?: string | null): string | null {
  if (!explicitBackup) return findLatestVerifiedBackup(resolvedDbPath);
  const vBackup = validateDatabasePath(explicitBackup, { mustExist: false, requireDbExtension: true });
  if (!vBackup.ok) throw new Error(`Invalid backup path (${vBackup.code}): ${vBackup.reason}`);
  if (!fs.existsSync(vBackup.resolved)) throw new Error(`Specified backup does not exist: ${explicitBackup}`);
  const check = checkIntegrity(vBackup.resolved);
  if (!check.ok) throw new Error(`Specified backup is corrupted: ${check.details.join('; ')}`);
  return vBackup.resolved;
}

function verifySidecarsNotSymlinks(dbFilePath: string): void {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const sidecar = `${dbFilePath}${suffix}`;
    try {
      const st = fs.lstatSync(sidecar);
      if (st.isSymbolicLink() || !st.isFile()) throw new Error(`Unsafe sidecar file rejected: ${sidecar}`);
    } catch (err) {
      const e = err as CodedErr;
      if (e && e.code === 'ENOENT') continue;
      throw err;
    }
  }
}

function acquireRecoveryLock(targetPath: string): () => void {
  const normKey = normalizeForCompare(targetPath);
  if (ACTIVE_IN_PROCESS_LOCKS.has(normKey)) {
    throw new Error(`CONCURRENT_RECOVERY_LOCKED: Recovery already active in process for ${targetPath}`);
  }
  const lockPath = `${targetPath}.recovery.lock`;
  try {
    if (fs.existsSync(lockPath)) {
      const st = fs.lstatSync(lockPath);
      if (!st.isSymbolicLink() && Date.now() - st.mtimeMs > LOCK_STALE_MS) fs.unlinkSync(lockPath);
    }
  } catch (err) { swallow(err, 'db_recovery#staleLockProbe'); }

  let fd: number | null = null;
  try {
    fd = fs.openSync(lockPath, 'wx', 0o600);
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: Date.now(), target: targetPath }), 'utf8');
  } catch (err) {
    const e = err as CodedErr;
    if (e && e.code === 'EEXIST') throw new Error(`CONCURRENT_RECOVERY_LOCKED: Another recovery operation holds lock ${lockPath}`);
    throw new Error(`RECOVERY_LOCK_FAILED: Cannot acquire lock in ${path.dirname(targetPath)}: ${e.message}`);
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch (err) { swallow(err, 'db_recovery#lockFdClose'); } }
  }

  ACTIVE_IN_PROCESS_LOCKS.add(normKey);
  return function releaseLock(): void {
    ACTIVE_IN_PROCESS_LOCKS.delete(normKey);
    try { if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath); } catch (err) { swallow(err, 'db_recovery#releaseLock'); }
  };
}

function archiveDatabaseWithSidecars(dbPath: string): string | null {
  if (!fs.existsSync(dbPath)) return null;
  verifySidecarsNotSymlinks(dbPath);
  const stamp = `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}-${Math.random().toString(36).slice(2, 6)}`;
  const archivePath = `${dbPath}.pre-restore-${stamp}`;
  fs.renameSync(dbPath, archivePath);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const sidecar = `${dbPath}${suffix}`;
    if (fs.existsSync(sidecar)) { try { fs.renameSync(sidecar, `${archivePath}${suffix}`); } catch (err) { swallow(err, 'db_recovery#archiveSidecar'); } }
  }
  return archivePath;
}

function rollbackFromArchive(archivePath: string | null, dbPath: string): void {
  if (!archivePath || !fs.existsSync(archivePath)) return;
  fs.copyFileSync(archivePath, dbPath);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const archivedSidecar = `${archivePath}${suffix}`;
    if (fs.existsSync(archivedSidecar)) fs.copyFileSync(archivedSidecar, `${dbPath}${suffix}`);
  }
}

function removeResidualSidecars(resolvedTarget: string): void {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    try {
      const targetSidecar = `${resolvedTarget}${suffix}`;
      if (fs.existsSync(targetSidecar)) fs.unlinkSync(targetSidecar);
    } catch (err) {
      require('./swallowed_error.js').swallow(err, 'db_recovery#removeResidualSidecars');
    }
  }
}

function commitStagedDatabase(
  stagedFile: string,
  resolvedDb: string,
  resolvedTarget: string,
  options: { _simulateAtomicFailure?: boolean } = {}
): string | null {
  const archivePath = archiveDatabaseWithSidecars(resolvedDb);
  const targetArchive = resolvedTarget !== resolvedDb && fs.existsSync(resolvedTarget) ? archiveDatabaseWithSidecars(resolvedTarget) : null;
  removeResidualSidecars(resolvedTarget);

  try {
    if (options._simulateAtomicFailure === true) throw new Error('Simulated atomic replacement failure');
    fs.renameSync(stagedFile, resolvedTarget);
    try { fs.chmodSync(resolvedTarget, 0o600); } catch (err) { require('./swallowed_error.js').swallow(err, 'db_recovery#chmod'); }
    if (!checkIntegrity(resolvedTarget).ok) throw new Error('Post-replacement integrity check failed');
    return archivePath || targetArchive;
  } catch (err) {
    const baseMsg = err instanceof Error ? err.message : String(err);
    try {
      rollbackFromArchive(archivePath, resolvedDb);
      if (targetArchive) rollbackFromArchive(targetArchive, resolvedTarget);
    } catch (rollbackErr) {
      const rbMsg = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
      throw new Error(`Restore replacement failed (${baseMsg}) AND rollback failed (${rbMsg}); archive at ${archivePath || targetArchive || 'none'}`);
    }
    throw new Error(`Restore replacement failed; original database preserved (${baseMsg})`);
  }
}

function executeStagedRestore(
  stagingDir: string,
  resolvedDb: string,
  resolvedTarget: string,
  chosenBackup: string | null,
  options: RestoreDatabaseOptions
): RestoreDatabaseResult {
  const stagedFile = path.join(stagingDir, 'staged_recovery.db');
  if (chosenBackup) {
    vaultSidecarsMod.resolveBackupVaultSidecars(chosenBackup, resolvedTarget);
    const prevSidecarSnapshotDb = path.join(stagingDir, 'prev_vault_sidecars.db');
    const prevSidecarSnapshot = vaultSidecarsMod.backupVaultSidecars(resolvedTarget, prevSidecarSnapshotDb);

    fs.copyFileSync(chosenBackup, stagedFile);
    if (!checkIntegrity(stagedFile).ok) throw new Error(`Staged backup verification failed for: ${chosenBackup}`);
    const archivePath = commitStagedDatabase(stagedFile, resolvedDb, resolvedTarget, options);
    if (archivePath) {
      vaultSidecarsMod.backupVaultSidecars(resolvedTarget, archivePath);
    }

    let restoredSidecars: string[] = [];
    try {
      const sidecarRes = vaultSidecarsMod.restoreVaultSidecars(chosenBackup, resolvedTarget);
      restoredSidecars = [...sidecarRes.restored];
    } catch (sidecarErr) {
      try {
        rollbackFromArchive(archivePath, resolvedTarget);
        if (prevSidecarSnapshot.backedUp.length > 0) {
          vaultSidecarsMod.restoreVaultSidecars(prevSidecarSnapshotDb, resolvedTarget);
        }
      } catch {
        // Best-effort rollback before surfacing the sidecar restore failure.
      }
      throw sidecarErr;
    }

    const sidecarSummary = restoredSidecars.length > 0 ? ` (sidecars: ${restoredSidecars.join(', ')})` : '';
    return {
      restored: true, method: 'backup', source: chosenBackup, target: resolvedTarget,
      archived: archivePath, restoredSidecars,
      details: `Restored successfully from verified backup: ${chosenBackup}${sidecarSummary}`
    };
  }

  const salvageRes = salvageMod.salvageDatabase(resolvedDb, stagedFile, { stagingDir });
  if (salvageRes.ok && checkIntegrity(stagedFile).ok) {
    const archivePath = commitStagedDatabase(stagedFile, resolvedDb, resolvedTarget, options);
    return {
      restored: true, method: 'salvage', source: archivePath || resolvedDb, target: resolvedTarget, archived: archivePath,
      salvagedTables: salvageRes.tables, salvagedRows: salvageRes.rows, rejectedObjects: salvageRes.rejectedObjects || [],
      details: `Salvaged ${salvageRes.tables} table(s) and ${salvageRes.rows} row(s) via constrained SQLite recovery pipeline`
    };
  }

  const archiveCopy = `${resolvedDb}.pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  try {
    fs.copyFileSync(resolvedDb, archiveCopy);
  } catch (err) {
    (require('./swallowed_error.js') as SwallowedErrorMod).swallow(err, 'db_recovery#preRestoreArchive', { fatal: true });
  }
  return {
    restored: false, method: 'none', source: resolvedDb, target: resolvedTarget,
    archived: fs.existsSync(archiveCopy) ? archiveCopy : null,
    rejectedObjects: salvageRes.rejectedObjects || [],
    details: 'No valid backup found and salvage recovery could not extract records. Original preserved.'
  };
}

function restoreDatabase(options: RestoreDatabaseOptions): RestoreDatabaseResult {
  const rawDbPath = options && options.dbPath;
  if (!rawDbPath || typeof rawDbPath !== 'string') throw new Error('dbPath is required for restoreDatabase');

  const vDb = validateDatabasePath(rawDbPath, { mustExist: !options.backupPath, requireDbExtension: true });
  if (!vDb.ok) throw new Error(`Invalid dbPath (${vDb.code}): ${vDb.reason}`);

  const rawTarget = options.targetPath || rawDbPath;
  const vTarget = validateDatabasePath(rawTarget, { mustExist: false, requireDbExtension: true });
  if (!vTarget.ok) throw new Error(`Invalid targetPath (${vTarget.code}): ${vTarget.reason}`);

  const resolvedDb = vDb.resolved;
  const resolvedTarget = vTarget.resolved;
  if (fs.existsSync(resolvedTarget) && resolvedTarget !== resolvedDb && !options.force) {
    throw new Error(`Target path already exists: ${resolvedTarget}. Use force: true to overwrite.`);
  }

  verifySidecarsNotSymlinks(resolvedDb);
  verifySidecarsNotSymlinks(resolvedTarget);

  const chosenBackup = resolveAndValidateBackup(resolvedDb, options.backupPath);
  const releaseLock = acquireRecoveryLock(resolvedTarget);
  let stagingDir: string | null = null;

  try {
    stagingDir = fs.mkdtempSync(path.join(path.dirname(resolvedTarget), '.konoha-recovery-stage-'));
    return executeStagedRestore(stagingDir, resolvedDb, resolvedTarget, chosenBackup, options);
  } finally {
    try { if (stagingDir && fs.existsSync(stagingDir)) fs.rmSync(stagingDir, { recursive: true, force: true }); } catch (err) { swallow(err, 'db_recovery#stagingCleanup'); }
    releaseLock();
  }
}

function autoRecoverIfNeeded(dbPath: string, explicitBackup: string | null = null): boolean {
  if (!dbPath || dbPath === ':memory:') return false;
  const status = detectCorruption(dbPath);
  if (!status.corrupt) return false;

  console.error(`[Konoha DB Recovery] Corrupted database detected at ${dbPath}: ${status.reason}`);
  const backup = explicitBackup || findLatestVerifiedBackup(dbPath);
  if (backup) {
    try {
      const res = restoreDatabase({ dbPath, backupPath: backup, force: true });
      if (res.restored) {
        console.error(`[Konoha DB Recovery] Successfully restored from backup: ${backup} (broken file archived to ${res.archived})`);
        return true;
      }
    } catch (err) {
      console.error(`[Konoha DB Recovery] Automatic backup restore failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  console.error(`[Konoha DB Recovery] No verified backup available for ${dbPath}. Preserving file for explicit manual recovery (konoha db restore).`);
  return false;
}

function checkDatabase(dbPath: string): DatabaseHealthReport {
  const integrity = checkIntegrity(dbPath);
  const schemaVersion = Number((require('./db_schema.js') as typeof import('./db_schema.js')).CURRENT_SCHEMA_VERSION);
  const report: DatabaseHealthReport = {
    ok: integrity.ok, integrity: integrity.status, foreignKeyViolations: 0,
    userVersion: null, schemaVersion, ftsAvailable: false
  };
  if (!integrity.ok) return report;

  const vDb = validateDatabasePath(dbPath, { mustExist: true, requireDbExtension: true });
  if (!vDb.ok) {
    report.ok = false;
    report.integrity = vDb.code;
    return report;
  }

  let db: SqliteDatabaseSync | null = null;
  try {
    const DatabaseSync = loadDatabaseSync();
    db = new DatabaseSync(vDb.resolved, { readOnly: true, allowExtension: false });
    db.exec('PRAGMA trusted_schema = OFF;');
    report.foreignKeyViolations = db.prepare('PRAGMA foreign_key_check;').all().length;
    const uvRow = db.prepare('PRAGMA user_version;').get();
    report.userVersion = uvRow ? Number(Object.values(uvRow)[0]) : null;
    const fts = db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE sql LIKE '%VIRTUAL TABLE%USING fts5%';").get();
    report.ftsAvailable = fts ? Number(Object.values(fts)[0]) > 0 : false;
    report.ok = report.ok && report.foreignKeyViolations === 0;
  } catch (err) {
    report.ok = false;
    report.integrity = `${report.integrity}: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    if (db) { try { db.close(); } catch (err) { swallow(err, 'db_recovery#checkDatabaseClose'); } }
  }
  return report;
}

type DbCorruptionRecoveryResult =
  | { ok: true; recovered: boolean; recoveryNotice?: string }
  | { ok: false; code: 'SQLITE_NOTADB'; dbPath: string; reason: string; recoveryHint: string };

const SQLITE_NOTADB_RE =
  /file is not a database|not a database|SQLITE_NOTADB|SQLITE_CORRUPT|INVALID_HEADER_MAGIC|smaller than minimum SQLite/i;

function isSqliteNotADbError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'string') return SQLITE_NOTADB_RE.test(err);
  if (typeof err !== 'object') return false;
  const rec = err as { code?: unknown; message?: unknown };
  if (rec.code === 'SQLITE_NOTADB' || rec.code === 'SQLITE_CORRUPT') return true;
  return typeof rec.message === 'string' && SQLITE_NOTADB_RE.test(rec.message);
}

function buildSqliteNotADbRecoveryHint(dbPath: string): string {
  const dir = path.dirname(dbPath);
  const backupDir = path.join(dir, 'backups');
  return [
    `Database file is corrupted or unreadable and was preserved untouched at: ${dbPath}`,
    `1. Inspect integrity and available backups: konoha db check "${dbPath}" && ls -la "${backupDir}"`,
    `2. Restore from a verified backup if available: konoha db restore "${dbPath}" --from "<backup.db>" --force`,
    `3. If no verified backup exists, archive/quarantine the corrupt file (do NOT delete "${dir}" or any .vault_* / vault.key files!):`,
    `   mv "${dbPath}" "${dbPath}.corrupt.$(date +%s)" && konoha migrate`,
    `   WARNING: Preserve all .vault_* sidecar files in "${dir}" so encrypted vault credentials remain decryptable.`
  ].join('\n');
}

function _attemptDbAutoRecovery(resolvedPath: string, reason: string): DbCorruptionRecoveryResult {
  if (autoRecoverIfNeeded(resolvedPath)) {
    return {
      ok: true,
      recovered: true,
      recoveryNotice: `Recovered corrupted database from verified backup: ${resolvedPath}`
    };
  }
  return {
    ok: false,
    code: 'SQLITE_NOTADB',
    dbPath: resolvedPath,
    reason,
    recoveryHint: buildSqliteNotADbRecoveryHint(resolvedPath)
  };
}

function recoverOrDiagnoseCorruptDb(dbPath: string, reasonOverride?: string): DbCorruptionRecoveryResult {
  if (!dbPath || dbPath === ':memory:' || !fs.existsSync(dbPath)) {
    return { ok: true, recovered: false };
  }
  const resolvedPath = path.resolve(dbPath);
  const hdr = readHeaderStatus(resolvedPath);
  const pathValidation = validateDatabasePath(resolvedPath, { mustExist: true, requireDbExtension: true });
  if (pathValidation.ok) {
    const status = detectCorruption(resolvedPath);
    if (!status.corrupt) return { ok: true, recovered: false };
    return _attemptDbAutoRecovery(resolvedPath, reasonOverride || status.reason || 'file is not a database');
  }
  if (!hdr.ok || reasonOverride) {
    return _attemptDbAutoRecovery(resolvedPath, reasonOverride || (!hdr.ok ? hdr.reason : 'file is not a database'));
  }
  return { ok: true, recovered: false };
}

export = {
  validateDatabasePath,
  checkIntegrity,
  checkDatabase,
  detectCorruption,
  findLatestVerifiedBackup,
  restoreDatabase,
  autoRecoverIfNeeded,
  isSqliteNotADbError,
  buildSqliteNotADbRecoveryHint,
  recoverOrDiagnoseCorruptDb,
  salvageDatabase: salvageMod.salvageDatabase,
  buildSafeTableDdl: salvageMod.buildSafeTableDdl,
  createSchemaNeutralizedProbe: salvageMod.createSchemaNeutralizedProbe,
  salvageViaNeutralizedSchema: salvageMod.salvageViaNeutralizedSchema
};
