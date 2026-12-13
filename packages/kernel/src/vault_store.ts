/**
 * Konoha Encrypted Vault Store — SQLite CRUD for `vault_credentials`, `vault_policies`, and `vault_audit`.
 *
 * Security invariants:
 *   - List/get metadata queries NEVER select `payload_enc` or return secret fields.
 *   - Every credential payload is sealed with `enc:v3:` AAD binding `(name, kind, key_version)`.
 *   - Master key copies are explicitly zeroed via `zeroBuffer` / `zeroBuffers` in `finally` blocks.
 *   - `rekeyVaultCredentials` runs inside one atomic savepoint with full rollback on any error.
 *   - `recordVaultAudit` redacts `commandSummary` and `errorSummary` via `redactSecrets` before writing.
 */

'use strict';

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
  VaultAuditEntry,
  VaultCreateInput,
  VaultCredentialKind,
  VaultCredentialMeta,
  VaultKeyProviderMode,
  VaultPolicyRule,
  VaultSecretPayloadByKind,
  VaultUpdateInput
} from '@konoha/contracts';
import { redactSecrets, zeroBuffers } from '@konoha/primitives';
import { SECRET_KEYS } from './config_access.js';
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
  type PreparedPassphraseVerifier,
  type VaultKeychainAdapter
} from './vault_key_provider.js';
import {
  META_COLUMNS,
  VALID_AUDIT_DECISIONS,
  extractSafeMetadata,
  hostMatchesAllowedPattern,
  insertPolicyRows,
  mapAuditRow,
  mapMetaRow,
  mapPolicyRow,
  normalizeStringList,
  normalizeVaultCredentialName,
  resolveVaultConn,
  runInVaultSavepoint,
  validateApprovalMode,
  validateVaultExpiresAt,
  validateVaultPayload,
  withResolvedMasterKey
} from './vault_store_meta.js';
import type {
  RawAuditRow,
  RawCredentialRow,
  RawMetaRow,
  RawPolicyRow,
  VaultAuditInput,
  VaultStoreConnection,
  VaultStoreKeyOptions,
  VaultStoreStatement
} from './vault_store_meta.js';

export { normalizeVaultCredentialName };
export type { VaultAuditInput, VaultStoreConnection, VaultStoreKeyOptions, VaultStoreStatement };

export function createVaultCredential<K extends VaultCredentialKind>(
  conn: VaultStoreConnection | null | undefined,
  input: VaultCreateInput<K>,
  keyOpts?: VaultStoreKeyOptions
): VaultCredentialMeta {
  const db = resolveVaultConn(conn, keyOpts?.dbPath);
  const name = normalizeVaultCredentialName(input.name);
  validateVaultPayload(input.kind, input.payload);
  const approvalMode = validateApprovalMode(input.approvalMode);
  const allowedHosts = normalizeStringList(input.allowedHosts);
  const allowedTools = normalizeStringList(input.allowedTools);
  const metadata = extractSafeMetadata(input.kind, input.payload);
  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const description = (input.description || '').trim();
  const expiresAt = validateVaultExpiresAt(input.expiresAt);

  const aad = buildVaultCredentialAad(name, input.kind, 1);
  const payloadEnc = withResolvedMasterKey(db, keyOpts, (key) =>
    encryptSecretWithAad(JSON.stringify(input.payload), aad, { key })
  );

  runInVaultSavepoint(db, () => {
    db.prepare(`
      INSERT INTO vault_credentials (
        id, name, kind, description, metadata_json, payload_enc, key_version,
        approval_mode, allowed_hosts_json, allowed_tools_json, expires_at, last_used_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, NULL, ?, ?)
    `).run(
      id,
      name,
      input.kind,
      description,
      JSON.stringify(metadata),
      payloadEnc,
      approvalMode,
      JSON.stringify(allowedHosts),
      JSON.stringify(allowedTools),
      expiresAt,
      nowIso,
      nowIso
    );
    if (Array.isArray(input.policies) && input.policies.length > 0) {
      insertPolicyRows(db, name, input.policies, nowIso);
    }
  });

  return {
    id,
    name,
    kind: input.kind,
    description,
    metadata,
    keyVersion: 1,
    approvalMode,
    allowedHosts,
    allowedTools,
    expiresAt,
    lastUsedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso
  };
}

