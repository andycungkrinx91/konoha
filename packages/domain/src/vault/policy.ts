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
import { checkCommandGuardrails } from '@konoha/primitives';
import {
  extractTargetHost,
  isCloudMetadataTarget,
  isHostAllowed
} from './ssrf.js';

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

const HOST_REQUIRED_TOOLS = new Set<string>(['ssh', 'scp', 'sftp', 'rsync', 'http', 'curl']);

const SSH_BLOCKED_OPTIONS = [
  'proxycommand',
  'localcommand',
  'remotecommand',
  'permitlocalcommand',
  'identityfile',
  'userknownhostsfile',
  'proxyjump',
  'controlpath',
  'controlmaster',
  'controlpersist',
  'forwardagent'
];

const SSH_FORWARD_OPTIONS = [
  'localforward',
  'remoteforward',
  'dynamicforward',
  'tunnel'
];

const FORBIDDEN_SECRET_REFLECTION_BINS = new Set<string>([
  'env', 'printenv', 'set', 'export', 'declare', 'typeset', 'echo', 'printf',
  'sh', 'bash', 'zsh', 'dash', 'ksh', 'csh', 'tcsh', 'fish',
  'cmd', 'cmd.exe', 'powershell', 'pwsh',
  'python', 'python3', 'node', 'nodejs', 'bun', 'deno', 'perl', 'ruby', 'php'
]);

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

function checkSshOptionValue(val: string, allowPortForward: boolean): string | null {
  const lower = val.trim().replace(/^=+/, '').trim().toLowerCase();
  const blockedList = allowPortForward
    ? SSH_BLOCKED_OPTIONS
    : [...SSH_BLOCKED_OPTIONS, ...SSH_FORWARD_OPTIONS];
  for (const blocked of blockedList) {
    if (lower.startsWith(`${blocked}=`) || lower.startsWith(`${blocked} `) || lower === blocked) {
      return `SSH option "${blocked}" is forbidden by vault anti-exfiltration policy.`;
    }
  }
  return null;
}

function checkSshArgs(tool: string, args: readonly string[], allowPortForward: boolean): string | null {
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    const lower = tok.toLowerCase();
    if (tool === 'rsync') {
      if (tok === '-e' || tok.startsWith('-e') || lower === '--rsh' || lower.startsWith('--rsh=')) {
        return 'Custom rsync remote shell (-e / --rsh) is forbidden by vault policy.';
      }
      if (lower === '--rsync-path' || lower.startsWith('--rsync-path=')) {
        return 'Custom --rsync-path is forbidden by vault policy.';
      }
    }
    if ((tool === 'scp' || tool === 'sftp') && (tok === '-S' || tok.startsWith('-S'))) {
      return `${tool} custom program (-S) is forbidden by vault policy.`;
    }
    if (tok === '-o') {
      const next = args[i + 1] || '';
      const err = checkSshOptionValue(next, allowPortForward);
      if (err) return err;
      i += 1;
      continue;
    }
    if (tok.startsWith('-o') && tok.length > 2) {
      const err = checkSshOptionValue(tok.slice(2), allowPortForward);
      if (err) return err;
      continue;
    }
    if (tok.startsWith('-F') || (tool !== 'rsync' && /^-[A-Za-z]*F/.test(tok))) {
      return 'Custom SSH config (-F) is forbidden by vault policy.';
    }
    if (tok.startsWith('-i') || (tool !== 'rsync' && /^-[A-Za-z]*i/.test(tok))) {
      return 'Agent-supplied SSH identity (-i) is forbidden by vault policy.';
    }
    if (tok.startsWith('-E') || (tool !== 'rsync' && /^-[A-Za-z]*E/.test(tok))) {
      return 'SSH debug log file (-E) is forbidden by vault policy.';
    }
    if (tok.startsWith('-W') || (tool !== 'rsync' && /^-[A-Za-z]*W/.test(tok))) {
      return 'SSH stdio forwarding (-W) is forbidden by vault policy.';
    }
    if (tok.startsWith('-J') || (tool !== 'rsync' && /^-[A-Za-z]*J/.test(tok))) {
      return 'SSH ProxyJump (-J) is forbidden by vault policy.';
    }
    if (tool !== 'rsync' && /^-[A-Za-z]*A[A-Za-z]*$/.test(tok)) {
      return 'SSH agent forwarding (-A) is forbidden by vault policy.';
    }
    if (tool !== 'rsync' && /^-[A-Za-z]*v[A-Za-z]*$/.test(tok)) {
      return 'Verbose SSH tracing (-v) is forbidden by vault policy.';
    }
    if (!allowPortForward && (/^-[LRD]$/.test(tok) || /^-[LRD].+/.test(tok))) {
      return `SSH port-forwarding flag (${tok.slice(0, 2)}) is forbidden unless explicitly permitted.`;
    }
  }
  return null;
}

