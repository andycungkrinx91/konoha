/**
 * Per-tool anti-exfiltration argument validators (SSH/SCP/SFTP/Rsync,
 * kubectl/helm, AWS/S3, Terraform, psql/mysql, gh, and generic secret CLIs)
 * for the Konoha Credentials Vault broker.
 */

'use strict';

import * as path from 'node:path';
import { checkRawUrlSafety, extractTargetHost, isCloudMetadataTarget, isHostAllowed } from './ssrf.js';

const SSH_BLOCKED_OPTIONS = new Set<string>([
  'proxycommand', 'localcommand', 'remotecommand', 'permitlocalcommand',
  'identityfile', 'userknownhostsfile', 'globalknownhostsfile', 'proxyjump',
  'controlpath', 'controlmaster', 'controlpersist', 'forwardagent', 'hostname',
  'knownhostscommand', 'include', 'pkcs11provider', 'securitykeyprovider',
  'identityagent', 'loglevel', 'sendenv', 'setenv', 'stricthostkeychecking',
  'verifyhostkeydns', 'canonicalizehostname', 'match'
]);

const SSH_FORWARD_OPTIONS = new Set<string>([
  'localforward', 'remoteforward', 'dynamicforward', 'tunnel'
]);

const FORBIDDEN_SECRET_REFLECTION_BINS = new Set<string>([
  'env', 'printenv', 'set', 'export', 'declare', 'typeset', 'echo', 'printf',
  'sh', 'zsh', 'dash', 'ksh', 'csh', 'tcsh', 'fish', 'cmd', 'tsx',
  'awk', 'gawk', 'mawk', 'nawk', 'jq', 'envsubst', 'xargs', 'strings', 'rev', 'tr', 'sed',
  'base32', 'base64', 'od', 'xxd', 'hexdump', 'cat', 'head', 'tail', 'busybox',
  'curl', 'wget', 'nc', 'ncat', 'socat', 'strace', 'gdb', 'vim', 'vi'
]);

const FORBIDDEN_SECRET_INTERPRETER_PREFIX_RE = /^(?:python|node|ruby|perl|php|bash|pwsh|powershell|lua|bun|deno)/i;

interface SshToolFlagSpec {
  readonly bool: ReadonlySet<string>;
  readonly value: ReadonlySet<string>;
  readonly forwardValue: ReadonlySet<string>;
  readonly blocked: Readonly<Record<string, string>>;
}

const SSH_SHARED_BLOCKED: Readonly<Record<string, string>> = {
  F: 'Custom SSH config (-F) is forbidden by vault policy.',
  i: 'Agent-supplied SSH identity (-i) is forbidden by vault policy.',
  E: 'SSH debug log file (-E) is forbidden by vault policy.',
  W: 'SSH stdio forwarding (-W) is forbidden by vault policy.',
  J: 'SSH ProxyJump (-J) is forbidden by vault policy.',
  A: 'SSH agent forwarding (-A) is forbidden by vault policy.',
  v: 'Verbose SSH tracing (-v) is forbidden by vault policy.'
};

const SSH_TOOL_SPECS: Readonly<Record<string, SshToolFlagSpec>> = {
  ssh: {
    bool: new Set(['4', '6', 'a', 'C', 'f', 'g', 'K', 'k', 'N', 'n', 'q', 's', 'T', 't', 'V', 'X', 'x', 'Y', 'y']),
    value: new Set(['B', 'b', 'c', 'e', 'l', 'm', 'O', 'Q', 'p', 'w']),
    forwardValue: new Set(['L', 'R', 'D']),
    blocked: {
      ...SSH_SHARED_BLOCKED,
      S: 'ssh control/PKCS11 flag (-S) is forbidden by vault policy.',
      M: 'ssh control/PKCS11 flag (-M) is forbidden by vault policy.',
      I: 'ssh control/PKCS11 flag (-I) is forbidden by vault policy.'
    }
  },
  scp: {
    bool: new Set(['3', '4', '6', 'B', 'C', 'O', 'p', 'q', 'R', 'r', 's', 'T']),
    value: new Set(['c', 'l', 'P']),
    forwardValue: new Set(),
    blocked: {
      ...SSH_SHARED_BLOCKED,
      S: 'scp custom program (-S) is forbidden by vault policy.',
      D: 'scp custom SFTP server (-D) is forbidden by vault policy.'
    }
  },
  sftp: {
    bool: new Set(['4', '6', 'a', 'C', 'f', 'N', 'p', 'q', 'r']),
    value: new Set(['B', 'c', 'l', 'P']),
    forwardValue: new Set(),
    blocked: {
      ...SSH_SHARED_BLOCKED,
      S: 'sftp custom program (-S) is forbidden by vault policy.',
      b: 'sftp batch file (-b) is forbidden by vault policy.',
      D: 'sftp custom SFTP server (-D) is forbidden by vault policy.',
      s: 'sftp custom subsystem (-s) is forbidden by vault policy.'
    }
  }
};

