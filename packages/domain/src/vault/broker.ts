/**
 * Konoha Zero-Leakage Credential Vault Execution Broker.
 *
 * Orchestrates lock checks, pre-decryption policy + HITL gates, AAD-verified
 * decryption, ephemeral injection, two-way exact secret scrubbing, buffer
 * zeroing, and redacted SQLite audit persistence.
 */

'use strict';

import type {
  VaultAkSkPayload,
  VaultApiKeyPayload,
  VaultAuditDecision,
  VaultCredentialKind,
  VaultCredentialMeta,
  VaultGenericSecretPayload,
  VaultKubeconfigPayload,
  VaultRunResult,
  VaultSecretPayload,
  VaultSshKeyPayload,
  VaultTokenPayload,
  VaultUsernamePasswordPayload
} from '@konoha/contracts';
import {
  MIN_VAULT_SECRET_LENGTH,
  inspectKubeconfigSecretFields,
  sanitizeResult,
  scrubExactSecrets,
  zeroBuffers
} from '@konoha/primitives';
import {
  decryptVaultCredentialPayload,
  getVaultCredentialMeta,
  isVaultLocked,
  listVaultPolicies,
  recordVaultAudit,
  swallow
} from '@konoha/kernel';
import type { VaultStoreConnection, VaultStoreKeyOptions } from '@konoha/kernel';
import { evaluateVaultPolicy } from './policy.js';
import type { VaultPolicyRequest } from './policy.js';
import { executeVaultInjection } from './injectors.js';
import type { VaultSpawnRunner } from './injectors.js';
import type { VaultFetchImpl } from './http_injector.js';
import type { DnsLookupFn } from './ssrf.js';

export interface VaultHitlContext {
  credentialName: string;
  kind: VaultCredentialKind;
  tool: string;
  targetHost: string;
  commandSummary: string;
  reason: string;
}

export type VaultHitlApprover = (
  context: VaultHitlContext
) => Promise<'approved' | 'rejected'> | 'approved' | 'rejected';

export interface VaultBrokerOptions {
  keyOpts?: VaultStoreKeyOptions;
  baseEnv?: NodeJS.ProcessEnv;
  spawnRunner?: VaultSpawnRunner;
  fetchImpl?: VaultFetchImpl;
  dnsLookup?: DnsLookupFn;
  hitlApprover?: VaultHitlApprover;
  platform?: NodeJS.Platform;
  now?: Date;
  allowPortForward?: boolean;
  injectMode?: 'env' | 'stdin';
}

const DEFAULT_TIMEOUT_MS = 30_000;

function isTooShortSecretValue(val: unknown): boolean {
  return typeof val === 'string' && val.length > 0 && (val.length < MIN_VAULT_SECRET_LENGTH || val.trim().length < MIN_VAULT_SECRET_LENGTH);
}