function checkKubeArgs(tool: string, args: readonly string[]): string | null {
  const lowerArgs = args.map((a) => a.trim().toLowerCase());
  const blockedPrefixes = [
    '--raw',
    '--kubeconfig',
    '--token',
    '--client-key',
    '--client-certificate',
    '--password',
    '--username'
  ];
  for (let i = 0; i < lowerArgs.length; i += 1) {
    const a = lowerArgs[i];
    for (const prefix of blockedPrefixes) {
      if (a === prefix || a.startsWith(`${prefix}=`)) {
        return `kubectl/helm ${prefix} flag is forbidden by vault anti-exfiltration policy.`;
      }
    }
    const vMatch = /^(?:--?v=?(\d+))$/.exec(a);
    if (vMatch && Number(vMatch[1]) >= 6) {
      return `kubectl/helm high verbosity (${a}) is forbidden by vault anti-exfiltration policy.`;
    }
    if ((a === '-v' || a === '--v') && Number(lowerArgs[i + 1] || '0') >= 6) {
      return 'kubectl/helm high verbosity (-v >= 6) is forbidden by vault anti-exfiltration policy.';
    }
  }
  const nonFlags = lowerArgs.filter((a) => a && !a.startsWith('-'));
  for (let i = 0; i < nonFlags.length; i += 1) {
    const cur = nonFlags[i];
    const next = nonFlags[i + 1] || '';
    if (cur === 'config' && next === 'view') {
      return 'kubectl config view is forbidden by vault anti-exfiltration policy.';
    }
    if (cur === 'proxy' || cur === 'port-forward') {
      return `kubectl ${cur} is forbidden by vault anti-exfiltration policy.`;
    }
    if (tool === 'helm' && cur === 'get' && ['values', 'all', 'manifest', 'hooks'].includes(next)) {
      return `helm get ${next} is forbidden by vault anti-exfiltration policy.`;
    }
    if (cur === 'get' || cur === 'describe') {
      const rest = nonFlags.slice(i + 1);
      const secretArg = rest.find((tok) => /(?:^|,)(?:secret|secrets|sec)(?:$|\/|,|\.)/.test(tok));
      if (secretArg) {
        return `kubectl ${cur} ${secretArg} is forbidden by vault anti-exfiltration policy.`;
      }
    }
  }
  return null;
}

function checkAwsArgs(args: readonly string[], allowedHosts: readonly string[]): string | null {
  const lowerArgs = args.map((a) => a.trim().toLowerCase());
  for (let i = 0; i < args.length; i += 1) {
    const raw = args[i].trim();
    const lower = lowerArgs[i];
    if (lower === '--debug') {
      return 'aws --debug is forbidden by vault anti-exfiltration policy.';
    }
    if (lower === '--profile' || lower.startsWith('--profile=')) {
      return 'aws --profile is forbidden by vault anti-exfiltration policy.';
    }
    if (lower === '--endpoint-url' || lower.startsWith('--endpoint-url=')) {
      const endpointVal = lower.startsWith('--endpoint-url=')
        ? raw.slice('--endpoint-url='.length).trim()
        : (args[i + 1] || '').trim();
      if (!/^https?:\/\//i.test(endpointVal)) {
        return 'aws --endpoint-url must use http:// or https:// scheme.';
      }
      const endpointHost = extractTargetHost(endpointVal);
      if (!endpointHost || isCloudMetadataTarget(endpointHost)) {
        return `aws --endpoint-url cloud metadata host "${endpointHost}" is unconditionally blocked.`;
      }
      if (allowedHosts.length > 0 && !isHostAllowed(endpointHost, allowedHosts)) {
        return `aws --endpoint-url host "${endpointHost}" is not allowed by credential allowedHosts.`;
      }
    }
  }
  const nonFlags = lowerArgs.filter((a) => a && !a.startsWith('-'));
  for (let i = 0; i < nonFlags.length; i += 1) {
    if (nonFlags[i] === 'configure') {
      const sub = nonFlags[i + 1] || '';
      if (sub === 'get' || sub === 'export-credentials' || sub === 'list' || sub === 'set') {
        return `aws configure ${sub} is forbidden by vault anti-exfiltration policy.`;
      }
    }
  }
  return null;
}

