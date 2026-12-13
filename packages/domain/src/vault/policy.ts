/**
 * Vault Broker Policy Engine & Anti-Exfiltration Flag Validator.
 *
 * Evaluates credential expiry, tool allowlists, host allowlists (exact/CIDR/wildcard),
 * per-tool dangerous flag/subcommand restrictions, shared command guardrails,
 * and HITL policy rules BEFORE any secret material is decrypted.
 */

'use strict';

import * as path from 'node:path';
import type {
  VaultCredentialKind,
  VaultCredentialMeta,
  VaultPolicyRule,
  VaultRunRequest
} from '@konoha/contracts';
import { checkCommandGuardrails, parseStrictIso8601Ms } from '@konoha/primitives';
import {
  checkRawUrlSafety,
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

const HOST_REQUIRED_TOOLS = new Set<string>(['ssh', 'scp', 'sftp', 'rsync', 'http', 'curl', 'psql', 'mysql']);

const SSH_BLOCKED_OPTIONS = new Set<string>([
  'proxycommand',
  'localcommand',
  'remotecommand',
  'permitlocalcommand',
  'identityfile',
  'userknownhostsfile',
  'globalknownhostsfile',
  'proxyjump',
  'controlpath',
  'controlmaster',
  'controlpersist',
  'forwardagent',
  'hostname',
  'knownhostscommand',
  'include',
  'pkcs11provider',
  'securitykeyprovider',
  'identityagent',
  'loglevel',
  'sendenv',
  'setenv',
  'stricthostkeychecking',
  'verifyhostkeydns',
  'canonicalizehostname',
  'match'
]);

const SSH_FORWARD_OPTIONS = new Set<string>([
  'localforward',
  'remoteforward',
  'dynamicforward',
  'tunnel'
]);

const FORBIDDEN_SECRET_REFLECTION_BINS = new Set<string>([
  'env', 'printenv', 'set', 'export', 'declare', 'typeset', 'echo', 'printf',
  'sh', 'zsh', 'dash', 'ksh', 'csh', 'tcsh', 'fish', 'cmd', 'tsx',
  'awk', 'gawk', 'mawk', 'nawk', 'jq', 'envsubst', 'xargs', 'strings', 'rev', 'tr', 'sed',
  'base32', 'base64', 'od', 'xxd', 'hexdump', 'cat', 'head', 'tail', 'busybox',
  'curl', 'wget', 'nc', 'ncat', 'socat', 'strace', 'gdb', 'vim', 'vi'
]);

const FORBIDDEN_SECRET_INTERPRETER_PREFIX_RE = /^(?:python|node|ruby|perl|php|bash|pwsh|powershell|lua|bun|deno)/i;

const SSH_VALUE_FLAGS = new Set<string>([
  '-b', '-B', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J',
  '-L', '-l', '-m', '-O', '-o', '-P', '-p', '-Q', '-R', '-S', '-W', '-w'
]);

const RSYNC_VALUE_FLAGS = new Set<string>([
  '-e', '--rsh', '--rsync-path', '-B', '--block-size', '--bwlimit', '--max-size', '--min-size',
  '--compare-dest', '--copy-dest', '--link-dest', '--backup-dir', '--suffix', '--chmod', '--chown',
  '--out-format', '--log-file', '--log-file-format', '--password-file', '--files-from',
  '--exclude-from', '--include-from', '--exclude', '--include', '--filter', '-f', '--config',
  '--port', '--address', '--sockopts', '--timeout', '--contimeout', '-T', '--temp-dir',
  '--partial-dir', '--iconv', '--usermap', '--groupmap', '--info', '--debug'
]);

const RSYNC_BLOCKED_LONG_FLAGS = [
  '--files-from', '--exclude-from', '--include-from', '--password-file', '--config', '--log-file'
];

const CURL_SAFE_BOOL_SHORT = new Set<string>(['s', 'S', 'f', 'g', 'G', 'I', 'l', 'N', 'q', '0', '1', '2', '4', '6']);
const CURL_SAFE_VALUE_SHORT = new Set<string>(['X', 'H', 'd', 'F', 'A', 'e', 'm', 'r']);
const CURL_BLOCKED_SHORT = new Set<string>(['v', 'i', 'D', 'K', 'T', 'L', 'w', 'x', 'u', 'b', 'o', 'O', 'J', 'c', 'n', 'k', 'E']);

const CURL_SAFE_BOOL_LONG = new Set<string>([
  '--silent', '--show-error', '--fail', '--fail-with-body', '--globoff', '--get', '--head',
  '--no-buffer', '--ipv4', '--ipv6', '--compressed', '--http1.1', '--http2', '--tr-encoding',
  '--raw', '--no-alpn', '--no-npn'
]);

const CURL_SAFE_VALUE_LONG = new Set<string>([
  '--request', '--header', '--data', '--data-raw', '--data-binary', '--data-ascii',
  '--data-urlencode', '--form', '--form-string', '--json', '--user-agent', '--referer',
  '--max-time', '--connect-timeout', '--range', '--url', '--retry', '--retry-delay',
  '--retry-max-time', '--limit-rate', '--expect100-timeout', '--keepalive-time',
  '--speed-limit', '--speed-time'
]);

const CURL_BLOCKED_EXACT = new Set<string>([
  '-v', '--verbose', '--trace', '--trace-ascii', '--trace-config',
  '-D', '--dump-header', '-i', '--include', '-K', '--config',
  '-T', '--upload-file', '-w', '--write-out',
  '-L', '--location', '--location-trusted', '--next', '-:', ':',
  '-x', '--proxy', '--socks4', '--socks4a', '--socks5', '--socks5-hostname', '--preproxy',
  '--resolve', '--connect-to', '--doh-url', '--unix-socket', '--abstract-unix-socket', '--request-target',
  '-u', '--user', '-b', '--cookie', '--oauth2-bearer',
  '-o', '--output', '-O', '--remote-name', '--remote-name-all', '-J', '--remote-header-name',
  '--output-dir', '-c', '--cookie-jar', '--stderr', '--alt-svc', '--hsts', '--etag-save',
  '-n', '--netrc', '--netrc-optional', '--netrc-file',
  '-k', '--insecure', '--cacert', '--capath', '--cert', '--key',
  '--dns-servers', '--interface', '--proto', '--proto-redir', '--proto-default', '--max-redirs',
  '--libcurl', '--ssl-no-revoke', '--doh-insecure', '--proxy-insecure'
]);

const CURL_BLOCKED_PREFIXES = [
  '--trace=', '--trace-ascii=', '--trace-config=', '--config=', '--dump-header=',
  '--upload-file=', '--write-out=', '--proxy=', '--socks4=', '--socks4a=', '--socks5=',
  '--socks5-hostname=', '--preproxy=', '--resolve=', '--connect-to=', '--doh-url=',
  '--unix-socket=', '--abstract-unix-socket=', '--request-target=', '--user=', '--cookie=',
  '--oauth2-bearer=', '--output=', '--output-dir=', '--cookie-jar=', '--stderr=',
  '--alt-svc=', '--hsts=', '--etag-save=', '--netrc-file=', '--cacert=', '--capath=',
  '--cert=', '--key=', '--dns-servers=', '--interface=', '--proto=', '--proto-redir=',
  '--proto-default=', '--max-redirs=', '--libcurl='
];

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
  const cleaned = val.trim().replace(/^=+/, '').trim().replace(/^["']+/, '');
  const keyMatch = /^([a-z0-9]+)/i.exec(cleaned);
  const optKey = keyMatch ? keyMatch[1].toLowerCase() : '';
  if (!optKey) {
    return 'Malformed SSH -o option is forbidden by vault policy.';
  }
  if (SSH_BLOCKED_OPTIONS.has(optKey) || (!allowPortForward && SSH_FORWARD_OPTIONS.has(optKey))) {
    return `SSH option "${optKey}" is forbidden by vault anti-exfiltration policy.`;
  }
  return null;
}

function parseRemoteSpecHost(arg: string, tool: string, positionalIdx: number): string | null {
  const trimmed = arg.trim();
  if (!trimmed) return null;
  if (/^(?:scp|rsync|sftp|ssh):\/\//i.test(trimmed)) {
    return extractTargetHost(trimmed);
  }
  if (!/^[A-Za-z]:(?:[\\/]|$)/.test(trimmed)) {
    const v6Match = /^(?:[^@:/]+@)?\[([^\]]+)\]:/.exec(trimmed);
    if (v6Match) {
      return v6Match[1].toLowerCase();
    }
    const colonMatch = /^(?:[^@:/]+@)?([^@:/]+):/.exec(trimmed);
    if (colonMatch) {
      return colonMatch[1].replace(/\.+$/, '').toLowerCase();
    }
  }
  if (tool === 'sftp' && positionalIdx === 0) {
    return extractTargetHost(trimmed);
  }
  if (tool === 'ssh' && positionalIdx === 0) {
    const lower = trimmed.toLowerCase();
    if (/[@:.]/.test(trimmed) || lower === 'localhost' || isCloudMetadataTarget(lower)) {
      return extractTargetHost(trimmed);
    }
  }
  return null;
}

function collectSshPositionalArgs(tool: string, args: readonly string[]): string[] {
  const positional: string[] = [];
  const valueFlags = tool === 'rsync' ? RSYNC_VALUE_FLAGS : SSH_VALUE_FLAGS;
  let endOfFlags = false;
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (endOfFlags) {
      positional.push(tok);
      continue;
    }
    if (tok === '--') {
      endOfFlags = true;
      continue;
    }
    if (!tok.startsWith('-') || tok === '-') {
      positional.push(tok);
      continue;
    }
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      const flagName = (eq === -1 ? tok : tok.slice(0, eq)).toLowerCase();
      if (eq === -1 && valueFlags.has(flagName)) {
        i += 1;
      }
      continue;
    }
    if (valueFlags.has(tok)) {
      i += 1;
      continue;
    }
  }
  return positional;
}

