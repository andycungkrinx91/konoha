/**
 * Vault sidecar backup, resolution, and atomic POSIX-0600 restore helpers.
 *
 * Keeps `.vault_salt` and `.vault_key` paired with SQLite database backups so
 * restoring a backup on a clean install (or after salt loss) preserves the
 * exact KDF salt and master key material needed to decrypt `enc:v2:` secrets.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { swallow } from './swallowed_error.js';

export const VAULT_SIDECAR_FILES = ['.vault_salt', '.vault_key'] as const;
export type VaultSidecarName = (typeof VAULT_SIDECAR_FILES)[number];

const EXPECTED_SIDECAR_HEX_LENGTH = 64;

export interface VaultSidecarTransferResult {
  backedUp: VaultSidecarName[];
  restored: VaultSidecarName[];
  paths: string[];
}

export function isMemoryVaultDbPath(dbPath: string | null | undefined): boolean {
  if (!dbPath) return false;
  return dbPath === ':memory:' || dbPath.startsWith('file::memory:');
}

export function getBackupVaultSidecarPath(backupDbPath: string, sidecar: VaultSidecarName): string {
  return `${path.resolve(backupDbPath)}${sidecar}`;
}

function assertRegularNonSymlinkFile(filePath: string): fs.Stats | null {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch (err) {
    const coded = err as NodeJS.ErrnoException;
    if (coded && coded.code === 'ENOENT') {
      return null;
    }
    throw new Error(`Cannot inspect vault sidecar ${filePath}: ${coded.message || String(err)}`);
  }

  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing symbolic link vault sidecar: ${filePath}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Vault sidecar path is not a regular file: ${filePath}`);
  }
  return stat;
}

function readValidatedSidecarHex(filePath: string): string {
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (raw.length !== EXPECTED_SIDECAR_HEX_LENGTH || !/^[0-9a-fA-F]+$/.test(raw)) {
    throw new Error(`Vault sidecar is corrupted or invalid in ${filePath}`);
  }
  return `${raw}\n`;
}

function enforcePosixOwnerOnlyMode(filePath: string): void {
  if (process.platform !== 'win32') {
    fs.chmodSync(filePath, 0o600);
  }
}

function writeFileAtomically0600(destPath: string, content: string): void {
  const dir = path.dirname(destPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  assertRegularNonSymlinkFile(destPath);

  const tempPath = path.join(
    dir,
    `.${path.basename(destPath)}.tmp_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  );
  try {
    fs.writeFileSync(tempPath, content, { encoding: 'utf8', mode: 0o600 });
    enforcePosixOwnerOnlyMode(tempPath);
    fs.renameSync(tempPath, destPath);
    enforcePosixOwnerOnlyMode(destPath);
  } catch (err) {
    if (fs.existsSync(tempPath)) {
      try {
        fs.rmSync(tempPath, { force: true });
      } catch (cleanupErr) {
        swallow(cleanupErr, 'vault_sidecars#cleanupTemp');
      }
    }
    throw err;
  }
}

/**
 * Copy any existing `.vault_salt` / `.vault_key` from `sourceDbPath`'s directory
 * alongside `backupDbPath` as `<backupDbPath>.vault_salt` / `<backupDbPath>.vault_key`.
 */
export function backupVaultSidecars(
  sourceDbPath: string | null | undefined,
  backupDbPath: string
): VaultSidecarTransferResult {
  const result: VaultSidecarTransferResult = { backedUp: [], restored: [], paths: [] };
  if (!sourceDbPath || isMemoryVaultDbPath(sourceDbPath) || isMemoryVaultDbPath(backupDbPath)) {
    return result;
  }

  const sourceDir = path.dirname(path.resolve(sourceDbPath));
  const resolvedBackup = path.resolve(backupDbPath);

  for (const sidecar of VAULT_SIDECAR_FILES) {
    const srcPath = path.join(sourceDir, sidecar);
    const stat = assertRegularNonSymlinkFile(srcPath);
    if (!stat) continue;

    const payload = readValidatedSidecarHex(srcPath);
    const destPath = getBackupVaultSidecarPath(resolvedBackup, sidecar);
    writeFileAtomically0600(destPath, payload);
    result.backedUp.push(sidecar);
    result.paths.push(destPath);
  }

  return result;
}

