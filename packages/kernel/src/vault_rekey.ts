/**
 * Atomic Vault Rekey Engine — extracted from `packages/kernel/src/vault_store.ts`
 * so both modules remain cleanly below 700 lines and zero nesting/lint warnings.
 */

'use strict';

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { VaultCredentialKind, VaultKeyProviderMode } from '@konoha/contracts';
import { zeroBuffers } from '@konoha/primitives';
import {
  buildVaultCredentialAad,
  decryptSecretWithAad,
  decryptSecretWithKey,
  encryptSecretWithAad,
  encryptSecretWithKey,
  getKeyFilePath,
  isEncrypted,
  markKeyRestored,
  resetVaultKeyCache,
  restrictWindowsFileAcl
} from './crypto_vault.js';
import { assertValidVaultKeyBuffer } from './crypto_vault_v3.js';
import {
  commitPassphraseRamKek,
  createDefaultOsKeychainAdapter,
  getPassphraseVerifierPath,
  getVaultKeyStatus,
  persistVaultModeFile,
  preparePassphraseVerifier,
  replaceSecretFileWithBackup,
  writeSecretFileAtomic0600,
  type PreparedPassphraseVerifier,
  type VaultKeychainAdapter
} from './vault_key_provider.js';
import { swallow } from './swallowed_error.js';
import { runInVaultSavepoint, withVaultConn } from './vault_store_meta.js';
import type { VaultStoreConnection } from './vault_store_meta.js';

export interface VaultRekeyOptions {
  mode?: VaultKeyProviderMode;
  dbPath?: string;
  configPath?: string;
  newPassphrase?: string;
  ttlMs?: number;
  keychainAdapter?: VaultKeychainAdapter;
  nowMs?: () => number;
  beforeCommit?: () => void;
}

export interface VaultRekeyResult {
  rekeyedCount: number;
  sharedRekeyedCount?: number;
  configKeysRekeyedCount?: number;
}

interface RekeyRollbackState {
  mode: VaultKeyProviderMode;
  keyFilePath: string;
  verifierPath: string;
  modeFilePath: string;
  configPath: string;
  scopeDir: string;
  adapter: VaultKeychainAdapter | null;
  preparedPassphrase: PreparedPassphraseVerifier | null;
  configBackupPath: string | null;
  priorKeyFileBuf: Buffer | null;
  priorVerifierBuf: Buffer | null;
  priorModeBuf: Buffer | null;
  priorKeychainKey: Buffer | null;
  existingKcKey: Buffer | null;
  kcWriteCopy: Buffer | null;
  kcRestoreCopy: Buffer | null;
  wroteKeyFile: boolean;
  wroteVerifier: boolean;
  wroteModeFile: boolean;
  wroteKeychain: boolean;
}

function applyFile0600OrAcl(filePath: string): void {
  if (process.platform === 'win32') {
    restrictWindowsFileAcl(filePath);
  } else {
    fs.chmodSync(filePath, 0o600);
  }
}

function assertNotSymlinkFile(filePath: string, label: string): void {
  const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (stat && (stat.isSymbolicLink() || !stat.isFile())) {
    throw new Error(`VAULT_INVALID_STATE: refusing symbolic link or non-regular ${label} at ${filePath}`);
  }
}

function reencryptVaultCredentialsTable(
  db: VaultStoreConnection,
  oldKeyCopy: Buffer,
  newKeyCopy: Buffer
): number {
  const rows = db
    .prepare('SELECT id, name, kind, payload_enc, key_version FROM vault_credentials ORDER BY name ASC')
    .all() as Array<{
      id: string;
      name: string;
      kind: VaultCredentialKind;
      payload_enc: string;
      key_version: number;
    }>;
  const updateStmt = db.prepare(
    'UPDATE vault_credentials SET payload_enc = ?, key_version = ?, updated_at = ? WHERE id = ?'
  );
  const nowIso = new Date().toISOString();
  for (const row of rows) {
    const curVersion = Number(row.key_version);
    const curAad = buildVaultCredentialAad(row.name, row.kind, curVersion);
    const plaintext = decryptSecretWithAad(row.payload_enc, curAad, { key: oldKeyCopy });
    const nextVersion = curVersion + 1;
    const nextAad = buildVaultCredentialAad(row.name, row.kind, nextVersion);
    const reencrypted = encryptSecretWithAad(plaintext, nextAad, { key: newKeyCopy });
    updateStmt.run(reencrypted, nextVersion, nowIso, row.id);
  }
  return rows.length;
}

