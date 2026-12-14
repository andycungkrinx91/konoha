/**
 * Internal validation, metadata extraction, row mapping, and key-hygiene helpers
 * for `packages/kernel/src/vault_store.ts`.
 */

'use strict';

import * as crypto from 'node:crypto';
import type {
  VaultAkSkPayload,
  VaultApiKeyPayload,
  VaultApprovalMode,
  VaultAuditDecision,
  VaultAuditEntry,
  VaultCredentialKind,
  VaultCredentialMeta,
  VaultCredentialMetadata,
  VaultGenericSecretPayload,
  VaultKubeconfigPayload,
  VaultPolicyRule,
  VaultPolicyRuleInput,
  VaultSecretPayload,
  VaultSshKeyPayload,
  VaultTokenPayload,
  VaultUsernamePasswordPayload
} from '@konoha/contracts';
import {
  MIN_VAULT_SECRET_LENGTH,
  hostMatchesPattern,
  inspectKubeconfigSecretFields,
  parseStrictIso8601Ms,
  zeroBuffer
} from '@konoha/primitives';
import { assertValidVaultKeyBuffer } from './crypto_vault_v3.js';
import { resolveVaultMasterKey } from './vault_key_provider.js';
import type { VaultKeyProviderOptions } from './vault_key_provider.js';

const CREDENTIAL_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const VALID_KINDS = new Set<VaultCredentialKind>([
  'ak_sk',
  'ssh_key',
  'token',
  'api_key',
  'username_password',
  'kubeconfig',
  'secret'
]);
const VALID_APPROVAL_MODES = new Set<VaultApprovalMode>(['always_allow', 'policy', 'always_ask']);
export const VALID_AUDIT_DECISIONS = new Set<VaultAuditDecision>(['allowed', 'denied', 'hitl_rejected', 'error']);
export const META_COLUMNS = [
  'id',
  'name',
  'kind',
  'description',
  'metadata_json',
  'key_version',
  'approval_mode',
  'allowed_hosts_json',
  'allowed_tools_json',
  'expires_at',
  'last_used_at',
  'created_at',
  'updated_at'
].join(', ');

