/**
 * Agent-safe MCP tools for the Konoha Zero-Leakage Credential Vault (`vault_list`, `vault_run`).
 *
 * Security invariant:
 *   - `vault_list` returns strictly non-secret metadata only (ZERO secret fields / ZERO `payload_enc`).
 *   - `vault_run` delegates all execution through `@konoha/domain/vault` (`runVaultBroker`) with
 *     pre-decryption policy evaluation, SSRF guards, allowlisted child env, two-way secret
 *     scrubbing, and optional live Web HITL approval.
 *   - There is intentionally NO MCP tool to read, reveal, or export plaintext credentials.
 */

'use strict';

import type { VaultCredentialKind, VaultCredentialMeta, VaultRunRequest } from '@konoha/contracts';
import { applyVaultSchema, dbFacade, getVaultKeyStatus, listVaultCredentialsMeta } from '@konoha/kernel';
import type { VaultStoreConnection, VaultStoreKeyOptions } from '@konoha/kernel';
import { runVaultBroker } from '@konoha/domain/vault';
import type { VaultBrokerOptions, VaultHitlApprover } from '@konoha/domain/vault';
import { http as httpAdapters } from '@konoha/adapters';

const VALID_KINDS = new Set<VaultCredentialKind>([
  'ak_sk', 'ssh_key', 'token', 'api_key', 'username_password', 'kubeconfig', 'secret'
]);

const VALID_HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);

export interface VaultToolDeps {
  conn?: VaultStoreConnection | null;
  keyOpts?: VaultStoreKeyOptions;
  brokerOptions?: VaultBrokerOptions;
  hitlApprover?: VaultHitlApprover;
  useLiveHitlQueue?: boolean;
}

export interface VaultListResponse {
  ok: boolean;
  locked: boolean;
  mode: string;
  credentials: VaultCredentialMeta[];
  error?: string;
}

export interface VaultRunToolResponse {
  ok: boolean;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  redaction_hits: number;
  hitl_required?: boolean;
  hitl_id?: string;
  error?: string;
}