export function getVaultCredentialMeta(
  conn: VaultStoreConnection | null | undefined,
  name: string
): VaultCredentialMeta | null {
  const db = resolveVaultConn(conn);
  const normalized = normalizeVaultCredentialName(name);
  const row = db
    .prepare(`SELECT ${META_COLUMNS} FROM vault_credentials WHERE name = ?`)
    .get(normalized) as RawMetaRow | undefined;
  return row ? mapMetaRow(row) : null;
}

export function listVaultCredentialsMeta(
  conn: VaultStoreConnection | null | undefined,
  filter?: { kind?: VaultCredentialKind; host?: string }
): VaultCredentialMeta[] {
  const db = resolveVaultConn(conn);
  const rows = filter?.kind
    ? (db
        .prepare(`SELECT ${META_COLUMNS} FROM vault_credentials WHERE kind = ? ORDER BY name ASC`)
        .all(filter.kind) as RawMetaRow[])
    : (db
        .prepare(`SELECT ${META_COLUMNS} FROM vault_credentials ORDER BY name ASC`)
        .all() as RawMetaRow[]);
  const metas = rows.map(mapMetaRow);
  if (!filter?.host) {
    return metas;
  }
  const targetHost = filter.host;
  return metas.filter((meta) =>
    meta.allowedHosts.some((pattern) => hostMatchesAllowedPattern(targetHost, pattern))
  );
}

export function decryptVaultCredentialPayload<K extends VaultCredentialKind = VaultCredentialKind>(
  conn: VaultStoreConnection | null | undefined,
  name: string,
  keyOpts?: VaultStoreKeyOptions
): { meta: VaultCredentialMeta; payload: VaultSecretPayloadByKind[K] } {
  const db = resolveVaultConn(conn, keyOpts?.dbPath);
  const normalized = normalizeVaultCredentialName(name);
  const row = db
    .prepare(`SELECT ${META_COLUMNS}, payload_enc FROM vault_credentials WHERE name = ?`)
    .get(normalized) as RawCredentialRow | undefined;
  if (!row) {
    throw new Error(`VAULT_NOT_FOUND: credential "${normalized}" does not exist`);
  }

  const expectedAad = buildVaultCredentialAad(row.name, row.kind, Number(row.key_version));
  const decryptedJson = withResolvedMasterKey(db, keyOpts, (key) =>
    decryptSecretWithAad(row.payload_enc, expectedAad, { key })
  );
  const payload = JSON.parse(decryptedJson) as VaultSecretPayloadByKind[K];
  const meta = mapMetaRow(row);

  if (keyOpts?.touchLastUsed) {
    const usedAt = new Date().toISOString();
    db.prepare('UPDATE vault_credentials SET last_used_at = ? WHERE id = ?').run(usedAt, row.id);
    meta.lastUsedAt = usedAt;
  }
  return { meta, payload };
}