const RSYNC_SHORT_VALUE_FLAGS = new Set<string>(['B', 'f', 'T', 'M', '@']);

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

const TERRAFORM_ALLOWED_SUBCOMMANDS = new Set<string>([
  'version', 'fmt', 'validate', 'init', 'plan', 'apply', 'destroy', 'workspace'
]);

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

export function parseRemoteSpecHost(arg: string, tool: string, positionalIdx: number): string | null {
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

function stepRsyncFlag(tok: string): { error: string | null; consumeNext: boolean } {
  if (tok.startsWith('--')) {
    const lower = tok.toLowerCase();
    if (lower === '--rsh' || lower.startsWith('--rsh=')) {
      return { error: 'Custom rsync remote shell (-e / --rsh) is forbidden by vault policy.', consumeNext: false };
    }
    if (lower === '--rsync-path' || lower.startsWith('--rsync-path=')) {
      return { error: 'Custom --rsync-path is forbidden by vault policy.', consumeNext: false };
    }
    const blockedLong = RSYNC_BLOCKED_LONG_FLAGS.find((f) => lower === f || lower.startsWith(`${f}=`));
    if (blockedLong) {
      return { error: `rsync ${blockedLong} flag is forbidden by vault anti-exfiltration policy.`, consumeNext: false };
    }
    const eq = tok.indexOf('=');
    const flagName = eq === -1 ? lower : lower.slice(0, eq);
    return { error: null, consumeNext: eq === -1 && RSYNC_VALUE_FLAGS.has(flagName) };
  }
  for (let j = 1; j < tok.length; j += 1) {
    const ch = tok[j];
    if (ch === 'e') {
      return { error: 'Custom rsync remote shell (-e / --rsh) is forbidden by vault policy.', consumeNext: false };
    }
    if (RSYNC_SHORT_VALUE_FLAGS.has(ch)) {
      return { error: null, consumeNext: j === tok.length - 1 };
    }
  }
  return { error: null, consumeNext: false };
}

function stepSshShortBundle(
  tool: string,
  spec: SshToolFlagSpec,
  tok: string,
  args: readonly string[],
  idx: number,
  allowPortForward: boolean
): { error: string | null; consumeNext: boolean } {
  if (tok.startsWith('--')) {
    return { error: `Unsupported or dangerous ${tool} flag "${tok}" is forbidden by vault policy.`, consumeNext: false };
  }
  for (let j = 1; j < tok.length; j += 1) {
    const ch = tok[j];
    if (spec.blocked[ch]) {
      return { error: spec.blocked[ch], consumeNext: false };
    }
    if (ch === 'o') {
      const val = j < tok.length - 1 ? tok.slice(j + 1) : (args[idx + 1] ?? '');
      return { error: checkSshOptionValue(val, allowPortForward), consumeNext: j === tok.length - 1 };
    }
    if (spec.forwardValue.has(ch)) {
      if (!allowPortForward) {
        return { error: `SSH port-forwarding flag (-${ch}) is forbidden unless explicitly permitted.`, consumeNext: false };
      }
      return { error: null, consumeNext: j === tok.length - 1 };
    }
    if (spec.value.has(ch)) {
      return { error: null, consumeNext: j === tok.length - 1 };
    }
    if (!spec.bool.has(ch)) {
      return { error: `Unsupported or dangerous ${tool} short flag "${tok}" (-${ch}) is forbidden by vault policy.`, consumeNext: false };
    }
  }
  return { error: null, consumeNext: false };
}

function scanSshArgs(
  tool: string,
  args: readonly string[],
  allowPortForward: boolean
): { positional: string[]; error: string | null } {
  const positional: string[] = [];
  let endOfFlags = false;
  let firstError: string | null = null;
  const spec = SSH_TOOL_SPECS[tool] ?? SSH_TOOL_SPECS.ssh;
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
    const step = tool === 'rsync'
      ? stepRsyncFlag(tok)
      : stepSshShortBundle(tool, spec, tok, args, i, allowPortForward);
    if (step.error && !firstError) firstError = step.error;
    if (step.consumeNext) i += 1;
  }
  return { positional, error: firstError };
}