function rekeySidecarSharedTables(
  db: VaultStoreConnection,
  oldKeyCopy: Buffer,
  newKeyCopy: Buffer
): number {
  const tableRows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('bridges', 'webhooks', 'telegram_config')")
    .all() as Array<{ name: string }>;
  const existingTables = new Set(tableRows.map((r) => r.name));
  let updatedCount = 0;

  if (existingTables.has('bridges')) {
    const bridges = db
      .prepare("SELECT name, api_key FROM bridges WHERE api_key IS NOT NULL AND api_key != ''")
      .all() as Array<{ name: string; api_key: string }>;
    const upd = db.prepare('UPDATE bridges SET api_key = ? WHERE name = ?');
    for (const row of bridges) {
      if (!isEncrypted(row.api_key)) continue;
      const plain = decryptSecretWithKey(row.api_key, oldKeyCopy);
      upd.run(encryptSecretWithKey(plain, newKeyCopy), row.name);
      updatedCount += 1;
    }
  }

  if (existingTables.has('webhooks')) {
    const webhooks = db
      .prepare("SELECT id, auth_token FROM webhooks WHERE auth_token IS NOT NULL AND auth_token != ''")
      .all() as Array<{ id: string; auth_token: string }>;
    const upd = db.prepare('UPDATE webhooks SET auth_token = ? WHERE id = ?');
    for (const row of webhooks) {
      if (!isEncrypted(row.auth_token)) continue;
      const plain = decryptSecretWithKey(row.auth_token, oldKeyCopy);
      upd.run(encryptSecretWithKey(plain, newKeyCopy), row.id);
      updatedCount += 1;
    }
  }

  if (existingTables.has('telegram_config')) {
    const tgRows = db
      .prepare('SELECT id, bot_token, webhook_secret FROM telegram_config')
      .all() as Array<{ id: number; bot_token: string | null; webhook_secret: string | null }>;
    const upd = db.prepare('UPDATE telegram_config SET bot_token = ?, webhook_secret = ? WHERE id = ?');
    for (const row of tgRows) {
      const nextToken = row.bot_token && isEncrypted(row.bot_token)
        ? encryptSecretWithKey(decryptSecretWithKey(row.bot_token, oldKeyCopy), newKeyCopy)
        : row.bot_token;
      const nextSecret = row.webhook_secret && isEncrypted(row.webhook_secret)
        ? encryptSecretWithKey(decryptSecretWithKey(row.webhook_secret, oldKeyCopy), newKeyCopy)
        : row.webhook_secret;
      if (nextToken !== row.bot_token || nextSecret !== row.webhook_secret) {
        upd.run(nextToken, nextSecret, row.id);
        updatedCount += 1;
      }
    }
  }

  return updatedCount;
}