export function updateVaultCredentialMetaAndPolicy(
  conn: VaultStoreConnection | null | undefined,
  name: string,
  patch: VaultUpdateInput
): VaultCredentialMeta {
  const db = resolveVaultConn(conn);
  const normalized = normalizeVaultCredentialName(name);
  const existing = getVaultCredentialMeta(db, normalized);
  if (!existing) {
    throw new Error(`VAULT_NOT_FOUND: credential "${normalized}" does not exist`);
  }

  const description = patch.description !== undefined ? patch.description.trim() : existing.description;
  const approvalMode = patch.approvalMode !== undefined
    ? validateApprovalMode(patch.approvalMode)
    : existing.approvalMode;
  const allowedHosts = patch.allowedHosts !== undefined
    ? normalizeStringList(patch.allowedHosts)
    : existing.allowedHosts;
  const allowedTools = patch.allowedTools !== undefined
    ? normalizeStringList(patch.allowedTools)
    : existing.allowedTools;
  const expiresAt = patch.expiresAt !== undefined
    ? validateVaultExpiresAt(patch.expiresAt)
    : existing.expiresAt;
  const nowIso = new Date().toISOString();

  runInVaultSavepoint(db, () => {
    db.prepare(`
      UPDATE vault_credentials
      SET description = ?, approval_mode = ?, allowed_hosts_json = ?, allowed_tools_json = ?,
          expires_at = ?, updated_at = ?
      WHERE name = ?
    `).run(
      description,
      approvalMode,
      JSON.stringify(allowedHosts),
      JSON.stringify(allowedTools),
      expiresAt,
      nowIso,
      normalized
    );

    if (patch.policies !== undefined) {
      db.prepare('DELETE FROM vault_policies WHERE credential_name = ?').run(normalized);
      if (patch.policies.length > 0) {
        insertPolicyRows(db, normalized, patch.policies, nowIso);
      }
    }
  });

  return {
    ...existing,
    description,
    approvalMode,
    allowedHosts,
    allowedTools,
    expiresAt,
    updatedAt: nowIso
  };
}

export function rotateVaultCredentialSecret<K extends VaultCredentialKind>(
  conn: VaultStoreConnection | null | undefined,
  name: string,
  newPayload: VaultSecretPayloadByKind[K],
  keyOpts?: VaultStoreKeyOptions
): VaultCredentialMeta {
  const db = resolveVaultConn(conn, keyOpts?.dbPath);
  const normalized = normalizeVaultCredentialName(name);
  const existing = getVaultCredentialMeta(db, normalized);
  if (!existing) {
    throw new Error(`VAULT_NOT_FOUND: credential "${normalized}" does not exist`);
  }
  validateVaultPayload(existing.kind, newPayload);

  const nextVersion = existing.keyVersion + 1;
  const nextAad = buildVaultCredentialAad(existing.name, existing.kind, nextVersion);
  const nextMeta = extractSafeMetadata(existing.kind, newPayload);
  const nextPayloadEnc = withResolvedMasterKey(db, keyOpts, (key) =>
    encryptSecretWithAad(JSON.stringify(newPayload), nextAad, { key })
  );
  const nowIso = new Date().toISOString();

  runInVaultSavepoint(db, () => {
    db.prepare(`
      UPDATE vault_credentials
      SET metadata_json = ?, payload_enc = ?, key_version = ?, updated_at = ?
      WHERE name = ?
    `).run(JSON.stringify(nextMeta), nextPayloadEnc, nextVersion, nowIso, normalized);
  });

  return {
    ...existing,
    metadata: nextMeta,
    keyVersion: nextVersion,
    updatedAt: nowIso
  };
}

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