function checkSshArgs(
  tool: string,
  args: readonly string[],
  allowedHosts: readonly string[],
  expectedTargetHost: string,
  allowPortForward: boolean
): string | null {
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
      for (const blockedLong of RSYNC_BLOCKED_LONG_FLAGS) {
        if (lower === blockedLong || lower.startsWith(`${blockedLong}=`)) {
          return `rsync ${blockedLong} flag is forbidden by vault anti-exfiltration policy.`;
        }
      }
    }
    if ((tool === 'scp' || tool === 'sftp') && (tok === '-S' || tok.startsWith('-S') || /^-[A-Za-z]*S/.test(tok))) {
      return `${tool} custom program (-S) is forbidden by vault policy.`;
    }
    if (tool === 'sftp' && (tok === '-b' || tok.startsWith('-b') || /^-[A-Za-z]*b/.test(tok))) {
      return 'sftp batch file (-b) is forbidden by vault policy.';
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
    if (tool === 'ssh' && !tok.startsWith('--') && /^-[A-Za-z0-9]*[SMI]/.test(tok)) {
      return `ssh control/PKCS11 flag (${tok}) is forbidden by vault policy.`;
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

  const positional = collectSshPositionalArgs(tool, args);
  for (let idx = 0; idx < positional.length; idx += 1) {
    const host = parseRemoteSpecHost(positional[idx], tool, idx);
    if (!host) continue;
    if (isCloudMetadataTarget(host)) {
      return `Cloud metadata target "${host}" in ${tool} args is unconditionally blocked.`;
    }
    if (allowedHosts.length === 0 || !isHostAllowed(host, allowedHosts)) {
      return `Target host "${host}" in ${tool} args is not allowed by credential allowedHosts.`;
    }
    if (expectedTargetHost && host !== expectedTargetHost) {
      return `Remote host "${host}" in ${tool} args does not match targetHost "${expectedTargetHost}".`;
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
    '--username',
    '--server',
    '--insecure-skip-tls-verify',
    '--certificate-authority',
    '--tls-server-name',
    '--kube-apiserver',
    '--kube-insecure-skip-tls-verify',
    '--kube-ca-file',
    '--kube-token',
    '--kube-context',
    '--user',
    '--cluster'
  ];
  for (let i = 0; i < lowerArgs.length; i += 1) {
    const a = lowerArgs[i];
    if (a === '-s' || a.startsWith('-s=') || (a.startsWith('-s') && !a.startsWith('--'))) {
      return 'kubectl/helm -s server override flag is forbidden by vault anti-exfiltration policy.';
    }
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
      const secretArg = rest.find((tok) => /(?:^|,|\/)(?:secret|secrets|sec)(?:$|\/|,|\.)/.test(tok));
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
    if (lower === '--no-verify-ssl') {
      return 'aws --no-verify-ssl is forbidden by vault policy.';
    }
    if (lower === '--ca-bundle' || lower.startsWith('--ca-bundle=')) {
      return 'aws --ca-bundle is forbidden by vault policy.';
    }
    if (/fileb?:\/\//i.test(raw)) {
      return 'Local file:// / fileb:// arguments in aws/s3 are forbidden by vault policy.';
    }
    if (lower === '--endpoint-url' || lower.startsWith('--endpoint-url=')) {
      const endpointVal = lower.startsWith('--endpoint-url=')
        ? raw.slice('--endpoint-url='.length).trim()
        : (args[i + 1] || '').trim();
      const urlCheck = checkRawUrlSafety(endpointVal, allowedHosts);
      if (!urlCheck.ok) {
        return `aws --endpoint-url denied (${urlCheck.code}): ${urlCheck.reason}`;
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

const TERRAFORM_ALLOWED_SUBCOMMANDS = new Set<string>([
  'version', 'fmt', 'validate', 'init', 'plan', 'apply', 'destroy', 'workspace'
]);

function checkTerraformArgs(args: readonly string[], cwd?: string): string | null {
  const workspaceRoot = path.resolve(cwd || process.cwd());
  const nonFlags: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i].trim();
    const lower = tok.toLowerCase();
    if (lower === '-chdir' || lower.startsWith('-chdir=')) {
      const chdirVal = lower.startsWith('-chdir=') ? tok.slice('-chdir='.length).trim() : (args[i + 1] || '').trim();
      if (!chdirVal) {
        return 'terraform -chdir requires a valid relative directory inside the workspace.';
      }
      const segments = chdirVal.split(/[/\\]+/);
      if (segments.includes('..') || path.isAbsolute(chdirVal)) {
        return `terraform -chdir "${chdirVal}" cannot escape the workspace.`;
      }
      const resolved = path.resolve(workspaceRoot, chdirVal);
      const rel = path.relative(workspaceRoot, resolved);
      if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
        return `terraform -chdir "${chdirVal}" escapes workspace root.`;
      }
      if (lower === '-chdir') i += 1;
      continue;
    }
    if (!tok.startsWith('-') && tok) {
      nonFlags.push(lower);
    }
  }
  const sub = nonFlags[0] || '';
  if (!sub || !TERRAFORM_ALLOWED_SUBCOMMANDS.has(sub)) {
    return `terraform subcommand "${sub || '(none)'}" is forbidden by vault anti-exfiltration policy.`;
  }
  return null;
}

function extractSqlHostsFromArgs(args: readonly string[]): string[] {
  const hosts: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i].trim();
    const lower = tok.toLowerCase();
    if (tok === '-h' || lower === '--host') {
      const val = (args[i + 1] || '').trim();
      if (val) hosts.push(extractTargetHost(val));
      i += 1;
      continue;
    }
    if (tok.startsWith('-h') && tok.length > 2) {
      hosts.push(extractTargetHost(tok.slice(2)));
      continue;
    }
    if (lower.startsWith('--host=')) {
      hosts.push(extractTargetHost(tok.slice('--host='.length)));
      continue;
    }
    if (/^(?:postgres(?:ql)?|mysqlx?):\/\//i.test(tok)) {
      hosts.push(extractTargetHost(tok));
      continue;
    }
    const connMatch = /(?:^|\s)host(?:addr)?\s*=\s*([^\s'"]+)/i.exec(tok);
    if (connMatch) {
      hosts.push(extractTargetHost(connMatch[1]));
    }
  }
  return hosts;
}

function checkSqlClientArgs(
  tool: string,
  args: readonly string[],
  allowedHosts: readonly string[],
  expectedTargetHost: string
): string | null {
  for (const h of extractSqlHostsFromArgs(args)) {
    if (!h || isCloudMetadataTarget(h)) {
      return `Cloud metadata host "${h}" in ${tool} args is unconditionally blocked.`;
    }
    if (allowedHosts.length === 0 || !isHostAllowed(h, allowedHosts)) {
      return `Target host "${h}" in ${tool} args is not allowed by credential allowedHosts.`;
    }
    if (expectedTargetHost && h !== expectedTargetHost) {
      return `Database host "${h}" in ${tool} args does not match targetHost "${expectedTargetHost}".`;
    }
  }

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
      if (tok === '-v' || lower === '--set' || lower === '--variable') {
        const next = (args[i + 1] || '').trim();
        if (/^(?:PSQL_)?PAGER\s*=/i.test(next)) {
          return 'psql PAGER / PSQL_PAGER override is forbidden by vault anti-exfiltration policy.';
        }
        i += 1;
        continue;
      }
      if ((tok.startsWith('-v') && tok.length > 2) || lower.startsWith('--set=') || lower.startsWith('--variable=')) {
        const val = tok.startsWith('-v') ? tok.slice(2) : tok.slice(tok.indexOf('=') + 1);
        if (/^(?:PSQL_)?PAGER\s*=/i.test(val.trim())) {
          return 'psql PAGER / PSQL_PAGER override is forbidden by vault anti-exfiltration policy.';
        }
      }
      if (/\\[!ioqgws]|\\(?:ir|setenv|getenv|copy)\b|\\set\s+(?:PSQL_)?PAGER\b/i.test(tok)) {
        return 'psql shell-escape or local file meta-command is forbidden by vault anti-exfiltration policy.';
      }
    } else if (tool === 'mysql') {
      if (
        lower === '--defaults-file' || lower.startsWith('--defaults-file=') ||
        lower === '--defaults-extra-file' || lower.startsWith('--defaults-extra-file=') ||
        lower === '--init-command' || lower.startsWith('--init-command=') ||
        lower === '--tee' || lower.startsWith('--tee=') ||
        lower === '--pager' || lower.startsWith('--pager=') ||
        lower === '--skip-ssl' || lower === '--ssl-mode=disabled' ||
        lower === '--ssl=0' || lower === '--ssl=false'
      ) {
        return `mysql flag "${tok}" is forbidden by vault anti-exfiltration policy.`;
      }
      if (lower === '--ssl-mode' && (args[i + 1] || '').trim().toLowerCase() === 'disabled') {
        return 'mysql --ssl-mode=DISABLED is forbidden by vault anti-exfiltration policy.';
      }
      if (/\\!|\\P(?:\s|$)|\\\.\s|(?:^|[;\n])\s*(?:system|source|pager)\b|load\s+data\s+local\s+infile|into\s+(?:out|dump)file/.test(tok) ||
          /(?:^|[;\n])\s*(?:system|source|pager)\b|load\s+data\s+local\s+infile|into\s+(?:out|dump)file/i.test(tok)) {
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

export interface ParsedCurlUrlEntry {
  raw: string;
  normalized: string;
  argIndex: number;
  kind: 'positional' | 'flag_next' | 'flag_eq';
}

export function extractCurlUrlEntries(args: readonly string[]): ParsedCurlUrlEntry[] {
  const entries: ParsedCurlUrlEntry[] = [];
  let endOfFlags = false;
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i].trim();
    const lower = tok.toLowerCase();
    if (endOfFlags) {
      if (tok) {
        const normalized = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(tok) ? tok : `https://${tok}`;
        entries.push({ raw: tok, normalized, argIndex: i, kind: 'positional' });
      }
      continue;
    }
    if (tok === '--') {
      endOfFlags = true;
      continue;
    }
    if (lower === '--url' && i + 1 < args.length) {
      const val = args[i + 1].trim();
      if (val) {
        const normalized = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(val) ? val : `https://${val}`;
        entries.push({ raw: val, normalized, argIndex: i + 1, kind: 'flag_next' });
      }
      i += 1;
      continue;
    }
    if (lower.startsWith('--url=')) {
      const val = tok.slice('--url='.length).trim();
      if (val) {
        const normalized = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(val) ? val : `https://${val}`;
        entries.push({ raw: val, normalized, argIndex: i, kind: 'flag_eq' });
      }
      continue;
    }
    if (!tok.startsWith('-')) {
      if (tok) {
        const normalized = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(tok) ? tok : `https://${tok}`;
        entries.push({ raw: tok, normalized, argIndex: i, kind: 'positional' });
      }
      continue;
    }
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      const flagName = eq === -1 ? lower : lower.slice(0, eq);
      if (eq === -1 && CURL_SAFE_VALUE_LONG.has(flagName)) {
        i += 1;
      }
      continue;
    }
    // Single-dash short flag(s): scan letters until a value-taking flag consumes rest of token or next arg
    for (let j = 1; j < tok.length; j += 1) {
      const ch = tok[j];
      if (CURL_SAFE_VALUE_SHORT.has(ch)) {
        if (j === tok.length - 1) {
          i += 1;
        }
        break;
      }
    }
  }
  return entries;
}

function checkCurlFlagValue(flagName: string, val: string): string | null {
  const trimmed = val.trim();
  if (flagName === '-H' || flagName === '--header') {
    if (trimmed.startsWith('@')) {
      return 'Local file reading (@file) in curl header is forbidden by vault policy.';
    }
    if (checkCurlHeaderForbidden(trimmed)) {
      return 'Overriding authentication headers via curl -H is forbidden by vault policy.';
    }
    return null;
  }
  if (flagName === '--data-urlencode') {
    if (trimmed.startsWith('@') || /^[^=]+@/.test(trimmed) || /=@/.test(trimmed)) {
      return 'Local file reading (@file) in curl --data-urlencode is forbidden by vault policy.';
    }
    return null;
  }
  if (
    flagName === '-d' || flagName === '--data' || flagName === '--data-raw' ||
    flagName === '--data-binary' || flagName === '--data-ascii' || flagName === '--json'
  ) {
    if (trimmed.startsWith('@')) {
      return 'Local file reading (@file) in curl data flag is forbidden by vault policy.';
    }
    return null;
  }
  if (flagName === '-F' || flagName === '--form' || flagName === '--form-string') {
    if (trimmed.startsWith('@') || /=@/.test(trimmed) || /=</.test(trimmed)) {
      return 'Local file reading (@file or =<) in curl form flag is forbidden by vault policy.';
    }
    return null;
  }
  return null;
}

function checkCurlArgs(
  args: readonly string[],
  allowedHosts: readonly string[],
  expectedTargetHost: string
): string | null {
  let endOfFlags = false;
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i].trim();
    const lower = tok.toLowerCase();
    if (!tok) continue;
    if (endOfFlags) {
      if (tok.startsWith('@')) {
        return 'Local file reading (@file) in curl is forbidden by vault policy.';
      }
      continue;
    }
    if (tok === '--') {
      endOfFlags = true;
      continue;
    }
    if (CURL_BLOCKED_EXACT.has(tok) || CURL_BLOCKED_EXACT.has(lower)) {
      return `curl flag "${tok}" is forbidden by vault anti-exfiltration policy.`;
    }
    if (CURL_BLOCKED_PREFIXES.some((p) => lower.startsWith(p))) {
      return `curl flag "${tok}" is forbidden by vault anti-exfiltration policy.`;
    }
    if (tok.startsWith('@')) {
      return 'Local file reading (@file) in curl is forbidden by vault policy.';
    }
    if (!tok.startsWith('-')) {
      continue;
    }
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      const flagName = eq === -1 ? lower : lower.slice(0, eq);
      if (CURL_SAFE_BOOL_LONG.has(flagName) && eq === -1) {
        continue;
      }
      if (CURL_SAFE_VALUE_LONG.has(flagName)) {
        const val = eq === -1 ? (args[i + 1] ?? '') : tok.slice(eq + 1);
        const valErr = checkCurlFlagValue(flagName, val);
        if (valErr) return valErr;
        if (eq === -1) i += 1;
        continue;
      }
      return `Unsupported or dangerous curl flag "${tok}" is forbidden by vault policy.`;
    }
    // Single-dash short flag(s)
    if (tok.length === 1) continue;
    let consumedNext = false;
    for (let j = 1; j < tok.length; j += 1) {
      const ch = tok[j];
      if (CURL_BLOCKED_SHORT.has(ch)) {
        return `curl short flag "${tok}" (-${ch}) is forbidden by vault anti-exfiltration policy.`;
      }
      if (CURL_SAFE_VALUE_SHORT.has(ch)) {
        const val = j < tok.length - 1 ? tok.slice(j + 1) : (args[i + 1] ?? '');
        const valErr = checkCurlFlagValue(`-${ch}`, val);
        if (valErr) return valErr;
        if (j === tok.length - 1) consumedNext = true;
        break;
      }
      if (!CURL_SAFE_BOOL_SHORT.has(ch)) {
        return `Unsupported or dangerous curl short flag "${tok}" (-${ch}) is forbidden by vault policy.`;
      }
    }
    if (consumedNext) i += 1;
  }

  const urls = extractCurlUrlEntries(args);
  if (urls.length > 1) {
    return 'Multiple URLs in a single curl invocation are forbidden by vault policy.';
  }
  for (const entry of urls) {
    const safety = checkRawUrlSafety(entry.normalized, allowedHosts);
    if (!safety.ok) {
      return `${safety.code}: ${safety.reason}`;
    }
    if (expectedTargetHost && safety.hostname !== expectedTargetHost) {
      return `Target host "${safety.hostname}" in curl URL does not match targetHost "${expectedTargetHost}".`;
    }
  }
  return null;
}

