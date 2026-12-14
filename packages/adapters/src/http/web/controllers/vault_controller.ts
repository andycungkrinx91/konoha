/**
 * Live-Session-Strict Web REST API Controller for the Konoha Credentials Vault.
 *
 * Security boundary:
 *   - Rejects bare `.session_token` (`master_token`), unauthenticated requests,
 *     and bootstrap password sessions with 403 Forbidden.
 *   - Never returns plaintext secrets or `payload_enc` on any HTTP route.
 *   - Rate-limits passphrase unlock failures (max 5 failed attempts per 60s -> 429).
 */

'use strict';

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
  VaultApprovalMode,
  VaultCredentialKind,
  VaultPolicyRuleInput,
  VaultSecretPayload
} from '@konoha/contracts';
import {
  applyVaultSchema,
  createVaultCredential,
  dbFacade,
  deleteVaultCredential,
  expandUser,
  getVaultCredentialMeta,
  getVaultKeyStatus,
  getVaultStoreCounts,
  initializePassphraseMode,
  listVaultAudit,
  listVaultCredentialsMeta,
  listVaultPolicies,
  lockVault,
  recordVaultAudit,
  rotateVaultCredentialSecret,
  swallow,
  unlockVaultWithPassphrase,
  updateVaultCredentialMetaAndPolicy
} from '@konoha/kernel';
import type { ApiAuthMode, ApiAuthSession } from '../api_auth.js';
import {
  listPendingVaultHitl,
  resolveVaultHitlDecision
} from './vault_hitl_queue.js';
import { BodyParseError, sendSafeError } from './safety.js';

const common = require('./common') as typeof import('./common');
const { sendJson, parseBody, getTrustedClientIp } = common;

export interface VaultControllerContext {
  authSession?: ApiAuthSession | null;
  authMode?: ApiAuthMode;
  broadcastEvent?: (type: string, data: unknown) => void;
  [key: string]: unknown;
}

const UNLOCK_WINDOW_MS = 60_000;
const UNLOCK_MAX_FAILURES = 5;
const MAX_IMPORT_FILE_BYTES = 256 * 1024;
const ALLOWED_IMPORT_SUBDIRS: Record<string, string> = {
  ssh: '.ssh',
  kubeconfig: '.kube',
  aws: '.aws'
};
const VALID_KINDS = new Set<VaultCredentialKind>([
  'ak_sk', 'ssh_key', 'token', 'api_key', 'username_password', 'kubeconfig', 'secret'
]);

const unlockFailureLog = new Map<string, number[]>();

export function resetVaultUnlockRateLimit(): void {
  unlockFailureLog.clear();
}

function getRecentUnlockFailures(bucketKey: string, nowMs: number): number[] {
  const existing = unlockFailureLog.get(bucketKey) || [];
  const active = existing.filter((ts) => nowMs - ts < UNLOCK_WINDOW_MS);
  if (active.length > 0) {
    unlockFailureLog.set(bucketKey, active);
  } else {
    unlockFailureLog.delete(bucketKey);
  }
  return active;
}

function requireHumanWebSession(res: ServerResponse, ctx: VaultControllerContext): boolean {
  if (ctx.authMode === 'master_token' || !ctx.authSession || ctx.authSession.isBootstrap) {
    sendJson(res, 403, {
      ok: false,
      error: 'VAULT_FORBIDDEN: Vault API requires a live password-authenticated Web UI session (master token and bootstrap sessions are rejected).'
    });
    return false;
  }
  return true;
}

function broadcastVaultUpdate(ctx: VaultControllerContext, action: string, name?: string): void {
  if (typeof ctx.broadcastEvent !== 'function') return;
  ctx.broadcastEvent('vault_updated', {
    action,
    name: name || null,
    timestamp: new Date().toISOString()
  });
}