const CONFIG_SECRET_KEY_SET = new Set(SECRET_KEYS);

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
  if (!stat) {
    return { rekeyedCount: 0, backupPath: null };
  }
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
    if (typeof value === 'string' && isEncrypted(value) && (CONFIG_SECRET_KEY_SET.has(key) || isEncrypted(value))) {
      const plain = decryptSecretWithKey(value, oldKeyCopy);
      updated[key] = encryptSecretWithKey(plain, newKeyCopy);
      rekeyedCount += 1;
    }
  }
  if (rekeyedCount === 0) {
    return { rekeyedCount: 0, backupPath: null };
  }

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
    if (fs.existsSync(tmpPath)) {
      fs.rmSync(tmpPath, { force: true });
    }
    if (fs.existsSync(backupPath)) {
      try {
        fs.renameSync(backupPath, configPath);
        applyFile0600OrAcl(configPath);
      } catch {
        // Leave .bak for manual recovery if rollback rename fails.
      }
    }
    throw err;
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
    const db = resolveVaultConn(conn);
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
  }

  if (process.env.KONOHA_MASTER_KEY && process.env.KONOHA_MASTER_KEY.trim().length > 0) {
    throw new Error(
      'VAULT_REKEY_FORBIDDEN: Cannot rekey vault while KONOHA_MASTER_KEY is set; environment owns the master key.'
    );
  }

  const db = resolveVaultConn(conn, options?.dbPath);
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

  let preparedPassphrase: PreparedPassphraseVerifier | null = null;
  const oldKeyCopy = Buffer.from(oldKey);
  let newKeyCopy: Buffer | null = null;
  let configBackupPath: string | null = null;
  const configPath = options?.configPath || path.join(scopeDir, 'config.json');
  const verifierPath = getPassphraseVerifierPath(effectiveDbPath);

  try {
    if (mode === 'passphrase') {
      if (!options?.newPassphrase) {
        throw new Error('VAULT_REKEY_ERROR: passphrase mode rekey requires newPassphrase');
      }
      preparedPassphrase = preparePassphraseVerifier(options.newPassphrase, {
        dbPath: effectiveDbPath,
        ttlMs: options.ttlMs,
        nowMs: options.nowMs
      });
      newKeyCopy = Buffer.from(preparedPassphrase.kek);
      assertNotSymlinkFile(verifierPath, 'passphrase verifier');
    } else {
      assertValidVaultKeyBuffer(newKey as Buffer, 'newKey');
      newKeyCopy = Buffer.from(newKey as Buffer);
      if (mode === 'sidecar') {
        assertNotSymlinkFile(keyFilePath, 'vault key');
        assertNotSymlinkFile(configPath, 'config file');
      }
    }

    const activeNewKey = newKeyCopy;
    let dbResult: { rekeyedCount: number; sharedRekeyedCount: number; configKeysRekeyedCount: number };
    try {
      dbResult = runInVaultSavepoint(db, () => {
        const rekeyedCount = reencryptVaultCredentialsTable(db, oldKeyCopy, activeNewKey);
        let sharedRekeyedCount = 0;
        let configKeysRekeyedCount = 0;
        if (mode === 'sidecar') {
          sharedRekeyedCount = rekeySidecarSharedTables(db, oldKeyCopy, activeNewKey);
          const cfgStage = stageConfigJsonRekey(configPath, oldKeyCopy, activeNewKey);
          configKeysRekeyedCount = cfgStage.rekeyedCount;
          configBackupPath = cfgStage.backupPath;
        }
        options?.beforeCommit?.();
        return { rekeyedCount, sharedRekeyedCount, configKeysRekeyedCount };
      });
    } catch (err) {
      if (configBackupPath && fs.existsSync(configBackupPath)) {
        try {
          fs.renameSync(configBackupPath, configPath);
          applyFile0600OrAcl(configPath);
        } catch {
          // Leave .bak if rollback rename fails.
        }
      }
      throw err;
    }

    // Persist the new key/verifier ONLY after the DB savepoint has committed.
    if (mode === 'sidecar') {
      replaceSecretFileWithBackup(keyFilePath, `${activeNewKey.toString('hex')}\n`);
      if (configBackupPath && fs.existsSync(configBackupPath)) {
        fs.rmSync(configBackupPath, { force: true });
      }
      markKeyRestored(keyFilePath);
      resetVaultKeyCache();
    } else if (mode === 'os_keychain' && adapter) {
      adapter.writeMasterKey(Buffer.from(activeNewKey));
      persistVaultModeFile(scopeDir, 'os_keychain');
      resetVaultKeyCache();
    } else if (mode === 'passphrase' && preparedPassphrase) {
      replaceSecretFileWithBackup(verifierPath, preparedPassphrase.verifierJson);
      persistVaultModeFile(scopeDir, 'passphrase');
      commitPassphraseRamKek(scopeDir, preparedPassphrase.kek, preparedPassphrase.ttlMs, options?.nowMs);
      resetVaultKeyCache();
    }

    return dbResult;
  } finally {
    zeroBuffers(oldKeyCopy, newKeyCopy, preparedPassphrase?.kek);
  }
}