function checkSqlClientArgs(tool: string, args: readonly string[]): string | null {
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i].trim();
    const lower = tok.toLowerCase();
    if (tool === 'psql') {
      if (
        tok === '-f' || tok.startsWith('-f') || lower === '--file' || lower.startsWith('--file=') ||
        tok === '-o' || tok.startsWith('-o') || lower === '--output' || lower.startsWith('--output=') ||
        tok === '-L' || tok.startsWith('-L') || lower === '--log-file' || lower.startsWith('--log-file=')
      ) {
        return `psql file flag "${tok}" is forbidden by vault anti-exfiltration policy.`;
      }
      if (/\\[!ioqg]|\\(?:ir|setenv|getenv)\b|\\copy\b[\s\S]*\bprogram\b/i.test(tok)) {
        return 'psql shell-escape or local file meta-command is forbidden by vault anti-exfiltration policy.';
      }
    } else if (tool === 'mysql') {
      if (
        lower === '--defaults-file' || lower.startsWith('--defaults-file=') ||
        lower === '--defaults-extra-file' || lower.startsWith('--defaults-extra-file=') ||
        lower === '--init-command' || lower.startsWith('--init-command=') ||
        lower === '--tee' || lower.startsWith('--tee=')
      ) {
        return `mysql flag "${tok}" is forbidden by vault anti-exfiltration policy.`;
      }
      if (/\\!|\\\.\s|(?:^|[;\n])\s*(?:system|source)\b|load\s+data\s+local\s+infile|into\s+(?:out|dump)file/i.test(tok)) {
        return 'mysql shell-escape or local file statement is forbidden by vault anti-exfiltration policy.';
      }
    }
  }
  return null;
}

function checkCurlHeaderForbidden(headerValue: string): boolean {
  const hdr = headerValue.trim().toLowerCase();
  return /^(?:authorization|proxy-authorization|x-api-key|cookie)\s*:/.test(hdr);
}

function checkCurlUrlAllowed(rawUrl: string, allowedHosts: readonly string[]): string | null {
  const trimmed = rawUrl.trim();
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(trimmed);
  if (!schemeMatch) return null;
  const scheme = schemeMatch[1].toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') {
    return `Disallowed URL scheme "${scheme}://" in curl is forbidden by vault policy.`;
  }
  const host = extractTargetHost(trimmed);
  if (!host || isCloudMetadataTarget(host)) {
    return `Cloud metadata host "${host}" in curl URL is unconditionally blocked.`;
  }
  if (allowedHosts.length === 0 || !isHostAllowed(host, allowedHosts)) {
    return `Target host "${host}" in curl URL is not allowed by credential allowedHosts.`;
  }
  return null;
}

function checkCurlArgs(args: readonly string[], allowedHosts: readonly string[]): string | null {
  const blockedExact = new Set([
    '-v', '--verbose', '--trace', '--trace-ascii',
    '-D', '--dump-header', '-i', '--include', '-K', '--config',
    '-T', '--upload-file', '-w', '--write-out',
    '-L', '--location', '--location-trusted', '--next', '-:', ':'
  ]);
  const blockedPrefixes = [
    '--trace=', '--trace-ascii=', '--config=', '--dump-header=',
    '--upload-file=', '--write-out='
  ];
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i].trim();
    const lower = tok.toLowerCase();
    if (blockedExact.has(tok) || blockedExact.has(lower)) {
      return `curl flag "${tok}" is forbidden by vault anti-exfiltration policy.`;
    }
    if (blockedPrefixes.some((p) => lower.startsWith(p))) {
      return `curl flag "${tok}" is forbidden by vault anti-exfiltration policy.`;
    }
    if (
      /^-[A-Za-z]*[viDKTLw]/.test(tok) &&
      !tok.startsWith('--') &&
      tok !== '-H' &&
      !tok.startsWith('-H')
    ) {
      return `curl short flag "${tok}" is forbidden by vault anti-exfiltration policy.`;
    }
    if (/^@(?!-).+/.test(tok) || /=@.+/.test(tok) || /^-(?:d|F)@(?!-).+/.test(tok)) {
      return 'Local file reading (@file) in curl is forbidden by vault policy.';
    }
    if (lower === '--url' || lower.startsWith('--url=')) {
      const urlVal = lower.startsWith('--url=') ? tok.slice('--url='.length) : (args[i + 1] || '');
      const urlErr = checkCurlUrlAllowed(urlVal, allowedHosts);
      if (urlErr) return urlErr;
      if (lower === '--url') i += 1;
      continue;
    }
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(tok)) {
      const urlErr = checkCurlUrlAllowed(tok, allowedHosts);
      if (urlErr) return urlErr;
      continue;
    }
    if (tok === '-H' || lower === '--header') {
      if (checkCurlHeaderForbidden(args[i + 1] || '')) {
        return 'Overriding authentication headers via curl -H is forbidden by vault policy.';
      }
      i += 1;
      continue;
    }
    if (tok.startsWith('-H') && tok.length > 2 && checkCurlHeaderForbidden(tok.slice(2))) {
      return 'Overriding authentication headers via curl -H is forbidden by vault policy.';
    }
    if (lower.startsWith('--header=') && checkCurlHeaderForbidden(tok.slice('--header='.length))) {
      return 'Overriding authentication headers via curl --header is forbidden by vault policy.';
    }
  }
  return null;
}