function validateBrokerPayloadSecrets(
  kind: VaultCredentialKind,
  payload: VaultSecretPayload
): { code: 'VAULT_SECRET_TOO_SHORT' | 'VAULT_UNSUPPORTED_KUBECONFIG'; field?: string; reason?: string } | null {
  if (kind === 'ak_sk') {
    const p = payload as VaultAkSkPayload;
    if (isTooShortSecretValue(p.secretAccessKey)) return { code: 'VAULT_SECRET_TOO_SHORT', field: 'secretAccessKey' };
    if (isTooShortSecretValue(p.sessionToken)) return { code: 'VAULT_SECRET_TOO_SHORT', field: 'sessionToken' };
  } else if (kind === 'ssh_key') {
    const p = payload as VaultSshKeyPayload;
    if (isTooShortSecretValue(p.privateKeyPem)) return { code: 'VAULT_SECRET_TOO_SHORT', field: 'privateKeyPem' };
    if (isTooShortSecretValue(p.passphrase)) return { code: 'VAULT_SECRET_TOO_SHORT', field: 'passphrase' };
  } else if (kind === 'token') {
    if (isTooShortSecretValue((payload as VaultTokenPayload).token)) return { code: 'VAULT_SECRET_TOO_SHORT', field: 'token' };
  } else if (kind === 'api_key') {
    if (isTooShortSecretValue((payload as VaultApiKeyPayload).apiKey)) return { code: 'VAULT_SECRET_TOO_SHORT', field: 'apiKey' };
  } else if (kind === 'username_password') {
    if (isTooShortSecretValue((payload as VaultUsernamePasswordPayload).password)) return { code: 'VAULT_SECRET_TOO_SHORT', field: 'password' };
  } else if (kind === 'kubeconfig') {
    const yaml = (payload as VaultKubeconfigPayload).kubeconfigYaml;
    if (isTooShortSecretValue(yaml)) return { code: 'VAULT_SECRET_TOO_SHORT', field: 'kubeconfigYaml' };
    if (typeof yaml === 'string') {
      const inspected = inspectKubeconfigSecretFields(yaml);
      if (!inspected.ok) {
        return { code: 'VAULT_UNSUPPORTED_KUBECONFIG', reason: inspected.reason };
      }
      for (const entry of inspected.secrets) {
        if (isTooShortSecretValue(entry.value)) {
          return { code: 'VAULT_SECRET_TOO_SHORT', field: `kubeconfigYaml (${entry.key})` };
        }
      }
    }
  } else if (kind === 'secret') {
    if (isTooShortSecretValue((payload as VaultGenericSecretPayload).value)) return { code: 'VAULT_SECRET_TOO_SHORT', field: 'value' };
  }
  return null;
}

/** Extract all sensitive string values from a decrypted vault payload for exact scrubbing. */
export function extractPayloadSecrets(
  kind: VaultCredentialKind,
  payload: VaultSecretPayload
): string[] {
  const secrets: string[] = [];
  const pushIfPresent = (val: unknown): void => {
    if (typeof val === 'string' && val.length >= MIN_VAULT_SECRET_LENGTH) secrets.push(val);
  };
  if (kind === 'ak_sk') {
    const p = payload as VaultAkSkPayload;
    pushIfPresent(p.secretAccessKey);
    pushIfPresent(p.sessionToken);
  } else if (kind === 'ssh_key') {
    const p = payload as VaultSshKeyPayload;
    pushIfPresent(p.privateKeyPem);
    pushIfPresent(p.passphrase);
  } else if (kind === 'token') {
    pushIfPresent((payload as VaultTokenPayload).token);
  } else if (kind === 'api_key') {
    pushIfPresent((payload as VaultApiKeyPayload).apiKey);
  } else if (kind === 'username_password') {
    const up = payload as VaultUsernamePasswordPayload;
    pushIfPresent(up.password);
    if (up.username && up.password) {
      pushIfPresent(`${up.username}:${up.password}`);
    }
  } else if (kind === 'kubeconfig') {
    const yaml = (payload as VaultKubeconfigPayload).kubeconfigYaml;
    pushIfPresent(yaml);
    if (typeof yaml === 'string') {
      const inspected = inspectKubeconfigSecretFields(yaml);
      for (const entry of inspected.secrets) {
        pushIfPresent(entry.value);
      }
    }
  } else if (kind === 'secret') {
    pushIfPresent((payload as VaultGenericSecretPayload).value);
  }
  return secrets;
}

function buildCommandSummary(request: VaultPolicyRequest): string {
  const tool = (request.tool || '').trim();
  if (tool.toLowerCase() === 'http') {
    const method = (request.httpMethod || 'GET').toUpperCase();
    const target = request.targetHost || request.target || '';
    const pathPart = request.httpPath || '';
    return `http ${method} ${target}${pathPart}`.trim().slice(0, 300);
  }
  const args = Array.isArray(request.args) ? request.args.join(' ') : '';
  return `${tool} ${args}`.trim().slice(0, 300);
}

function scrubFieldText(raw: string, secrets: readonly string[]): { text: string; hits: number } {
  const exact = scrubExactSecrets(raw, secrets);
  const shared = sanitizeResult(exact.text);
  return {
    text: shared.sanitized,
    hits: exact.hits + shared.totalHits
  };
}