export interface VaultStoreStatement {
  run(...params: unknown[]): { changes?: number | bigint } | unknown;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

export interface VaultStoreConnection {
  prepare(sql: string): VaultStoreStatement;
  exec(sql: string): unknown;
  name?: string;
}

export interface VaultStoreKeyOptions extends VaultKeyProviderOptions {
  key?: Buffer;
  touchLastUsed?: boolean;
}

export interface VaultAuditInput {
  id?: string;
  timestamp?: string;
  credentialName: string;
  kind?: VaultCredentialKind | '';
  toolName: string;
  targetHost?: string;
  commandSummary?: string;
  actorClient?: string;
  actorAgent?: string;
  sessionId?: string;
  decision: VaultAuditDecision;
  exitCode?: number | null;
  redactionHits?: number;
  errorSummary?: string;
}

export interface RawMetaRow {
  id: string;
  name: string;
  kind: VaultCredentialKind;
  description: string;
  metadata_json: string;
  key_version: number;
  approval_mode: VaultApprovalMode;
  allowed_hosts_json: string;
  allowed_tools_json: string;
  expires_at: string | null;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface RawCredentialRow extends RawMetaRow {
  payload_enc: string;
}

export interface RawPolicyRow {
  id: string;
  credential_name: string;
  tool_name: string;
  command_pattern: string;
  require_hitl: number;
  max_ttl_seconds: number;
  created_at: string;
  updated_at: string;
}

export interface RawAuditRow {
  id: string;
  timestamp: string;
  credential_name: string;
  kind: string;
  tool_name: string;
  target_host: string;
  command_summary: string;
  actor_client: string;
  actor_agent: string;
  session_id: string;
  decision: VaultAuditDecision;
  exit_code: number | null;
  redaction_hits: number;
  error_summary: string;
}

export function withVaultConn<T>(
  conn: VaultStoreConnection | null | undefined,
  dbPath: string | undefined,
  fn: (db: VaultStoreConnection) => T
): T {
  if (conn) return fn(conn);
  const dbMod = require('./db.js') as {
    getConnection(p?: string | null, loadVector?: boolean): VaultStoreConnection & { close(): void };
  };
  const owned = dbMod.getConnection(dbPath || null, false);
  try {
    return fn(owned);
  } finally {
    owned.close();
  }
}

export function runInVaultSavepoint<T>(conn: VaultStoreConnection, fn: () => T): T {
  conn.exec('SAVEPOINT konoha_vault_tx');
  try {
    const result = fn();
    conn.exec('RELEASE konoha_vault_tx');
    return result;
  } catch (err) {
    conn.exec('ROLLBACK TO konoha_vault_tx; RELEASE konoha_vault_tx;');
    throw err;
  }
}

export function normalizeVaultCredentialName(raw: string): string {
  if (typeof raw !== 'string') {
    throw new Error('Invalid vault credential name: must be a string');
  }
  const normalized = raw.trim().toLowerCase();
  if (!CREDENTIAL_NAME_RE.test(normalized)) {
    throw new Error(
      `Invalid vault credential name "${raw}": must match /^[a-z0-9][a-z0-9._-]{0,63}$/`
    );
  }
  return normalized;
}

function assertNonEmptyField(obj: Record<string, unknown>, field: string, kind: VaultCredentialKind): void {
  const val = obj[field];
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new Error(`Vault credential (${kind}) requires non-empty string field "${field}"`);
  }
}

function assertMinSecretLength(
  val: unknown,
  field: string,
  kind: VaultCredentialKind
): void {
  if (typeof val !== 'string' || val.length === 0) return;
  if (val.length < MIN_VAULT_SECRET_LENGTH || val.trim().length < MIN_VAULT_SECRET_LENGTH) {
    throw new Error(
      `VAULT_INVALID_INPUT: Vault credential (${kind}) field "${field}" must be at least ${MIN_VAULT_SECRET_LENGTH} characters (required for broker exact secret redaction)`
    );
  }
}

export function validateVaultPayload(kind: VaultCredentialKind, payload: unknown): void {
  if (!VALID_KINDS.has(kind)) {
    throw new Error(`Unsupported vault credential kind: ${String(kind)}`);
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(`Vault credential (${kind}) payload must be a JSON object`);
  }
  const rec = payload as Record<string, unknown>;
  const requiredByKind: Record<VaultCredentialKind, readonly string[]> = {
    ak_sk: ['accessKeyId', 'secretAccessKey'],
    ssh_key: ['privateKeyPem', 'username'],
    token: ['token'],
    api_key: ['apiKey'],
    username_password: ['username', 'password'],
    kubeconfig: ['kubeconfigYaml'],
    secret: ['value']
  };
  for (const field of requiredByKind[kind]) {
    assertNonEmptyField(rec, field, kind);
  }
  const sensitiveByKind: Record<VaultCredentialKind, readonly string[]> = {
    ak_sk: ['secretAccessKey', 'sessionToken'],
    ssh_key: ['privateKeyPem', 'passphrase'],
    token: ['token'],
    api_key: ['apiKey'],
    username_password: ['password'],
    kubeconfig: ['kubeconfigYaml'],
    secret: ['value']
  };
  for (const field of sensitiveByKind[kind]) {
    assertMinSecretLength(rec[field], field, kind);
  }
  if (kind === 'kubeconfig' && typeof rec.kubeconfigYaml === 'string') {
    const inspected = inspectKubeconfigSecretFields(rec.kubeconfigYaml);
    if (!inspected.ok) {
      throw new Error(`VAULT_INVALID_INPUT: Vault credential (${kind}) ${inspected.reason}`);
    }
    for (const entry of inspected.secrets) {
      assertMinSecretLength(entry.value, `kubeconfigYaml (${entry.key})`, kind);
    }
  }
}

export function validateApprovalMode(mode: VaultApprovalMode | undefined): VaultApprovalMode {
  const effective = mode ?? 'policy';
  if (!VALID_APPROVAL_MODES.has(effective)) {
    throw new Error(`Invalid vault approvalMode: ${String(effective)}`);
  }
  return effective;
}

export function validateVaultExpiresAt(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw new Error('VAULT_INVALID_INPUT: expiresAt must be an ISO 8601 timestamp string or null');
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsedMs = parseStrictIso8601Ms(trimmed);
  if (parsedMs === null || Number.isNaN(parsedMs)) {
    throw new Error(
      `VAULT_INVALID_INPUT: expiresAt "${trimmed}" must be a valid strict ISO 8601 timestamp with timezone (e.g. 2027-01-01T00:00:00.000Z)`
    );
  }
  return trimmed;
}

export function normalizeStringList(items: readonly string[] | undefined): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const clean = item.trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function computeNonSecretFingerprint(kind: VaultCredentialKind, material: string): string {
  const digest = crypto
    .createHash('sha256')
    .update(`konoha-vault-fp-v1:${kind}:`)
    .update(material)
    .digest('hex')
    .slice(0, 16);
  return `sha256:${digest}`;
}

export function extractSafeMetadata(
  kind: VaultCredentialKind,
  payload: VaultSecretPayload
): VaultCredentialMetadata {
  const meta: VaultCredentialMetadata = {};
  if (kind === 'ak_sk') {
    const p = payload as VaultAkSkPayload;
    if (p.region) meta.region = p.region;
    if (p.endpointUrl) meta.endpointUrl = p.endpointUrl;
    meta.fingerprint = computeNonSecretFingerprint(kind, p.accessKeyId);
    return meta;
  }
  if (kind === 'ssh_key') {
    const p = payload as VaultSshKeyPayload;
    meta.username = p.username;
    if (typeof p.defaultPort === 'number' && Number.isFinite(p.defaultPort)) meta.port = p.defaultPort;
    meta.fingerprint = computeNonSecretFingerprint(kind, p.privateKeyPem);
    return meta;
  }
  if (kind === 'token') {
    const p = payload as VaultTokenPayload;
    if (p.tokenType) meta.tokenType = p.tokenType;
    meta.fingerprint = computeNonSecretFingerprint(kind, p.token);
    return meta;
  }
  if (kind === 'api_key') {
    const p = payload as VaultApiKeyPayload;
    if (p.headerName) meta.headerName = p.headerName;
    if (p.baseUrl) meta.baseUrl = p.baseUrl;
    meta.fingerprint = computeNonSecretFingerprint(kind, p.apiKey);
    return meta;
  }
  if (kind === 'username_password') {
    const p = payload as VaultUsernamePasswordPayload;
    meta.username = p.username;
    if (p.domain) meta.domain = p.domain;
    if (p.service) meta.service = p.service;
    return meta;
  }
  if (kind === 'kubeconfig') {
    const p = payload as VaultKubeconfigPayload;
    if (p.defaultContext) meta.defaultContext = p.defaultContext;
    if (p.defaultNamespace) meta.defaultNamespace = p.defaultNamespace;
    meta.fingerprint = computeNonSecretFingerprint(kind, p.kubeconfigYaml);
    return meta;
  }
  const p = payload as VaultGenericSecretPayload;
  if (p.envVarName) meta.envVarName = p.envVarName;
  meta.fingerprint = computeNonSecretFingerprint(kind, p.value);
  return meta;
}

export function withResolvedMasterKey<T>(
  conn: VaultStoreConnection,
  keyOpts: VaultStoreKeyOptions | undefined,
  fn: (key: Buffer) => T
): T {
  let workingKey: Buffer | null = null;
  try {
    if (keyOpts?.key) {
      assertValidVaultKeyBuffer(keyOpts.key);
      workingKey = Buffer.from(keyOpts.key);
    } else {
      const dbPath = keyOpts?.dbPath || (typeof conn.name === 'string' && conn.name ? conn.name : undefined);
      workingKey = resolveVaultMasterKey({ ...keyOpts, dbPath });
    }
    return fn(workingKey);
  } finally {
    zeroBuffer(workingKey);
  }
}

function parseJsonObject(raw: string): VaultCredentialMetadata {
  if (!raw) return {};
  const parsed = JSON.parse(raw) as unknown;
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as VaultCredentialMetadata)
    : {};
}