function formatFullVaultStatus(raw: ReturnType<typeof getVaultKeyStatus> = getVaultKeyStatus()) {
  const counts = getVaultStoreCounts(null);
  return {
    ok: true,
    mode: raw.mode,
    locked: raw.locked,
    initialized: raw.initialized,
    expiresAt: raw.lockExpiresAt,
    ttlMs: raw.ttlMs,
    keychainAvailable: raw.keychainAvailable,
    credentialsCount: counts.credentialCount,
    policyCount: counts.policyCount,
    auditCount: counts.auditCount,
    pendingHitlCount: listPendingVaultHitl().length
  };
}

function isContainedInDir(rootDir: string, candidatePath: string): boolean {
  const rel = path.relative(rootDir, candidatePath);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function readSafeImportFile(source: string, rawFilePath: string): { ok: true; content: string } | { ok: false; status: number; error: string } {
  const normalizedSource = source.trim().toLowerCase();
  const subdir = ALLOWED_IMPORT_SUBDIRS[normalizedSource];
  if (!subdir) {
    return { ok: false, status: 400, error: `Unsupported import source "${source}". Expected ssh, kubeconfig, or aws.` };
  }
  const homeDir = path.resolve(process.env.HOME || process.env.USERPROFILE || os.homedir());
  const allowedRoot = path.resolve(homeDir, subdir);
  const konohaHome = path.resolve(process.env.KONOHA_HOME || path.join(homeDir, '.konoha'));
  const expanded = path.resolve(expandUser(rawFilePath.trim()));

  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(expanded);
  } catch {
    return { ok: false, status: 400, error: `Import file not found: ${rawFilePath}` };
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { ok: false, status: 403, error: 'VAULT_IMPORT_PATH_FORBIDDEN: Symbolic links and non-regular files cannot be imported via Web API.' };
  }
  if (stat.size > MAX_IMPORT_FILE_BYTES) {
    return { ok: false, status: 400, error: `Import file exceeds ${MAX_IMPORT_FILE_BYTES} byte limit.` };
  }
  const realTarget = fs.realpathSync(expanded);
  const realAllowedRoot = fs.existsSync(allowedRoot) ? fs.realpathSync(allowedRoot) : allowedRoot;
  const realKonohaHome = fs.existsSync(konohaHome) ? fs.realpathSync(konohaHome) : konohaHome;
  if (isContainedInDir(realKonohaHome, realTarget) || !isContainedInDir(realAllowedRoot, realTarget)) {
    return {
      ok: false,
      status: 403,
      error: `VAULT_IMPORT_PATH_FORBIDDEN: Web API filePath import for "${normalizedSource}" is confined to ~/${subdir}/. Use browser file upload for other directories.`
    };
  }
  return { ok: true, content: fs.readFileSync(realTarget, 'utf8') };
}

function parseOptionalExpiresAt(raw: unknown): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== 'string') {
    throw new Error('VAULT_INVALID_INPUT: expiresAt must be an ISO 8601 timestamp string or null');
  }
  return raw;
}

function safeDecodeUriComponent(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch (err) {
    swallow(err, 'vault_controller#safeDecodeUriComponent');
    return null;
  }
}

function sendVaultError(res: ServerResponse, err: unknown, site: string): true {
  if (err instanceof BodyParseError) {
    return sendJson(res, err.statusCode, { ok: false, error: err.message });
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/VAULT_NOT_FOUND/i.test(msg)) {
    return sendJson(res, 404, { ok: false, error: msg });
  }
  if (/VAULT_LOCKED/i.test(msg)) {
    return sendJson(res, 423, { ok: false, error: msg });
  }
  if (/UNIQUE constraint/i.test(msg)) {
    return sendJson(res, 409, { ok: false, error: 'A credential with that name already exists.' });
  }
  if (/invalid|required|must be|unsupported|empty|not found|profile/i.test(msg)) {
    return sendJson(res, 400, { ok: false, error: msg });
  }
  sendSafeError(res, err, site);
  return true;
}