function checkGhArgs(
  args: readonly string[],
  allowedHosts: readonly string[],
  expectedTargetHost: string
): string | null {
  const nonFlags: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i].trim();
    const lower = tok.toLowerCase();
    if (lower === '--input' || lower.startsWith('--input=')) {
      return 'gh --input is forbidden by vault anti-exfiltration policy.';
    }
    if (tok === '-F' || lower === '--field') {
      const val = (args[i + 1] || '').trim();
      if (val.startsWith('@') || /=@/.test(val)) {
        return 'gh -F / --field @file reading is forbidden by vault policy.';
      }
      i += 1;
      continue;
    }
    if ((tok.startsWith('-F') && tok.length > 2 && (tok.slice(2).startsWith('@') || /=@/.test(tok.slice(2)))) ||
        (lower.startsWith('--field=') && (tok.slice('--field='.length).startsWith('@') || /=@/.test(tok.slice('--field='.length))))) {
      return 'gh -F / --field @file reading is forbidden by vault policy.';
    }
    if (tok.startsWith('@') || /=@/.test(tok)) {
      return 'Local @file reading in gh is forbidden by vault policy.';
    }
    if (lower === '--hostname' || lower.startsWith('--hostname=')) {
      const rawHost = lower.startsWith('--hostname=') ? tok.slice('--hostname='.length).trim() : (args[i + 1] || '').trim();
      const host = extractTargetHost(rawHost);
      if (!host || isCloudMetadataTarget(host)) {
        return `Cloud metadata host "${host}" in gh --hostname is unconditionally blocked.`;
      }
      if (allowedHosts.length === 0 || !isHostAllowed(host, allowedHosts)) {
        return `Host "${host}" in gh --hostname is not allowed by credential allowedHosts.`;
      }
      if (expectedTargetHost && host !== expectedTargetHost) {
        return `Host "${host}" in gh --hostname does not match targetHost "${expectedTargetHost}".`;
      }
      if (lower === '--hostname') i += 1;
      continue;
    }
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(tok)) {
      const safety = checkRawUrlSafety(tok, allowedHosts);
      if (!safety.ok) {
        return `${safety.code}: ${safety.reason}`;
      }
      if (expectedTargetHost && safety.hostname !== expectedTargetHost) {
        return `URL host "${safety.hostname}" in gh does not match targetHost "${expectedTargetHost}".`;
      }
    }
    if (!tok.startsWith('-') && tok) {
      nonFlags.push(lower);
    }
  }

  const sub0 = nonFlags[0] || '';
  const sub1 = nonFlags[1] || '';
  if (sub0 === 'config' || sub0 === 'alias' || sub0 === 'extension') {
    return `gh ${sub0} is forbidden by vault anti-exfiltration policy.`;
  }
  if (sub0 === 'auth' && sub1 === 'token') {
    return 'gh auth token is forbidden by vault anti-exfiltration policy.';
  }
  if (sub0 === 'auth' && sub1 === 'status' && args.some((a) => {
    const l = a.trim().toLowerCase();
    return l === '--show-token' || l === '-t' || (/^-[a-z]*t/.test(l) && !l.startsWith('--'));
  })) {
    return 'gh auth status --show-token is forbidden by vault anti-exfiltration policy.';
  }
  return null;
}

function isForbiddenSecretBinary(rawArg: string): string | null {
  const norm = rawArg.trim().replace(/^.*[/\\]/, '').replace(/\.(?:exe|cmd|bat|ps1)$/i, '').toLowerCase();
  if (!norm) return null;
  if (FORBIDDEN_SECRET_REFLECTION_BINS.has(norm) || FORBIDDEN_SECRET_INTERPRETER_PREFIX_RE.test(norm)) {
    return norm;
  }
  return null;
}

function checkGenericSecretArgs(args: readonly string[]): string | null {
  if (args.length === 0) return null;
  const firstBad = isForbiddenSecretBinary(args[0]);
  if (firstBad) {
    return `Secret-reflecting command "${firstBad}" is forbidden inside vault_run.`;
  }
  for (const arg of args) {
    const badBin = isForbiddenSecretBinary(arg);
    if (badBin) {
      return `Secret-reflecting argument "${badBin}" is forbidden inside vault_run.`;
    }
    if (/\/proc\/(?:self|\d+)\/environ\b/i.test(arg) || /\bENVIRON\b/.test(arg)) {
      return `Secret-reflecting environment access "${arg}" is forbidden inside vault_run.`;
    }
  }
  return null;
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