function scrubFields(
  values: { stdout: string; stderr: string; commandSummary: string; errorSummary: string },
  secrets: readonly string[]
): { stdout: string; stderr: string; commandSummary: string; errorSummary: string; hits: number } {
  const sOut = scrubFieldText(values.stdout, secrets);
  const sErr = scrubFieldText(values.stderr, secrets);
  const sCmd = scrubFieldText(values.commandSummary, secrets);
  const sMsg = scrubFieldText(values.errorSummary, secrets);
  return {
    stdout: sOut.text,
    stderr: sErr.text,
    commandSummary: sCmd.text,
    errorSummary: sMsg.text,
    hits: sOut.hits + sErr.hits + sCmd.hits + sMsg.hits
  };
}

function clearPayloadStrings(payload: VaultSecretPayload): void {
  for (const key of Object.keys(payload)) {
    if (typeof Reflect.get(payload, key) === 'string') {
      Reflect.set(payload, key, '');
    }
  }
}

function writeAudit(
  conn: VaultStoreConnection | null | undefined,
  params: {
    credentialName: string;
    kind: VaultCredentialKind | '';
    toolName: string;
    targetHost: string;
    commandSummary: string;
    request: VaultPolicyRequest;
    decision: VaultAuditDecision;
    exitCode: number | null;
    redactionHits: number;
    errorSummary: string;
  }
): string {
  const entry = recordVaultAudit(conn, {
    credentialName: params.credentialName,
    kind: params.kind,
    toolName: params.toolName,
    targetHost: params.targetHost,
    commandSummary: params.commandSummary,
    actorClient: params.request.actorClient || '',
    actorAgent: params.request.actorAgent || '',
    sessionId: params.request.sessionId || '',
    decision: params.decision,
    exitCode: params.exitCode,
    redactionHits: params.redactionHits,
    errorSummary: params.errorSummary
  });
  return entry.id;
}

function makeFailureResult(
  conn: VaultStoreConnection | null | undefined,
  startedAt: number,
  params: {
    credentialName: string;
    kind: VaultCredentialKind | '';
    toolName: string;
    targetHost: string;
    commandSummary: string;
    request: VaultPolicyRequest;
    decision: VaultAuditDecision;
    error: string;
    requiresHitl?: boolean;
    hitlPrompt?: string;
    recordAuditRow?: boolean;
  }
): VaultRunResult {
  const auditId = params.recordAuditRow === false
    ? undefined
    : writeAudit(conn, {
        credentialName: params.credentialName,
        kind: params.kind,
        toolName: params.toolName,
        targetHost: params.targetHost,
        commandSummary: params.commandSummary,
        request: params.request,
        decision: params.decision,
        exitCode: null,
        redactionHits: 0,
        errorSummary: params.error
      });
  return {
    ok: false,
    decision: params.decision,
    exitCode: null,
    stdout: '',
    stderr: '',
    redactionHits: 0,
    durationMs: Math.max(0, Date.now() - startedAt),
    auditId,
    requiresHitl: params.requiresHitl,
    hitlPrompt: params.hitlPrompt,
    error: params.error
  };
}