function parseAwsCredentialsIni(
  raw: string,
  requestedProfile: string
): { accessKeyId: string; secretAccessKey: string; sessionToken?: string; region?: string } {
  const target = (requestedProfile || 'default').trim().toLowerCase();
  let currentSection = '';
  const values: Record<string, string> = {};
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const secMatch = line.match(/^\[(?:profile\s+)?([^\]]+)\]$/i);
    if (secMatch) {
      currentSection = secMatch[1].trim().toLowerCase();
      continue;
    }
    if (currentSection !== target) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const k = line.slice(0, eqIdx).trim().toLowerCase();
    const v = line.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, '');
    values[k] = v;
  }
  if (!values.aws_access_key_id || !values.aws_secret_access_key) {
    throw new Error(`AWS profile "${requestedProfile || 'default'}" missing aws_access_key_id or aws_secret_access_key`);
  }
  return {
    accessKeyId: values.aws_access_key_id,
    secretAccessKey: values.aws_secret_access_key,
    ...(values.aws_session_token ? { sessionToken: values.aws_session_token } : {}),
    ...(values.region ? { region: values.region } : {})
  };
}

export function parseVaultImportPayload(
  source: string,
  rawContent: string,
  options: { username?: string; passphrase?: string; profile?: string; region?: string; defaultPort?: number } = {}
): { kind: VaultCredentialKind; payload: VaultSecretPayload; defaultTools: string[] } {
  const normalized = source.trim().toLowerCase();
  if (normalized === 'ssh') {
    if (!/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(rawContent)) {
      throw new Error('Invalid SSH private key PEM content');
    }
    const username = (options.username || 'root').trim() || 'root';
    return {
      kind: 'ssh_key',
      payload: {
        privateKeyPem: rawContent.trim() + '\n',
        username,
        ...(options.passphrase ? { passphrase: options.passphrase } : {}),
        ...(typeof options.defaultPort === 'number' && options.defaultPort > 0 ? { defaultPort: options.defaultPort } : {})
      },
      defaultTools: ['ssh', 'scp', 'sftp', 'rsync']
    };
  }
  if (normalized === 'kubeconfig') {
    if (!/\bclusters\s*:/i.test(rawContent) || !/\busers\s*:/i.test(rawContent)) {
      throw new Error('Invalid kubeconfig YAML: missing clusters or users section');
    }
    return {
      kind: 'kubeconfig',
      payload: { kubeconfigYaml: rawContent },
      defaultTools: ['kubectl', 'helm']
    };
  }
  if (normalized === 'aws') {
    const parsed = parseAwsCredentialsIni(rawContent, options.profile || 'default');
    if (options.region && !parsed.region) parsed.region = options.region;
    return {
      kind: 'ak_sk',
      payload: parsed,
      defaultTools: ['aws', 'terraform', 's3']
    };
  }
  throw new Error(`Unsupported import source "${source}". Expected ssh, kubeconfig, or aws.`);
}

function handleGetStatus(res: ServerResponse): true {
  return sendJson(res, 200, formatFullVaultStatus());
}

