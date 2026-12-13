/**
 * Vault Broker Policy Engine & Anti-Exfiltration Flag Validator.
 *
 * Evaluates credential expiry, tool allowlists, host allowlists (exact/CIDR/wildcard),
 * per-tool dangerous flag/subcommand restrictions, shared command guardrails,
 * and HITL policy rules BEFORE any secret material is decrypted.
 */

'use strict';

import type {
  VaultCredentialKind,
  VaultCredentialMeta,
  VaultPolicyRule,
  VaultRunRequest
} from '@konoha/contracts';
import { checkCommandGuardrails, parseStrictIso8601Ms } from '@konoha/primitives';
import { extractTargetHost, isCloudMetadataTarget, isHostAllowed } from './ssrf.js';
import { checkCurlArgs, extractCurlUrlEntries } from './policy_curl.js';
import {
  checkAwsArgs,
  checkGenericSecretArgs,
  checkGhArgs,
  checkKubeArgs,
  checkSqlClientArgs,
  checkSshArgs,
  checkTerraformArgs,
  collectSshPositionalArgs,
  extractSqlHostsFromArgs,
  parseRemoteSpecHost
} from './policy_tools.js';

export { extractCurlUrlEntries };

export type VaultPolicyRequest = VaultRunRequest & { target?: string };

export interface VaultPolicyOptions {
  now?: Date;
  allowPortForward?: boolean;
}

export interface VaultPolicyDecision {
  allowed: boolean;
  code?: string;
  reason?: string;
  requiresHitl: boolean;
  matchedPolicy: VaultPolicyRule | null;
  maxTtlSeconds: number;
  extractedHost: string;
}

const DEFAULT_TOOLS_BY_KIND: Record<VaultCredentialKind, readonly string[]> = {
  ssh_key: ['ssh', 'scp', 'sftp', 'rsync'],
  kubeconfig: ['kubectl', 'helm'],
  ak_sk: ['aws', 'terraform', 's3'],
  token: ['http', 'curl', 'gh'],
  api_key: ['http', 'curl', 'gh'],
  username_password: ['ssh', 'http', 'curl', 'psql', 'mysql'],
  secret: ['docker', 'custom']
};

const HOST_REQUIRED_TOOLS = new Set<string>(['ssh', 'scp', 'sftp', 'rsync', 'http', 'curl', 'psql', 'mysql']);

/** Safe iterative wildcard matcher (`*` and `?`), O(N*M) worst-case with zero ReDoS risk. */
export function globMatchesSafe(pattern: string, text: string): boolean {
  const p = pattern.trim().toLowerCase();
  const s = text.trim().toLowerCase();
  if (!p || p === '*') return true;
  let pi = 0;
  let si = 0;
  let starIdx = -1;
  let matchIdx = 0;
  while (si < s.length) {
    if (pi < p.length && (p[pi] === '?' || p[pi] === s[si])) {
      pi += 1;
      si += 1;
      continue;
    }
    if (pi < p.length && p[pi] === '*') {
      starIdx = pi;
      matchIdx = si;
      pi += 1;
      continue;
    }
    if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx += 1;
      si = matchIdx;
      continue;
    }
    return false;
  }
  while (pi < p.length && p[pi] === '*') {
    pi += 1;
  }
  return pi === p.length;
}

function deny(
  code: string,
  reason: string,
  extractedHost = ''
): VaultPolicyDecision {
  return {
    allowed: false,
    code,
    reason,
    requiresHitl: false,
    matchedPolicy: null,
    maxTtlSeconds: 300,
    extractedHost
  };
}

function validateDangerousToolArgs(
  kind: VaultCredentialKind,
  tool: string,
  args: readonly string[],
  allowedHosts: readonly string[],
  expectedTargetHost: string,
  allowPortForward: boolean,
  cwd?: string
): string | null {
  if (tool === 'ssh' || tool === 'scp' || tool === 'sftp' || tool === 'rsync') {
    return checkSshArgs(tool, args, allowedHosts, expectedTargetHost, allowPortForward);
  }
  if (tool === 'kubectl' || tool === 'helm') {
    return checkKubeArgs(tool, args);
  }
  if (tool === 'aws' || tool === 's3') {
    return checkAwsArgs(args, allowedHosts);
  }
  if (tool === 'terraform') {
    return checkTerraformArgs(args, cwd);
  }
  if (tool === 'curl') {
    return checkCurlArgs(args, allowedHosts, expectedTargetHost);
  }
  if (tool === 'gh') {
    return checkGhArgs(args, allowedHosts, expectedTargetHost);
  }
  if (tool === 'psql' || tool === 'mysql') {
    return checkSqlClientArgs(tool, args, allowedHosts, expectedTargetHost);
  }
  if (kind === 'secret' || tool === 'custom') {
    return checkGenericSecretArgs(args);
  }
  return null;
}