export function deleteVaultCredential(
  conn: VaultStoreConnection | null | undefined,
  name: string
): { deleted: boolean } {
  const db = resolveVaultConn(conn);
  const normalized = normalizeVaultCredentialName(name);
  return runInVaultSavepoint(db, () => {
    db.prepare('DELETE FROM vault_policies WHERE credential_name = ?').run(normalized);
    const res = db.prepare('DELETE FROM vault_credentials WHERE name = ?').run(normalized) as {
      changes?: number | bigint;
    };
    return { deleted: Number(res?.changes || 0) > 0 };
  });
}

export function recordVaultAudit(
  conn: VaultStoreConnection | null | undefined,
  entry: VaultAuditInput
): VaultAuditEntry {
  const db = resolveVaultConn(conn);
  if (!VALID_AUDIT_DECISIONS.has(entry.decision)) {
    throw new Error(`Invalid vault audit decision: ${String(entry.decision)}`);
  }
  const record: VaultAuditEntry = {
    id: entry.id && entry.id.trim() ? entry.id.trim() : crypto.randomUUID(),
    timestamp: entry.timestamp && entry.timestamp.trim() ? entry.timestamp.trim() : new Date().toISOString(),
    credentialName: entry.credentialName.trim().toLowerCase(),
    kind: (entry.kind || '') as VaultCredentialKind | '',
    toolName: entry.toolName.trim(),
    targetHost: (entry.targetHost || '').trim(),
    commandSummary: redactSecrets(entry.commandSummary || ''),
    actorClient: (entry.actorClient || '').trim(),
    actorAgent: (entry.actorAgent || '').trim(),
    sessionId: (entry.sessionId || '').trim(),
    decision: entry.decision,
    exitCode: entry.exitCode === undefined || entry.exitCode === null ? null : Number(entry.exitCode),
    redactionHits: Math.max(0, Math.floor(Number(entry.redactionHits || 0))),
    errorSummary: redactSecrets(entry.errorSummary || '')
  };

  db.prepare(`
    INSERT INTO vault_audit (
      id, timestamp, credential_name, kind, tool_name, target_host, command_summary,
      actor_client, actor_agent, session_id, decision, exit_code, redaction_hits, error_summary
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    record.id,
    record.timestamp,
    record.credentialName,
    record.kind,
    record.toolName,
    record.targetHost,
    record.commandSummary,
    record.actorClient,
    record.actorAgent,
    record.sessionId,
    record.decision,
    record.exitCode,
    record.redactionHits,
    record.errorSummary
  );
  return record;
}

export function listVaultAudit(
  conn: VaultStoreConnection | null | undefined,
  filter?: { credentialName?: string; limit?: number }
): VaultAuditEntry[] {
  const db = resolveVaultConn(conn);
  const rawLimit = typeof filter?.limit === 'number' && Number.isFinite(filter.limit)
    ? Math.floor(filter.limit)
    : 50;
  const limit = Math.max(1, Math.min(500, rawLimit));
  if (filter?.credentialName) {
    const normalized = normalizeVaultCredentialName(filter.credentialName);
    const rows = db
      .prepare('SELECT * FROM vault_audit WHERE credential_name = ? ORDER BY timestamp DESC, rowid DESC LIMIT ?')
      .all(normalized, limit) as RawAuditRow[];
    return rows.map(mapAuditRow);
  }
  const rows = db
    .prepare('SELECT * FROM vault_audit ORDER BY timestamp DESC, rowid DESC LIMIT ?')
    .all(limit) as RawAuditRow[];
  return rows.map(mapAuditRow);
}

export function listVaultPolicies(
  conn: VaultStoreConnection | null | undefined,
  credentialName: string
): VaultPolicyRule[] {
  const db = resolveVaultConn(conn);
  const normalized = normalizeVaultCredentialName(credentialName);
  const rows = db
    .prepare('SELECT * FROM vault_policies WHERE credential_name = ? ORDER BY tool_name ASC, id ASC')
    .all(normalized) as RawPolicyRow[];
  return rows.map(mapPolicyRow);
}

export function upsertVaultPolicy(
  conn: VaultStoreConnection | null | undefined,
  policy: {
    id?: string;
    credentialName: string;
    toolName: string;
    commandPattern?: string;
    requireHitl?: boolean;
    maxTtlSeconds?: number;
  }
): VaultPolicyRule {
  const db = resolveVaultConn(conn);
  const credentialName = normalizeVaultCredentialName(policy.credentialName);
  const toolName = policy.toolName.trim();
  if (!toolName) {
    throw new Error('Vault policy requires non-empty toolName');
  }
  const commandPattern = (policy.commandPattern || '*').trim() || '*';
  const requireHitl = policy.requireHitl ? 1 : 0;
  const maxTtlSeconds = typeof policy.maxTtlSeconds === 'number' && policy.maxTtlSeconds > 0
    ? Math.floor(policy.maxTtlSeconds)
    : 300;
  const id = policy.id && policy.id.trim() ? policy.id.trim() : crypto.randomUUID();
  const nowIso = new Date().toISOString();

  const existing = db
    .prepare('SELECT credential_name, created_at FROM vault_policies WHERE id = ?')
    .get(id) as { credential_name?: string; created_at?: string } | undefined;
  if (existing && existing.credential_name !== credentialName) {
    throw new Error(
      `VAULT_POLICY_CONFLICT: policy id "${id}" belongs to credential "${existing.credential_name}", not "${credentialName}"`
    );
  }
  const createdAt = existing?.created_at || nowIso;

  db.prepare(`
    INSERT INTO vault_policies (
      id, credential_name, tool_name, command_pattern, require_hitl, max_ttl_seconds, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      tool_name = excluded.tool_name,
      command_pattern = excluded.command_pattern,
      require_hitl = excluded.require_hitl,
      max_ttl_seconds = excluded.max_ttl_seconds,
      updated_at = excluded.updated_at
  `).run(id, credentialName, toolName, commandPattern, requireHitl, maxTtlSeconds, createdAt, nowIso);

  return {
    id,
    credentialName,
    toolName,
    commandPattern,
    requireHitl: Boolean(requireHitl),
    maxTtlSeconds,
    createdAt,
    updatedAt: nowIso
  };
}

export function deleteVaultPolicy(
  conn: VaultStoreConnection | null | undefined,
  id: string
): { deleted: boolean } {
  const db = resolveVaultConn(conn);
  const res = db.prepare('DELETE FROM vault_policies WHERE id = ?').run(id.trim()) as {
    changes?: number | bigint;
  };
  return { deleted: Number(res?.changes || 0) > 0 };
}

export function getVaultStoreCounts(
  conn: VaultStoreConnection | null | undefined
): { credentialCount: number; policyCount: number; auditCount: number } {
  const db = resolveVaultConn(conn);
  const cred = db.prepare('SELECT COUNT(*) AS c FROM vault_credentials').get() as { c?: number } | undefined;
  const pol = db.prepare('SELECT COUNT(*) AS c FROM vault_policies').get() as { c?: number } | undefined;
  const aud = db.prepare('SELECT COUNT(*) AS c FROM vault_audit').get() as { c?: number } | undefined;
  return {
    credentialCount: Number(cred?.c || 0),
    policyCount: Number(pol?.c || 0),
    auditCount: Number(aud?.c || 0)
  };
}