/**
 * Resolve `.vault_salt` / `.vault_key` backup files associated with `backupDbPath`.
 * Prefers `<backupDbPath>.vault_*` and falls back to sibling files in `path.dirname(backupDbPath)`
 * when restoring from a separate backup directory.
 */
export function resolveBackupVaultSidecars(
  backupDbPath: string,
  targetDbPath: string
): Partial<Record<VaultSidecarName, string>> {
  const resolvedBackup = path.resolve(backupDbPath);
  const backupDir = path.dirname(resolvedBackup);
  const targetDir = path.dirname(path.resolve(targetDbPath));
  const resolvedSources: Partial<Record<VaultSidecarName, string>> = {};

  for (const sidecar of VAULT_SIDECAR_FILES) {
    const pairedPath = getBackupVaultSidecarPath(resolvedBackup, sidecar);
    if (assertRegularNonSymlinkFile(pairedPath)) {
      readValidatedSidecarHex(pairedPath);
      resolvedSources[sidecar] = pairedPath;
      continue;
    }
    if (backupDir !== targetDir) {
      const siblingPath = path.join(backupDir, sidecar);
      if (assertRegularNonSymlinkFile(siblingPath)) {
        readValidatedSidecarHex(siblingPath);
        resolvedSources[sidecar] = siblingPath;
      }
    }
  }

  return resolvedSources;
}

export interface RestoreVaultSidecarsOptions {
  /** If provided, archive existing live target sidecars next to this path first. */
  archiveTargetDbPath?: string | null;
}

/**
 * Atomically restore `.vault_salt` / `.vault_key` associated with `backupDbPath` into
 * `path.dirname(targetDbPath)` with POSIX mode 0600.
 */
export function restoreVaultSidecars(
  backupDbPath: string,
  targetDbPath: string,
  options: RestoreVaultSidecarsOptions = {}
): VaultSidecarTransferResult {
  const result: VaultSidecarTransferResult = { backedUp: [], restored: [], paths: [] };
  if (isMemoryVaultDbPath(backupDbPath) || isMemoryVaultDbPath(targetDbPath)) {
    return result;
  }

  const sources = resolveBackupVaultSidecars(backupDbPath, targetDbPath);
  const entries = VAULT_SIDECAR_FILES.filter((sidecar) => typeof sources[sidecar] === 'string');
  if (entries.length === 0) {
    return result;
  }

  if (options.archiveTargetDbPath) {
    const archived = backupVaultSidecars(targetDbPath, options.archiveTargetDbPath);
    result.backedUp.push(...archived.backedUp);
  }

  const targetDir = path.dirname(path.resolve(targetDbPath));
  for (const sidecar of entries) {
    const srcPath = sources[sidecar]!;
    const payload = readValidatedSidecarHex(srcPath);
    const destPath = path.join(targetDir, sidecar);
    writeFileAtomically0600(destPath, payload);
    result.restored.push(sidecar);
    result.paths.push(destPath);
  }

  if (result.restored.includes('.vault_salt') || result.restored.includes('.vault_key')) {
    try {
      const vault = require('./crypto_vault.js') as {
        markSaltRestored?: (saltPath?: string) => void;
        markKeyRestored?: (keyPath?: string) => void;
        resetVaultKeyCache?: () => void;
      };
      if (result.restored.includes('.vault_salt')) {
        vault.markSaltRestored?.(path.join(targetDir, '.vault_salt'));
      }
      if (result.restored.includes('.vault_key')) {
        vault.markKeyRestored?.(path.join(targetDir, '.vault_key'));
      }
      vault.resetVaultKeyCache?.();
    } catch (err) {
      swallow(err, 'vault_sidecars#resetVaultCache');
    }
  }

  return result;
}