function handleListCredentials(res: ServerResponse, parsedUrl: URL): true {
  const rawKind = (parsedUrl.searchParams.get('kind') || '').trim();
  const host = (parsedUrl.searchParams.get('host') || '').trim();
  const q = (parsedUrl.searchParams.get('q') || '').trim().toLowerCase();
  if (rawKind && !VALID_KINDS.has(rawKind as VaultCredentialKind)) {
    return sendJson(res, 400, { ok: false, error: `Invalid credential kind filter: ${rawKind}` });
  }
  const filter: { kind?: VaultCredentialKind; host?: string } = {};
  if (rawKind) filter.kind = rawKind as VaultCredentialKind;
  if (host) filter.host = host;

  let credentials = listVaultCredentialsMeta(null, filter);
  if (q) {
    credentials = credentials.filter((item) => {
      const hay = [
        item.name,
        item.kind,
        item.description,
        ...item.allowedHosts,
        ...item.allowedTools
      ].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }
  const keyStatus = getVaultKeyStatus();
  return sendJson(res, 200, { ok: true, locked: keyStatus.locked, credentials });
}

function handleGetCredential(res: ServerResponse, name: string): true {
  const credential = getVaultCredentialMeta(null, name);
  if (!credential) {
    return sendJson(res, 404, { ok: false, error: `VAULT_NOT_FOUND: credential "${name}" does not exist` });
  }
  const policies = listVaultPolicies(null, credential.name);
  return sendJson(res, 200, { ok: true, credential, policies });
}

async function handleCreateCredential(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: VaultControllerContext
): Promise<true> {
  const body = await parseBody(req);
  const name = typeof body.name === 'string' ? body.name : '';
  const kind = typeof body.kind === 'string' ? body.kind as VaultCredentialKind : '' as VaultCredentialKind;
  if (!VALID_KINDS.has(kind)) {
    return sendJson(res, 400, { ok: false, error: `Unsupported credential kind: ${String(body.kind || '')}` });
  }
  const payload = (body.payload && typeof body.payload === 'object' ? body.payload : null) as VaultSecretPayload | null;
  if (!payload) {
    return sendJson(res, 400, { ok: false, error: 'Missing required payload object' });
  }
  const credential = createVaultCredential(null, {
    name,
    kind,
    description: typeof body.description === 'string' ? body.description : '',
    payload,
    approvalMode: (typeof body.approvalMode === 'string' ? body.approvalMode : 'policy') as VaultApprovalMode,
    allowedHosts: Array.isArray(body.allowedHosts) ? body.allowedHosts.map(String) : [],
    allowedTools: Array.isArray(body.allowedTools) ? body.allowedTools.map(String) : [],
    expiresAt: parseOptionalExpiresAt(body.expiresAt) ?? null,
    policies: Array.isArray(body.policies) ? body.policies as VaultPolicyRuleInput[] : undefined
  });
  broadcastVaultUpdate(ctx, 'created', credential.name);
  return sendJson(res, 201, { ok: true, credential });
}

async function handleImportCredential(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: VaultControllerContext
): Promise<true> {
  const body = await parseBody(req);
  const source = typeof body.from === 'string' ? body.from : (typeof body.source === 'string' ? body.source : '');
  const name = typeof body.name === 'string' ? body.name : '';
  let rawContent = typeof body.rawContent === 'string' ? body.rawContent : '';
  if (!rawContent && typeof body.filePath === 'string' && body.filePath.trim()) {
    const safeRead = readSafeImportFile(source, body.filePath);
    if (!safeRead.ok) {
      return sendJson(res, safeRead.status, { ok: false, error: safeRead.error });
    }
    rawContent = safeRead.content;
  }
  if (!rawContent.trim()) {
    return sendJson(res, 400, { ok: false, error: 'Provide either rawContent or an existing filePath to import' });
  }
  const parsed = parseVaultImportPayload(source, rawContent, {
    username: typeof body.username === 'string' ? body.username : undefined,
    passphrase: typeof body.passphrase === 'string' ? body.passphrase : undefined,
    profile: typeof body.profile === 'string' ? body.profile : undefined,
    region: typeof body.region === 'string' ? body.region : undefined,
    defaultPort: typeof body.defaultPort === 'number' ? body.defaultPort : undefined
  });
  const credential = createVaultCredential(null, {
    name,
    kind: parsed.kind,
    description: typeof body.description === 'string' ? body.description : `Imported from ${source}`,
    payload: parsed.payload,
    approvalMode: (typeof body.approvalMode === 'string' ? body.approvalMode : 'policy') as VaultApprovalMode,
    allowedHosts: Array.isArray(body.allowedHosts) ? body.allowedHosts.map(String) : [],
    allowedTools: Array.isArray(body.allowedTools) ? body.allowedTools.map(String) : parsed.defaultTools,
    expiresAt: parseOptionalExpiresAt(body.expiresAt) ?? null
  });
  broadcastVaultUpdate(ctx, 'imported', credential.name);
  return sendJson(res, 201, { ok: true, credential });
}

function applyCredentialPatchTx(
  db: ReturnType<typeof dbFacade.getConnection>,
  name: string,
  body: Record<string, unknown>,
  expiresAt: string | null | undefined,
  hasRotate: boolean,
  hasMetaPatch: boolean
): void {
  db.exec('SAVEPOINT konoha_vault_patch_tx');
  try {
    if (hasRotate) {
      rotateVaultCredentialSecret(db, name, body.rotatePayload as VaultSecretPayload);
    }
    if (hasMetaPatch) {
      updateVaultCredentialMetaAndPolicy(db, name, {
        description: typeof body.description === 'string' ? body.description : undefined,
        approvalMode: typeof body.approvalMode === 'string' ? body.approvalMode as VaultApprovalMode : undefined,
        allowedHosts: Array.isArray(body.allowedHosts) ? body.allowedHosts.map(String) : undefined,
        allowedTools: Array.isArray(body.allowedTools) ? body.allowedTools.map(String) : undefined,
        expiresAt,
        policies: Array.isArray(body.policies) ? body.policies as VaultPolicyRuleInput[] : undefined
      });
    }
    db.exec('RELEASE konoha_vault_patch_tx');
  } catch (err) {
    try {
      db.exec('ROLLBACK TO konoha_vault_patch_tx; RELEASE konoha_vault_patch_tx;');
    } catch (rbErr) {
      swallow(rbErr, 'vault_controller#patchRollback', { fatal: true });
    }
    throw err;
  }
}

async function handlePatchCredential(
  req: IncomingMessage,
  res: ServerResponse,
  name: string,
  ctx: VaultControllerContext
): Promise<true> {
  const body = await parseBody(req);
  const db = dbFacade.getConnection(null, false);
  try {
    let credential = getVaultCredentialMeta(db, name);
    if (!credential) {
      return sendJson(res, 404, { ok: false, error: `VAULT_NOT_FOUND: credential "${name}" does not exist` });
    }
    const hasRotate = body.rotatePayload !== undefined && body.rotatePayload !== null;
    if (hasRotate && (typeof body.rotatePayload !== 'object' || Array.isArray(body.rotatePayload))) {
      return sendJson(res, 400, { ok: false, error: 'VAULT_INVALID_INPUT: rotatePayload must be a JSON object' });
    }
    const expiresAt = parseOptionalExpiresAt(body.expiresAt);
    const hasMetaPatch = ['description', 'approvalMode', 'allowedHosts', 'allowedTools', 'expiresAt', 'policies']
      .some((key) => body[key] !== undefined);

    if (hasRotate || hasMetaPatch) {
      applyCredentialPatchTx(db, name, body, expiresAt, hasRotate, hasMetaPatch);
      credential = getVaultCredentialMeta(db, name) || credential;
    }
    const policies = listVaultPolicies(db, credential.name);
    broadcastVaultUpdate(ctx, 'updated', credential.name);
    return sendJson(res, 200, { ok: true, credential, policies });
  } finally {
    db.close();
  }
}

function handleDeleteCredential(
  res: ServerResponse,
  name: string,
  ctx: VaultControllerContext
): true {
  const existing = getVaultCredentialMeta(null, name);
  const { deleted } = deleteVaultCredential(null, name);
  if (!deleted) {
    return sendJson(res, 404, { ok: false, error: `VAULT_NOT_FOUND: credential "${name}" does not exist` });
  }
  recordVaultAudit(null, {
    credentialName: existing?.name || name,
    kind: existing?.kind || '',
    toolName: 'web_ui_delete',
    commandSummary: `delete credential ${existing?.name || name}`,
    actorClient: 'web_ui',
    actorAgent: 'human',
    decision: 'allowed'
  });
  broadcastVaultUpdate(ctx, 'deleted', existing?.name || name);
  return sendJson(res, 200, { ok: true, deleted: true, name: existing?.name || name });
}

function checkUnlockRateLimit(
  ipBucket: string,
  globalBucket: string,
  nowMs: number
): { limited: false } | { limited: true; retryAfterMs: number } {
  const recentIp = getRecentUnlockFailures(ipBucket, nowMs);
  const recentGlobal = getRecentUnlockFailures(globalBucket, nowMs);
  const limitingBucket = recentGlobal.length >= recentIp.length ? recentGlobal : recentIp;
  if (limitingBucket.length >= UNLOCK_MAX_FAILURES) {
    const oldest = limitingBucket[0];
    return { limited: true, retryAfterMs: Math.max(1000, UNLOCK_WINDOW_MS - (nowMs - oldest)) };
  }
  return { limited: false };
}

async function handleUnlockVault(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: VaultControllerContext
): Promise<true> {
  const ipBucket = getTrustedClientIp(req) || 'local';
  const globalBucket = '__global__';
  const preCheck = checkUnlockRateLimit(ipBucket, globalBucket, Date.now());
  if (preCheck.limited) {
    return sendJson(res, 429, {
      ok: false,
      error: 'Too many failed vault unlock attempts. Wait 60 seconds before retrying.',
      retryAfterMs: preCheck.retryAfterMs
    });
  }

  const body = await parseBody(req);
  const passphrase = typeof body.passphrase === 'string' ? body.passphrase : '';
  const ttlMs = typeof body.ttlMs === 'number' && Number.isFinite(body.ttlMs) && body.ttlMs > 0
    ? body.ttlMs
    : undefined;
  const wantInit = Boolean(body.initialize);

  if (!passphrase) {
    return sendJson(res, 400, { ok: false, error: 'Passphrase is required to unlock vault.' });
  }
  const attemptCheck = checkUnlockRateLimit(ipBucket, globalBucket, Date.now());
  if (attemptCheck.limited) {
    return sendJson(res, 429, {
      ok: false,
      error: 'Too many failed vault unlock attempts. Wait 60 seconds before retrying.',
      retryAfterMs: attemptCheck.retryAfterMs
    });
  }
  try {
    const keyStatus = wantInit
      ? initializePassphraseMode(passphrase, { ttlMs })
      : unlockVaultWithPassphrase(passphrase, { ttlMs });
    unlockFailureLog.delete(ipBucket);
    unlockFailureLog.delete(globalBucket);
    broadcastVaultUpdate(ctx, 'unlocked');
    return sendJson(res, 200, { ok: true, status: formatFullVaultStatus(keyStatus) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isInvalidPassphrase = /VAULT_INVALID_PASSPHRASE/i.test(msg);
    const isConflictInit = /VAULT_ALREADY_INITIALIZED|VAULT_MODE_SWITCH_REQUIRES_REKEY/i.test(msg);
    const isBadInitOrState = wantInit
      || /VAULT_NOT_INITIALIZED|VAULT_INVALID_INPUT|VAULT_INVALID_STATE|Refusing symbolic link|Vault passphrase must be/i.test(msg);

    if (isInvalidPassphrase || isConflictInit || isBadInitOrState) {
      const failNowMs = Date.now();
      const updatedIp = [...getRecentUnlockFailures(ipBucket, failNowMs), failNowMs];
      const updatedGlobal = [...getRecentUnlockFailures(globalBucket, failNowMs), failNowMs];
      unlockFailureLog.set(ipBucket, updatedIp);
      unlockFailureLog.set(globalBucket, updatedGlobal);
      const count = Math.max(updatedIp.length, updatedGlobal.length);
      recordVaultAudit(null, {
        credentialName: '_vault',
        kind: '',
        toolName: wantInit ? 'web_ui_unlock_init' : 'web_ui_unlock',
        commandSummary: wantInit
          ? 'initialize vault passphrase mode rejected'
          : 'unlock vault passphrase verification failed',
        actorClient: 'web_ui',
        actorAgent: 'human',
        decision: 'denied',
        errorSummary: isConflictInit
          ? 'VAULT_INIT_CONFLICT'
          : (isInvalidPassphrase ? 'VAULT_INVALID_PASSPHRASE' : 'VAULT_UNLOCK_REJECTED')
      });
      const baseStatus = isInvalidPassphrase ? 401 : (isConflictInit ? 409 : 400);
      const status = count >= UNLOCK_MAX_FAILURES ? 429 : baseStatus;
      return sendJson(res, status, {
        ok: false,
        error: status === 429
          ? 'Too many failed vault unlock attempts. Wait 60 seconds before retrying.'
          : msg,
        attemptsRemaining: Math.max(0, UNLOCK_MAX_FAILURES - count)
      });
    }
    throw err;
  }
}

async function handleHitlDecision(
  req: IncomingMessage,
  res: ServerResponse,
  hitlId: string
): Promise<true> {
  const body = await parseBody(req);
  const rawDecision = typeof body.decision === 'string' ? body.decision.trim().toLowerCase() : '';
  const decision = rawDecision === 'approved' || rawDecision === 'approve'
    ? 'approved'
    : (rawDecision === 'rejected' || rawDecision === 'deny' || rawDecision === 'denied' ? 'rejected' : null);
  if (!decision) {
    return sendJson(res, 400, { ok: false, error: 'decision must be "approved" or "rejected"' });
  }
  const resolved = resolveVaultHitlDecision(hitlId, decision);
  if (!resolved.ok) {
    return sendJson(res, 404, { ok: false, error: `Pending vault HITL request "${hitlId}" not found or expired` });
  }
  return sendJson(res, 200, { ok: true, id: resolved.id, decision: resolved.decision });
}

export async function handleVaultRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: VaultControllerContext,
  parsedUrl: URL,
  pathname: string,
  method: string
): Promise<boolean> {
  if (!pathname.startsWith('/api/v1/vault')) return false;
  if (!requireHumanWebSession(res, ctx)) return true;

  try {
    const schemaConn = dbFacade.getConnection(null, false);
    try {
      applyVaultSchema(schemaConn);
    } finally {
      schemaConn.close();
    }
    if (pathname === '/api/v1/vault/status' && method === 'GET') {
      return handleGetStatus(res);
    }
    if (pathname === '/api/v1/vault/credentials' && method === 'GET') {
      return handleListCredentials(res, parsedUrl);
    }
    if (pathname === '/api/v1/vault/credentials' && method === 'POST') {
      return await handleCreateCredential(req, res, ctx);
    }
    if (pathname === '/api/v1/vault/import' && method === 'POST') {
      return await handleImportCredential(req, res, ctx);
    }
    if (pathname === '/api/v1/vault/unlock' && method === 'POST') {
      return await handleUnlockVault(req, res, ctx);
    }
    if (pathname === '/api/v1/vault/lock' && method === 'POST') {
      lockVault();
      const status = formatFullVaultStatus(getVaultKeyStatus());
      broadcastVaultUpdate(ctx, 'locked');
      return sendJson(res, 200, { ok: true, status });
    }
    if (pathname === '/api/v1/vault/audit' && method === 'GET') {
      const cred = (parsedUrl.searchParams.get('cred') || '').trim();
      const rawLimit = Number.parseInt(parsedUrl.searchParams.get('limit') || '50', 10);
      const entries = listVaultAudit(null, {
        ...(cred ? { credentialName: cred } : {}),
        limit: Number.isFinite(rawLimit) ? rawLimit : 50
      });
      return sendJson(res, 200, { ok: true, entries });
    }
    if (pathname === '/api/v1/vault/hitl/pending' && method === 'GET') {
      return sendJson(res, 200, { ok: true, pending: listPendingVaultHitl() });
    }

    const credMatch = pathname.match(/^\/api\/v1\/vault\/credentials\/([^/]+)$/);
    if (credMatch) {
      const credName = safeDecodeUriComponent(credMatch[1]);
      if (credName === null) {
        return sendJson(res, 400, { ok: false, error: 'Invalid URL-encoded credential name.' });
      }
      if (method === 'GET') return handleGetCredential(res, credName);
      if (method === 'PATCH') return await handlePatchCredential(req, res, credName, ctx);
      if (method === 'DELETE') return handleDeleteCredential(res, credName, ctx);
    }

    const hitlMatch = pathname.match(/^\/api\/v1\/vault\/hitl\/([^/]+)\/decision$/);
    if (hitlMatch && method === 'POST') {
      const hitlId = safeDecodeUriComponent(hitlMatch[1]);
      if (hitlId === null) {
        return sendJson(res, 400, { ok: false, error: 'Invalid URL-encoded HITL request ID.' });
      }
      return await handleHitlDecision(req, res, hitlId);
    }

    return false;
  } catch (err) {
    return sendVaultError(res, err, 'vault_controller');
  }
}