export function collectSshPositionalArgs(tool: string, args: readonly string[]): string[] {
  return scanSshArgs(tool, args, true).positional;
}

export function checkSshArgs(
  tool: string,
  args: readonly string[],
  allowedHosts: readonly string[],
  expectedTargetHost: string,
  allowPortForward: boolean
): string | null {
  const { positional, error } = scanSshArgs(tool, args, allowPortForward);
  if (error) return error;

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

export function checkKubeArgs(tool: string, args: readonly string[]): string | null {
  const lowerArgs = args.map((a) => a.trim().toLowerCase());
  const blockedPrefixes = [
    '--raw', '--kubeconfig', '--token', '--client-key', '--client-certificate',
    '--password', '--username', '--server', '--insecure-skip-tls-verify',
    '--certificate-authority', '--tls-server-name', '--kube-apiserver',
    '--kube-insecure-skip-tls-verify', '--kube-ca-file', '--kube-token',
    '--kube-context', '--user', '--cluster'
  ];
  for (let i = 0; i < lowerArgs.length; i += 1) {
    const a = lowerArgs[i];
    if (a === '-s' || a.startsWith('-s=') || (a.startsWith('-s') && !a.startsWith('--'))) {
      return 'kubectl/helm -s server override flag is forbidden by vault anti-exfiltration policy.';
    }
    const blocked = blockedPrefixes.find((prefix) => a === prefix || a.startsWith(`${prefix}=`));
    if (blocked) {
      return `kubectl/helm ${blocked} flag is forbidden by vault anti-exfiltration policy.`;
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
      const secretArg = nonFlags.slice(i + 1).find((tok) => /(?:^|,|\/)(?:secret|secrets|sec)(?:$|\/|,|\.)/.test(tok));
      if (secretArg) {
        return `kubectl ${cur} ${secretArg} is forbidden by vault anti-exfiltration policy.`;
      }
    }
  }
  return null;
}

export function checkAwsArgs(args: readonly string[], allowedHosts: readonly string[]): string | null {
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

export function checkTerraformArgs(args: readonly string[], cwd?: string): string | null {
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

const SQL_URI_EXTRACT_RE = /(?:postgres(?:ql)?|mysqlx?):\/\/[^\s'"]+/gi;
const SQL_CONNINFO_HOST_RE = /(?<=^|[\s?&;,'"])host(?:addr)?\s*=\s*(?:(['"])([^'"]+)\1|([^\s'"&]+))/gi;

function collectSqlHostsFromValue(raw: string, hosts: string[]): void {
  for (const match of raw.matchAll(SQL_URI_EXTRACT_RE)) {
    hosts.push(extractTargetHost(match[0]));
  }
  for (const match of raw.matchAll(SQL_CONNINFO_HOST_RE)) {
    const rawHost = (match[2] ?? match[3] ?? '').trim();
    if (!rawHost) continue;
    for (const part of rawHost.split(',')) {
      const cleaned = part.trim();
      if (cleaned) hosts.push(extractTargetHost(cleaned));
    }
  }
}

export function extractSqlHostsFromArgs(args: readonly string[]): string[] {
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
    if (tok === '-c' || lower === '--command' || tok === '-e' || lower === '--execute') {
      i += 1;
      continue;
    }
    if (tok.startsWith('-c') || lower.startsWith('--command=') || tok.startsWith('-e') || lower.startsWith('--execute=')) {
      continue;
    }
    if (tok === '-d' || lower === '--dbname') {
      const val = (args[i + 1] || '').trim();
      if (val) collectSqlHostsFromValue(val, hosts);
      i += 1;
      continue;
    }
    const val = tok.startsWith('-d') && tok.length > 2
      ? tok.slice(2).trim()
      : (lower.startsWith('--dbname=') ? tok.slice('--dbname='.length).trim() : tok);
    collectSqlHostsFromValue(val, hosts);
  }
  return hosts;
}

export function checkSqlClientArgs(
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

export function checkGhArgs(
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

export function checkGenericSecretArgs(args: readonly string[]): string | null {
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