async function resolveHitlGate(
  conn: VaultStoreConnection | null | undefined,
  meta: VaultCredentialMeta,
  targetHost: string,
  commandSummary: string,
  request: VaultPolicyRequest,
  options: VaultBrokerOptions,
  startedAt: number
): Promise<VaultRunResult | null> {
  const hitlPrompt = `Approve vault credential "${meta.name}" (${meta.kind}) for ${request.tool} on ${targetHost || 'default target'}?`;
  const hitlFailure = (
    decision: VaultAuditDecision,
    error: string,
    extra: { requiresHitl?: boolean; hitlPrompt?: string; recordAuditRow?: boolean } = {}
  ): VaultRunResult =>
    makeFailureResult(conn, startedAt, {
      credentialName: meta.name,
      kind: meta.kind,
      toolName: request.tool,
      targetHost,
      commandSummary,
      request,
      decision,
      error,
      ...extra
    });

  if (!options.hitlApprover) {
    return hitlFailure('denied', `VAULT_HITL_REQUIRED: ${hitlPrompt}`, {
      requiresHitl: true,
      hitlPrompt,
      recordAuditRow: false
    });
  }
  let verdict: 'approved' | 'rejected';
  try {
    verdict = await options.hitlApprover({
      credentialName: meta.name,
      kind: meta.kind,
      tool: request.tool,
      targetHost,
      commandSummary,
      reason: hitlPrompt
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const scrubbedErr = scrubExactSecrets(rawMsg, []).text;
    return hitlFailure('denied', `VAULT_HITL_ERROR: ${scrubbedErr || 'HITL approval callback failed.'}`);
  }
  if (verdict !== 'approved') {
    return hitlFailure(
      'hitl_rejected',
      `VAULT_HITL_REJECTED: Human operator rejected use of credential "${meta.name}".`
    );
  }
  return null;
}

/**
 * Execute an authenticated brokered tool call with zero secret leakage to the caller.
 */
export async function runVaultBroker(
  conn: VaultStoreConnection | null | undefined,
  request: VaultPolicyRequest,
  options: VaultBrokerOptions = {}
): Promise<VaultRunResult> {
  const startedAt = Date.now();
  const rawName = (request.credentialName || '').trim();
  const toolName = (request.tool || '').trim().toLowerCase();
  const rawTarget = (request.targetHost || request.target || '').trim();
  const rawSummary = buildCommandSummary(request);

  const fail = (
    error: string,
    extra: {
      credentialName?: string;
      kind?: VaultCredentialKind | '';
      targetHost?: string;
      decision?: VaultAuditDecision;
    } = {}
  ): VaultRunResult =>
    makeFailureResult(conn, startedAt, {
      credentialName: extra.credentialName ?? (rawName || 'unknown'),
      kind: extra.kind ?? '',
      toolName,
      targetHost: extra.targetHost ?? rawTarget,
      commandSummary: rawSummary,
      request,
      decision: extra.decision ?? 'denied',
      error
    });

  if (!options.keyOpts?.key && isVaultLocked(options.keyOpts)) {
    return fail('VAULT_LOCKED: Vault is locked. Unlock via human operator CLI (`konoha vault unlock`).');
  }

  let meta: VaultCredentialMeta | null = null;
  try {
    meta = rawName ? getVaultCredentialMeta(conn, rawName) : null;
  } catch (err) {
    swallow(err, 'vault_broker#getCredentialMeta');
    meta = null;
  }
  if (!meta) {
    return fail(`VAULT_CREDENTIAL_NOT_FOUND: Credential "${rawName}" does not exist.`);
  }

  const policies = listVaultPolicies(conn, meta.name);
  const policyEval = evaluateVaultPolicy(meta, policies, request, {
    now: options.now,
    allowPortForward: options.allowPortForward
  });
  if (!policyEval.allowed) {
    return fail(
      `${policyEval.code || 'VAULT_POLICY_DENIED'}: ${policyEval.reason || 'Policy denied request.'}`,
      { credentialName: meta.name, kind: meta.kind, targetHost: policyEval.extractedHost || rawTarget }
    );
  }

  if (policyEval.requiresHitl) {
    const hitlFailure = await resolveHitlGate(
      conn, meta, policyEval.extractedHost || rawTarget, rawSummary, request, options, startedAt
    );
    if (hitlFailure) return hitlFailure;
  }

  let decryptedPayload: VaultSecretPayload | null = null;
  let secretValues: string[] = [];
  const secretBuffers: Buffer[] = [];
  try {
    const decrypted = decryptVaultCredentialPayload(conn, meta.name, {
      ...options.keyOpts,
      touchLastUsed: true
    });
    decryptedPayload = decrypted.payload;
    const payloadProblem = validateBrokerPayloadSecrets(meta.kind, decryptedPayload);
    if (payloadProblem) {
      const errorMsg = payloadProblem.code === 'VAULT_UNSUPPORTED_KUBECONFIG'
        ? `VAULT_UNSUPPORTED_KUBECONFIG: Credential "${meta.name}" (${meta.kind}) uses unsupported YAML syntax (${payloadProblem.reason || 'invalid scalar'}); refusing execution because broker exact secret extraction requires plain inline scalar fields.`
        : `VAULT_SECRET_TOO_SHORT: Credential "${meta.name}" (${meta.kind}) field "${payloadProblem.field}" is shorter than ${MIN_VAULT_SECRET_LENGTH} characters; refusing execution because broker exact redaction requires at least ${MIN_VAULT_SECRET_LENGTH} characters.`;
      return fail(
        errorMsg,
        { credentialName: meta.name, kind: meta.kind, targetHost: policyEval.extractedHost || rawTarget, decision: 'denied' }
      );
    }
    secretValues = extractPayloadSecrets(meta.kind, decryptedPayload);
    for (const s of secretValues) {
      secretBuffers.push(Buffer.from(s, 'utf8'));
    }

    const maxTimeoutMs = policyEval.maxTtlSeconds * 1000;
    const requestedMs = typeof request.timeoutMs === 'number' && request.timeoutMs > 0
      ? request.timeoutMs
      : DEFAULT_TIMEOUT_MS;
    const effectiveTimeoutMs = Math.min(requestedMs, maxTimeoutMs);

    const execRes = await executeVaultInjection(meta, decryptedPayload, request, {
      timeoutMs: effectiveTimeoutMs,
      baseEnv: options.baseEnv,
      spawnRunner: options.spawnRunner,
      fetchImpl: options.fetchImpl,
      dnsLookup: options.dnsLookup,
      platform: options.platform,
      injectMode: options.injectMode
    });

    const scrubbed = scrubFields({
      stdout: execRes.stdout,
      stderr: execRes.stderr,
      commandSummary: rawSummary,
      errorSummary: execRes.exitCode === 0 ? '' : (execRes.stderr || `Exited with code ${execRes.exitCode}`)
    }, secretValues);

    const auditId = writeAudit(conn, {
      credentialName: meta.name,
      kind: meta.kind,
      toolName,
      targetHost: policyEval.extractedHost || rawTarget,
      commandSummary: scrubbed.commandSummary,
      request,
      decision: 'allowed',
      exitCode: execRes.exitCode,
      redactionHits: scrubbed.hits,
      errorSummary: scrubbed.errorSummary
    });

    return {
      ok: execRes.exitCode === 0,
      decision: 'allowed',
      exitCode: execRes.exitCode,
      stdout: scrubbed.stdout,
      stderr: scrubbed.stderr,
      redactionHits: scrubbed.hits,
      durationMs: Math.max(0, Date.now() - startedAt),
      auditId,
      ...(execRes.exitCode === 0 ? {} : { error: scrubbed.errorSummary || `Tool exited with code ${execRes.exitCode}` })
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const decision: VaultAuditDecision = /VAULT_LOCKED|VAULT_SSRF|VAULT_HOST_NOT_ALLOWED|VAULT_INVALID_HTTP_/i.test(rawMsg)
      ? 'denied'
      : 'error';
    const scrubbed = scrubFields({
      stdout: '',
      stderr: '',
      commandSummary: rawSummary,
      errorSummary: rawMsg
    }, secretValues);
    const auditId = writeAudit(conn, {
      credentialName: meta.name,
      kind: meta.kind,
      toolName,
      targetHost: policyEval.extractedHost || rawTarget,
      commandSummary: scrubbed.commandSummary,
      request,
      decision,
      exitCode: null,
      redactionHits: scrubbed.hits,
      errorSummary: scrubbed.errorSummary
    });
    return {
      ok: false,
      decision,
      exitCode: null,
      stdout: '',
      stderr: '',
      redactionHits: scrubbed.hits,
      durationMs: Math.max(0, Date.now() - startedAt),
      auditId,
      error: scrubbed.errorSummary
    };
  } finally {
    zeroBuffers(...secretBuffers);
    if (decryptedPayload) {
      clearPayloadStrings(decryptedPayload);
    }
  }
}