function parseJsonStringArray(raw: string): string[] {
  if (!raw) return [];
  const parsed = JSON.parse(raw) as unknown;
  return Array.isArray(parsed) ? parsed.map((v) => String(v)) : [];
}

export function mapMetaRow(row: RawMetaRow): VaultCredentialMeta {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    description: row.description || '',
    metadata: parseJsonObject(row.metadata_json),
    keyVersion: Number(row.key_version),
    approvalMode: row.approval_mode,
    allowedHosts: parseJsonStringArray(row.allowed_hosts_json),
    allowedTools: parseJsonStringArray(row.allowed_tools_json),
    expiresAt: row.expires_at ?? null,
    lastUsedAt: row.last_used_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function mapPolicyRow(row: RawPolicyRow): VaultPolicyRule {
  return {
    id: row.id,
    credentialName: row.credential_name,
    toolName: row.tool_name,
    commandPattern: row.command_pattern || '*',
    requireHitl: Boolean(row.require_hitl),
    maxTtlSeconds: Number(row.max_ttl_seconds || 300),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function mapAuditRow(row: RawAuditRow): VaultAuditEntry {
  return {
    id: row.id,
    timestamp: row.timestamp,
    credentialName: row.credential_name,
    kind: (row.kind || '') as VaultCredentialKind | '',
    toolName: row.tool_name,
    targetHost: row.target_host || '',
    commandSummary: row.command_summary || '',
    actorClient: row.actor_client || '',
    actorAgent: row.actor_agent || '',
    sessionId: row.session_id || '',
    decision: row.decision,
    exitCode: row.exit_code === null || row.exit_code === undefined ? null : Number(row.exit_code),
    redactionHits: Number(row.redaction_hits || 0),
    errorSummary: row.error_summary || ''
  };
}

export { hostMatchesPattern as hostMatchesAllowedPattern };

export function insertPolicyRows(
  conn: VaultStoreConnection,
  credentialName: string,
  policies: readonly VaultPolicyRuleInput[],
  nowIso: string
): void {
  const stmt = conn.prepare(`
    INSERT INTO vault_policies (
      id, credential_name, tool_name, command_pattern, require_hitl, max_ttl_seconds, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const policy of policies) {
    const toolName = policy.toolName.trim();
    if (!toolName) {
      throw new Error('Vault policy requires non-empty toolName');
    }
    const id = policy.id && policy.id.trim() ? policy.id.trim() : crypto.randomUUID();
    const commandPattern = (policy.commandPattern || '*').trim() || '*';
    const requireHitl = policy.requireHitl ? 1 : 0;
    const maxTtl = typeof policy.maxTtlSeconds === 'number' && policy.maxTtlSeconds > 0
      ? Math.floor(policy.maxTtlSeconds)
      : 300;
    stmt.run(id, credentialName, toolName, commandPattern, requireHitl, maxTtl, nowIso, nowIso);
  }
}