function resolveCandidateTarget(
  meta: VaultCredentialMeta,
  tool: string,
  request: VaultPolicyRequest
): string {
  const explicit = (request.targetHost || request.target || '').trim();
  if (explicit) return explicit;
  if (tool === 'http' && meta.metadata.baseUrl) {
    return meta.metadata.baseUrl;
  }
  const args = request.args || [];
  if (tool === 'curl') {
    const urls = extractCurlUrlEntries(args);
    if (urls.length > 0) return urls[0].normalized;
  }
  if (tool === 'ssh' || tool === 'scp' || tool === 'sftp' || tool === 'rsync') {
    const positional = collectSshPositionalArgs(tool, args);
    for (let idx = 0; idx < positional.length; idx += 1) {
      const host = parseRemoteSpecHost(positional[idx], tool, idx);
      if (host) return host;
    }
  }
  if (tool === 'gh') {
    for (let i = 0; i < args.length; i += 1) {
      const tok = args[i].trim();
      const lower = tok.toLowerCase();
      if (lower === '--hostname' && args[i + 1]) return args[i + 1].trim();
      if (lower.startsWith('--hostname=')) return tok.slice('--hostname='.length).trim();
      if (/^https?:\/\//i.test(tok)) return tok;
    }
  }
  if (tool === 'psql' || tool === 'mysql') {
    const hosts = extractSqlHostsFromArgs(args);
    if (hosts.length > 0 && hosts[0]) return hosts[0];
  }
  return '';
}

function matchPolicyRule(
  policies: readonly VaultPolicyRule[],
  tool: string,
  commandText: string,
  args: readonly string[]
): VaultPolicyRule | null {
  const argsText = args.join(' ').trim();
  const firstArg = (args[0] || '').trim().toLowerCase();
  for (const rule of policies) {
    const ruleTool = rule.toolName.trim().toLowerCase();
    if (ruleTool !== '*' && ruleTool !== tool) continue;
    const pat = (rule.commandPattern || '*').trim();
    if (globMatchesSafe(pat, commandText)) return rule;
    if (argsText && globMatchesSafe(pat, argsText)) return rule;
    if (tool === 'custom' && firstArg && !pat.includes('*') && !pat.includes('?') && pat.toLowerCase() === firstArg) {
      return rule;
    }
  }
  return null;
}

function isExplicitCustomPolicyMatch(rule: VaultPolicyRule | null, args: readonly string[]): boolean {
  if (!rule || rule.requireHitl) return false;
  if (rule.toolName.trim().toLowerCase() !== 'custom') return false;
  const firstArg = (args[0] || '').trim().toLowerCase();
  if (!firstArg) return false;
  const pat = (rule.commandPattern || '').trim();
  if (!pat || pat.includes('*') || pat.includes('?')) return false;
  const patLower = pat.toLowerCase();
  const argsLower = args.map((a) => a.trim()).join(' ').toLowerCase();
  return (
    patLower === firstArg ||
    patLower === `custom ${firstArg}` ||
    (patLower.startsWith(`${firstArg} `) && patLower === argsLower) ||
    (patLower.startsWith(`custom ${firstArg} `) && patLower === `custom ${argsLower}`)
  );
}

function isExplicitReadOnlyTerraformPolicy(rule: VaultPolicyRule | null, args: readonly string[]): boolean {
  if (!rule || rule.requireHitl) return false;
  if (rule.toolName.trim().toLowerCase() !== 'terraform') return false;
  const pat = (rule.commandPattern || '').trim().toLowerCase();
  if (!pat || pat.includes('*') || pat.includes('?')) return false;
  const firstNonFlag = args.map((a) => a.trim().toLowerCase()).find((a) => a && !a.startsWith('-')) || '';
  if (!['version', 'fmt', 'validate'].includes(firstNonFlag)) return false;
  return pat === firstNonFlag || pat === `terraform ${firstNonFlag}`;
}

/**
 * Evaluate all pre-decryption authorization checks for a vault broker request.
 */
export function evaluateVaultPolicy(
  meta: VaultCredentialMeta,
  policies: readonly VaultPolicyRule[],
  request: VaultPolicyRequest,
  options: VaultPolicyOptions = {}
): VaultPolicyDecision {
  const now = options.now ?? new Date();
  if (meta.expiresAt !== null && meta.expiresAt !== undefined && meta.expiresAt !== '') {
    const expiryMs = parseStrictIso8601Ms(meta.expiresAt);
    if (expiryMs === null || Number.isNaN(expiryMs)) {
      return deny(
        'VAULT_CREDENTIAL_INVALID_EXPIRY',
        `Credential "${meta.name}" has invalid expiresAt timestamp "${String(meta.expiresAt)}"; failing closed.`
      );
    }
    if (expiryMs <= now.getTime()) {
      return deny('VAULT_CREDENTIAL_EXPIRED', `Credential "${meta.name}" expired at ${meta.expiresAt}.`);
    }
  }

  const tool = (request.tool || '').trim().toLowerCase();
  if (!tool) {
    return deny('VAULT_TOOL_REQUIRED', 'Broker request must specify a non-empty tool.');
  }
  const allowedTools = meta.allowedTools.length > 0
    ? meta.allowedTools.map((t) => t.trim().toLowerCase())
    : [...DEFAULT_TOOLS_BY_KIND[meta.kind]];
  if (!allowedTools.includes('*') && !allowedTools.includes(tool)) {
    return deny('VAULT_TOOL_NOT_ALLOWED', `Tool "${tool}" is not allowed for credential "${meta.name}".`);
  }

  const explicitTarget = (request.targetHost || request.target || '').trim();
  const expectedTargetHost = explicitTarget ? extractTargetHost(explicitTarget) : '';
  const rawTarget = resolveCandidateTarget(meta, tool, request);
  const extractedHost = rawTarget ? extractTargetHost(rawTarget) : '';
  if (extractedHost && isCloudMetadataTarget(extractedHost)) {
    return deny('VAULT_SSRF_METADATA_BLOCKED', `Cloud metadata host "${extractedHost}" is unconditionally blocked.`, extractedHost);
  }
  if (HOST_REQUIRED_TOOLS.has(tool)) {
    if (!extractedHost) {
      return deny('VAULT_TARGET_HOST_REQUIRED', `Tool "${tool}" requires an explicit target host.`);
    }
    if (meta.allowedHosts.length === 0) {
      return deny('VAULT_ALLOWED_HOSTS_EMPTY', `Credential "${meta.name}" has no allowedHosts configured for "${tool}".`, extractedHost);
    }
  }
  if (meta.allowedHosts.length > 0 && extractedHost && !isHostAllowed(extractedHost, meta.allowedHosts)) {
    return deny('VAULT_HOST_NOT_ALLOWED', `Target host "${extractedHost}" is not allowed for credential "${meta.name}".`, extractedHost);
  }

  const args = Array.isArray(request.args) ? request.args.map((a) => String(a)) : [];
  const flagError = validateDangerousToolArgs(
    meta.kind,
    tool,
    args,
    meta.allowedHosts,
    expectedTargetHost,
    Boolean(options.allowPortForward),
    request.cwd
  );
  if (flagError) {
    return deny('VAULT_DANGEROUS_ARG_BLOCKED', flagError, extractedHost);
  }

  const commandText = [tool, ...args].join(' ').trim();
  if (tool !== 'http' && commandText) {
    const grViolation = checkCommandGuardrails(commandText);
    if (grViolation) {
      return deny('VAULT_GUARDRAIL_BLOCKED', grViolation.reason, extractedHost);
    }
  }

  const matchedPolicy = matchPolicyRule(policies, tool, commandText, args);
  const maxTtlSeconds = matchedPolicy && matchedPolicy.maxTtlSeconds > 0
    ? matchedPolicy.maxTtlSeconds
    : 300;
  const requiresHitl =
    meta.approvalMode === 'always_ask' ||
    Boolean(matchedPolicy && matchedPolicy.requireHitl) ||
    (meta.approvalMode === 'policy' && !matchedPolicy) ||
    (tool === 'custom' && !isExplicitCustomPolicyMatch(matchedPolicy, args)) ||
    (tool === 'terraform' && !isExplicitReadOnlyTerraformPolicy(matchedPolicy, args));

  return {
    allowed: true,
    requiresHitl,
    matchedPolicy,
    maxTtlSeconds,
    extractedHost
  };
}