function stageConfigJsonRekey(
  configPath: string,
  oldKeyCopy: Buffer,
  newKeyCopy: Buffer
): { rekeyedCount: number; backupPath: string | null } {
  const stat = fs.lstatSync(configPath, { throwIfNoEntry: false });
  if (!stat) return { rekeyedCount: 0, backupPath: null };
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`VAULT_INVALID_STATE: refusing symbolic link or non-regular config file at ${configPath}`);
  }
  const raw = fs.readFileSync(configPath, 'utf8');
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`VAULT_INVALID_STATE: config file at ${configPath} is not a JSON object`);
  }
  const updated: Record<string, unknown> = { ...(parsed as Record<string, unknown>) };
  let rekeyedCount = 0;
  for (const [key, value] of Object.entries(updated)) {
    if (typeof value === 'string' && isEncrypted(value)) {
      const plain = decryptSecretWithKey(value, oldKeyCopy);
      updated[key] = encryptSecretWithKey(plain, newKeyCopy);
      rekeyedCount += 1;
    }
  }
  if (rekeyedCount === 0) return { rekeyedCount: 0, backupPath: null };

  const backupPath = `${configPath}.bak`;
  assertNotSymlinkFile(backupPath, 'config backup');
  const tmpPath = path.join(
    path.dirname(configPath),
    `.${path.basename(configPath)}.tmp_${process.pid}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`
  );
  try {
    fs.writeFileSync(tmpPath, `${JSON.stringify(updated, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    applyFile0600OrAcl(tmpPath);
    fs.writeFileSync(backupPath, raw, { encoding: 'utf8', mode: 0o600 });
    applyFile0600OrAcl(backupPath);
    fs.renameSync(tmpPath, configPath);
    applyFile0600OrAcl(configPath);
    return { rekeyedCount, backupPath };
  } catch (err) {
    if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true });
    if (fs.existsSync(backupPath)) {
      try {
        fs.renameSync(backupPath, configPath);
        applyFile0600OrAcl(configPath);
      } catch (rbErr) {
        swallow(rbErr, 'vault_rekey#stageConfigJsonRollback', { fatal: true });
        throw new Error(
          `VAULT_REKEY_ROLLBACK_FAILED: stageConfigJsonRekey failed and config backup restore failed (${rbErr instanceof Error ? rbErr.message : String(rbErr)})`,
          { cause: err }
        );
      }
    }
    throw err;
  }
}

function captureFileSnapshot(filePath: string, label: string): Buffer | null {
  assertNotSymlinkFile(filePath, label);
  return fs.existsSync(filePath) ? fs.readFileSync(filePath) : null;
}

function recordRollbackFailure(rbErr: unknown, site: string, rollbackErrors: string[]): void {
  swallow(rbErr, site, { fatal: true });
  rollbackErrors.push(`${site}: ${rbErr instanceof Error ? rbErr.message : String(rbErr)}`);
}

function restoreFileSnapshot(filePath: string, prior: Buffer | null, site: string, rollbackErrors: string[]): void {
  try {
    if (prior === null) {
      if (fs.lstatSync(filePath, { throwIfNoEntry: false })) fs.rmSync(filePath, { force: true });
    } else {
      writeSecretFileAtomic0600(filePath, prior.toString('utf8'));
    }
  } catch (rbErr) {
    recordRollbackFailure(rbErr, site, rollbackErrors);
  }
}

function persistProviderStateInSavepoint(state: RekeyRollbackState, activeNewKey: Buffer): void {
  if (state.mode === 'sidecar') {
    state.priorKeyFileBuf = captureFileSnapshot(state.keyFilePath, 'vault key');
    state.wroteKeyFile = true;
    replaceSecretFileWithBackup(state.keyFilePath, `${activeNewKey.toString('hex')}\n`);
    return;
  }
  if (state.mode === 'os_keychain' && state.adapter) {
    state.existingKcKey = state.adapter.readMasterKey();
    state.priorKeychainKey = state.existingKcKey ? Buffer.from(state.existingKcKey) : null;
    state.priorModeBuf = captureFileSnapshot(state.modeFilePath, 'vault mode file');
    state.kcWriteCopy = Buffer.from(activeNewKey);
    state.adapter.writeMasterKey(state.kcWriteCopy);
    state.wroteKeychain = true;
    state.wroteModeFile = true;
    persistVaultModeFile(state.scopeDir, 'os_keychain');
    return;
  }
  if (state.mode === 'passphrase' && state.preparedPassphrase) {
    state.priorVerifierBuf = captureFileSnapshot(state.verifierPath, 'passphrase verifier');
    state.priorModeBuf = captureFileSnapshot(state.modeFilePath, 'vault mode file');
    state.wroteVerifier = true;
    replaceSecretFileWithBackup(state.verifierPath, state.preparedPassphrase.verifierJson);
    state.wroteModeFile = true;
    persistVaultModeFile(state.scopeDir, 'passphrase');
  }
}

function restoreKeychainOnRollback(state: RekeyRollbackState, rollbackErrors: string[]): void {
  if (!state.wroteKeychain || !state.adapter) return;
  try {
    if (state.priorKeychainKey) {
      state.kcRestoreCopy = Buffer.from(state.priorKeychainKey);
      state.adapter.writeMasterKey(state.kcRestoreCopy);
    } else if (state.adapter.deleteMasterKey) {
      state.adapter.deleteMasterKey();
    } else {
      recordRollbackFailure(
        new Error('Keychain adapter lacks deleteMasterKey to remove newly written master key'),
        'vault_store#rekey_restore_keychain',
        rollbackErrors
      );
    }
  } catch (rbErr) {
    recordRollbackFailure(rbErr, 'vault_store#rekey_restore_keychain', rollbackErrors);
  }
}

function rollbackProviderStateOrThrow(state: RekeyRollbackState, causeErr: unknown): never {
  const rollbackErrors: string[] = [];
  if (state.wroteKeyFile) {
    restoreFileSnapshot(state.keyFilePath, state.priorKeyFileBuf, 'vault_store#rekey_restore_key', rollbackErrors);
  }
  if (state.wroteVerifier) {
    restoreFileSnapshot(state.verifierPath, state.priorVerifierBuf, 'vault_store#rekey_restore_verifier', rollbackErrors);
  }
  if (state.wroteModeFile) {
    restoreFileSnapshot(state.modeFilePath, state.priorModeBuf, 'vault_store#rekey_restore_mode', rollbackErrors);
  }
  restoreKeychainOnRollback(state, rollbackErrors);
  if (state.configBackupPath && fs.existsSync(state.configBackupPath)) {
    try {
      fs.renameSync(state.configBackupPath, state.configPath);
      applyFile0600OrAcl(state.configPath);
    } catch (rbErr) {
      recordRollbackFailure(rbErr, 'vault_store#rekey_restore_config', rollbackErrors);
    }
  }
  if (rollbackErrors.length > 0) {
    throw new Error(
      `VAULT_REKEY_ROLLBACK_FAILED: SQLite rollback succeeded or aborted after persistence error, and provider restore failed — manual recovery required (${rollbackErrors.join('; ')})`,
      { cause: causeErr }
    );
  }
  throw causeErr;
}

function finalizeCommittedRekeyState(state: RekeyRollbackState, options?: VaultRekeyOptions): void {
  if (state.mode === 'sidecar') {
    if (state.configBackupPath && fs.existsSync(state.configBackupPath)) {
      fs.rmSync(state.configBackupPath, { force: true });
    }
    markKeyRestored(state.keyFilePath);
    resetVaultKeyCache();
    return;
  }
  if (state.mode === 'os_keychain' && state.adapter) {
    resetVaultKeyCache();
    return;
  }
  if (state.mode === 'passphrase' && state.preparedPassphrase) {
    commitPassphraseRamKek(state.scopeDir, state.preparedPassphrase.kek, state.preparedPassphrase.ttlMs, options?.nowMs);
    resetVaultKeyCache();
  }
}

export function rekeyVaultCredentials(
  conn: VaultStoreConnection | null | undefined,
  oldKey: Buffer,
  newKey: Buffer | null,
  options?: VaultRekeyOptions
): VaultRekeyResult {
  assertValidVaultKeyBuffer(oldKey, 'oldKey');
  const modeAware = Boolean(options?.mode || options?.newPassphrase);

  if (!modeAware) {
    assertValidVaultKeyBuffer(newKey as Buffer, 'newKey');
    return withVaultConn(conn, options?.dbPath, (db) => {
      const oldKeyCopy = Buffer.from(oldKey);
      const newKeyCopy = Buffer.from(newKey as Buffer);
      try {
        const rekeyedCount = runInVaultSavepoint(db, () => {
          const count = reencryptVaultCredentialsTable(db, oldKeyCopy, newKeyCopy);
          options?.beforeCommit?.();
          return count;
        });
        return { rekeyedCount };
      } finally {
        zeroBuffers(oldKeyCopy, newKeyCopy);
      }
    });
  }

  if (process.env.KONOHA_MASTER_KEY && process.env.KONOHA_MASTER_KEY.trim().length > 0) {
    throw new Error(
      'VAULT_REKEY_FORBIDDEN: Cannot rekey vault while KONOHA_MASTER_KEY is set; environment owns the master key.'
    );
  }

  return withVaultConn(conn, options?.dbPath, (db) => {
    const dbTx = db as { isTransaction?: boolean; inTransaction?: boolean };
    if (dbTx.isTransaction || dbTx.inTransaction) {
      throw new Error(
        'VAULT_REKEY_FORBIDDEN: Cannot perform mode-aware rekey inside an open SQLite transaction; outer transaction cannot durably commit savepoint before provider persistence.'
      );
    }
    const effectiveDbPath = options?.dbPath || (typeof db.name === 'string' && db.name ? db.name : undefined);
    const keyFilePath = getKeyFilePath(effectiveDbPath);
    const scopeDir = path.dirname(keyFilePath);
    const mode: VaultKeyProviderMode = options?.mode
      || (options?.newPassphrase
        ? 'passphrase'
        : getVaultKeyStatus({ dbPath: effectiveDbPath, keychainAdapter: options?.keychainAdapter }).mode);

    const adapter = mode === 'os_keychain'
      ? (options?.keychainAdapter || createDefaultOsKeychainAdapter(scopeDir))
      : null;
    if (mode === 'os_keychain' && (!adapter || !adapter.isAvailable())) {
      throw new Error('VAULT_KEYCHAIN_UNAVAILABLE: OS keychain is unavailable on this host');
    }

    const oldKeyCopy = Buffer.from(oldKey);
    let newKeyCopy: Buffer | null = null;
    const state: RekeyRollbackState = {
      mode,
      keyFilePath,
      verifierPath: getPassphraseVerifierPath(effectiveDbPath),
      modeFilePath: path.join(scopeDir, '.vault_key_mode.json'),
      configPath: options?.configPath || path.join(scopeDir, 'config.json'),
      scopeDir,
      adapter,
      preparedPassphrase: null,
      configBackupPath: null,
      priorKeyFileBuf: null,
      priorVerifierBuf: null,
      priorModeBuf: null,
      priorKeychainKey: null,
      existingKcKey: null,
      kcWriteCopy: null,
      kcRestoreCopy: null,
      wroteKeyFile: false,
      wroteVerifier: false,
      wroteModeFile: false,
      wroteKeychain: false
    };

    try {
      if (mode === 'passphrase') {
        if (!options?.newPassphrase) {
          throw new Error('VAULT_REKEY_ERROR: passphrase mode rekey requires newPassphrase');
        }
        state.preparedPassphrase = preparePassphraseVerifier(options.newPassphrase, {
          dbPath: effectiveDbPath,
          ttlMs: options.ttlMs,
          nowMs: options.nowMs
        });
        newKeyCopy = Buffer.from(state.preparedPassphrase.kek);
        assertNotSymlinkFile(state.verifierPath, 'passphrase verifier');
        assertNotSymlinkFile(state.modeFilePath, 'vault mode file');
      } else {
        assertValidVaultKeyBuffer(newKey as Buffer, 'newKey');
        newKeyCopy = Buffer.from(newKey as Buffer);
        if (mode === 'sidecar') {
          assertNotSymlinkFile(state.keyFilePath, 'vault key');
          assertNotSymlinkFile(state.configPath, 'config file');
        } else if (mode === 'os_keychain') {
          assertNotSymlinkFile(state.modeFilePath, 'vault mode file');
        }
      }

      const activeNewKey = newKeyCopy;
      let dbResult: VaultRekeyResult;
      try {
        dbResult = runInVaultSavepoint(db, () => {
          const rekeyedCount = reencryptVaultCredentialsTable(db, oldKeyCopy, activeNewKey);
          let sharedRekeyedCount = 0;
          let configKeysRekeyedCount = 0;
          if (mode === 'sidecar') {
            sharedRekeyedCount = rekeySidecarSharedTables(db, oldKeyCopy, activeNewKey);
            const cfgStage = stageConfigJsonRekey(state.configPath, oldKeyCopy, activeNewKey);
            configKeysRekeyedCount = cfgStage.rekeyedCount;
            state.configBackupPath = cfgStage.backupPath;
          }
          options?.beforeCommit?.();
          persistProviderStateInSavepoint(state, activeNewKey);
          return { rekeyedCount, sharedRekeyedCount, configKeysRekeyedCount };
        });
      } catch (err) {
        rollbackProviderStateOrThrow(state, err);
      }

      finalizeCommittedRekeyState(state, options);
      return dbResult;
    } finally {
      zeroBuffers(
        oldKeyCopy,
        newKeyCopy,
        state.preparedPassphrase?.kek,
        state.priorKeyFileBuf,
        state.priorVerifierBuf,
        state.priorModeBuf,
        state.priorKeychainKey,
        state.existingKcKey,
        state.kcWriteCopy,
        state.kcRestoreCopy
      );
    }
  });
}