function toStringRecord(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Return non-secret metadata for stored vault credentials (never includes secret payloads). */
export function handleVaultList(
  rawArgs: Record<string, unknown> = {},
  deps: VaultToolDeps = {}
): VaultListResponse {
  const status = getVaultKeyStatus(deps.keyOpts);
  const rawKind = typeof rawArgs.kind === 'string' ? rawArgs.kind.trim() : '';
  const host = typeof rawArgs.host === 'string' ? rawArgs.host.trim() : '';
  if (rawKind && !VALID_KINDS.has(rawKind as VaultCredentialKind)) {
    return {
      ok: false,
      locked: status.locked,
      mode: status.mode,
      credentials: [],
      error: `Invalid vault credential kind filter: "${rawKind}".`
    };
  }
  const filter: { kind?: VaultCredentialKind; host?: string } = {};
  if (rawKind) filter.kind = rawKind as VaultCredentialKind;
  if (host) filter.host = host;
  const ownedConn = deps.conn ? null : dbFacade.getConnection(deps.keyOpts?.dbPath || null, false);
  const conn = deps.conn ?? ownedConn!;
  try {
    applyVaultSchema(conn);
    const credentials = listVaultCredentialsMeta(conn, filter);
    return {
      ok: true,
      locked: status.locked,
      mode: status.mode,
      credentials
    };
  } finally {
    if (ownedConn) ownedConn.close();
  }
}

function buildBrokerRequest(rawArgs: Record<string, unknown>): VaultRunRequest & { target?: string } {
  const credentialName = typeof rawArgs.credential === 'string'
    ? rawArgs.credential.trim()
    : (typeof rawArgs.credentialName === 'string' ? rawArgs.credentialName.trim() : '');
  const tool = typeof rawArgs.tool === 'string' ? rawArgs.tool.trim() : '';
  const target = typeof rawArgs.target === 'string' ? rawArgs.target.trim() : undefined;
  const args = Array.isArray(rawArgs.args) ? rawArgs.args.map(String) : undefined;
  const rawMethod = typeof rawArgs.method === 'string' ? rawArgs.method.trim().toUpperCase() : '';
  const httpMethod = VALID_HTTP_METHODS.has(rawMethod)
    ? rawMethod as VaultRunRequest['httpMethod']
    : undefined;
  const timeoutMs = typeof rawArgs.timeout_ms === 'number' && Number.isFinite(rawArgs.timeout_ms)
    ? rawArgs.timeout_ms
    : undefined;

  return {
    credentialName,
    tool,
    ...(target ? { target, targetHost: target } : {}),
    ...(args ? { args } : {}),
    ...(httpMethod ? { httpMethod } : {}),
    ...(typeof rawArgs.path === 'string' ? { httpPath: rawArgs.path } : {}),
    ...(toStringRecord(rawArgs.headers) ? { httpHeaders: toStringRecord(rawArgs.headers) } : {}),
    ...(typeof rawArgs.body === 'string' ? { httpBody: rawArgs.body } : {}),
    ...(timeoutMs ? { timeoutMs } : {}),
    ...(typeof rawArgs.cwd === 'string' ? { cwd: rawArgs.cwd } : {}),
    ...(typeof rawArgs.stdin === 'string' ? { stdin: rawArgs.stdin } : {}),
    ...(toStringRecord(rawArgs.env_overrides) ? { envOverrides: toStringRecord(rawArgs.env_overrides) } : {}),
    ...(typeof rawArgs.agent === 'string' ? { actorAgent: rawArgs.agent } : {}),
    ...(typeof rawArgs.client === 'string' ? { actorClient: rawArgs.client } : {}),
    ...(typeof rawArgs.session_id === 'string' ? { sessionId: rawArgs.session_id } : {})
  };
}

/** Execute a brokered tool command using a stored credential without exposing secret material. */
export async function handleVaultRun(
  rawArgs: Record<string, unknown> = {},
  deps: VaultToolDeps = {}
): Promise<VaultRunToolResponse> {
  const request = buildBrokerRequest(rawArgs);
  if (!request.credentialName) {
    return {
      ok: false,
      exit_code: null,
      stdout: '',
      stderr: '',
      redaction_hits: 0,
      error: 'Missing required argument: credential'
    };
  }
  if (!request.tool) {
    return {
      ok: false,
      exit_code: null,
      stdout: '',
      stderr: '',
      redaction_hits: 0,
      error: 'Missing required argument: tool'
    };
  }

  let capturedHitlId = '';
  const hitlQueue = httpAdapters.web.controllers.vaultHitlQueue;
  const liveQueueEnabled = deps.useLiveHitlQueue ?? hitlQueue.hasVaultHitlBroadcaster();
  const hitlApprover: VaultHitlApprover | undefined = deps.hitlApprover
    || deps.brokerOptions?.hitlApprover
    || (liveQueueEnabled
      ? async (ctx) => {
          const pending = hitlQueue.createPendingVaultHitl(ctx);
          capturedHitlId = pending.id;
          return await pending.promise;
        }
      : undefined);

  const injectMode = rawArgs.inject_mode === 'stdin' || rawArgs.inject_mode === 'env'
    ? rawArgs.inject_mode
    : deps.brokerOptions?.injectMode;

  const ownedConn = deps.conn ? null : dbFacade.getConnection(deps.keyOpts?.dbPath || null, false);
  const conn = deps.conn ?? ownedConn!;
  let brokerRes: Awaited<ReturnType<typeof runVaultBroker>>;
  try {
    applyVaultSchema(conn);
    brokerRes = await runVaultBroker(conn, request, {
      ...deps.brokerOptions,
      ...(deps.keyOpts ? { keyOpts: deps.keyOpts } : {}),
      ...(hitlApprover ? { hitlApprover } : {}),
      ...(injectMode ? { injectMode } : {})
    });
  } finally {
    if (ownedConn) ownedConn.close();
  }

  return {
    ok: brokerRes.ok,
    exit_code: brokerRes.exitCode,
    stdout: brokerRes.stdout,
    stderr: brokerRes.stderr,
    redaction_hits: brokerRes.redactionHits,
    ...(brokerRes.requiresHitl ? { hitl_required: true } : {}),
    ...(capturedHitlId ? { hitl_id: capturedHitlId } : {}),
    ...(brokerRes.error ? { error: brokerRes.error } : {})
  };
}