function checkGenericSecretArgs(args: readonly string[]): string | null {
  if (args.length === 0) return null;
  const firstBin = args[0].trim().replace(/^.*[/\\]/, '').toLowerCase();
  if (FORBIDDEN_SECRET_REFLECTION_BINS.has(firstBin)) {
    return `Secret-reflecting command "${firstBin}" is forbidden inside vault_run.`;
  }
  for (const arg of args) {
    const norm = arg.trim().replace(/^.*[/\\]/, '').toLowerCase();
    if (FORBIDDEN_SECRET_REFLECTION_BINS.has(norm)) {
      return `Secret-reflecting argument "${norm}" is forbidden inside vault_run.`;
    }
  }
  return null;
}

function validateDangerousToolArgs(
  kind: VaultCredentialKind,
  tool: string,
  args: readonly string[],
  allowedHosts: readonly string[],
  allowPortForward: boolean
): string | null {
  if (tool === 'ssh' || tool === 'scp' || tool === 'sftp' || tool === 'rsync') {
    return checkSshArgs(tool, args, allowPortForward);
  }
  if (tool === 'kubectl' || tool === 'helm') {
    return checkKubeArgs(tool, args);
  }
  if (tool === 'aws' || tool === 's3') {
    return checkAwsArgs(args, allowedHosts);
  }
  if (tool === 'curl') {
    return checkCurlArgs(args, allowedHosts);
  }
  if (tool === 'psql' || tool === 'mysql') {
    return checkSqlClientArgs(tool, args);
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
    const urlArg = args.find((a) => /^https?:\/\//i.test(a.trim()));
    if (urlArg) return urlArg.trim();
  }
  if (tool === 'ssh' || tool === 'sftp') {
    const hostArg = args.find((a) => a && !a.startsWith('-'));
    if (hostArg) return hostArg.trim();
  }
  return '';
}

function matchPolicyRule(
  policies: readonly VaultPolicyRule[],
  tool: string,
  commandText: string
): VaultPolicyRule | null {
  for (const rule of policies) {
    const ruleTool = rule.toolName.trim().toLowerCase();
    if (ruleTool !== '*' && ruleTool !== tool) continue;
    if (globMatchesSafe(rule.commandPattern || '*', commandText)) {
      return rule;
    }
  }
  return null;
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
  if (meta.expiresAt) {
    const expiryMs = Date.parse(meta.expiresAt);
    if (!Number.isNaN(expiryMs) && expiryMs <= now.getTime()) {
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
    Boolean(options.allowPortForward)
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

  const matchedPolicy = matchPolicyRule(policies, tool, commandText);
  const maxTtlSeconds = matchedPolicy && matchedPolicy.maxTtlSeconds > 0
    ? matchedPolicy.maxTtlSeconds
    : 300;
  const requiresHitl =
    meta.approvalMode === 'always_ask' ||
    Boolean(matchedPolicy && matchedPolicy.requireHitl) ||
    (meta.approvalMode === 'policy' && !matchedPolicy);

  return {
    allowed: true,
    requiresHitl,
    matchedPolicy,
    maxTtlSeconds,
    extractedHost
  };
}
