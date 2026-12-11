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
import type {
  VaultAuditEntry,
  VaultCreateInput,
  VaultCredentialKind,
  VaultCredentialMeta,
  VaultPolicyRule,
  VaultSecretPayloadByKind,
  VaultUpdateInput
} from '@konoha/contracts';
import { redactSecrets, zeroBuffers } from '@konoha/primitives';
import { buildVaultCredentialAad, decryptSecretWithAad, encryptSecretWithAad } from './crypto_vault.js';
import { assertValidVaultKeyBuffer } from './crypto_vault_v3.js';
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
  const expiresAt = input.expiresAt ? input.expiresAt : null;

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
  const expiresAt = patch.expiresAt !== undefined ? (patch.expiresAt || null) : existing.expiresAt;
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

export function rekeyVaultCredentials(
  conn: VaultStoreConnection | null | undefined,
  oldKey: Buffer,
  newKey: Buffer
): { rekeyedCount: number } {
  assertValidVaultKeyBuffer(oldKey, 'oldKey');
  assertValidVaultKeyBuffer(newKey, 'newKey');
  const db = resolveVaultConn(conn);
  const oldKeyCopy = Buffer.from(oldKey);
  const newKeyCopy = Buffer.from(newKey);
  try {
    return runInVaultSavepoint(db, () => {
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
      return { rekeyedCount: rows.length };
    });
  } finally {
    zeroBuffers(oldKeyCopy, newKeyCopy);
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
    .prepare('SELECT created_at FROM vault_policies WHERE id = ?')
    .get(id) as { created_at?: string } | undefined;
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
