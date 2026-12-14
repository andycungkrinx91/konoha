/**
 * Single-source vault perimeter constants shared across @konoha/primitives,
 * CLI, hooks, Codex execpolicy, and verification suites.
 *
 * Layer: primitives (ADR-0001) — pure constants, zero runtime dependencies.
 */

export const VAULT_HARNESS_CLIENTS = [
  'antigravity',
  'cursor',
  'claudecode',
  'commandcode',
  'opencode',
  'pi',
  'omp',
  'codex'
] as const;

export const VAULT_CLI_ALLOWED_ACTIONS = [
  'list',
  'ls',
  'doctor',
  'lock',
  'audit',
  'status',
  'help',
  'run'
] as const;

export const VAULT_CLI_BLOCKED_ACTIONS = [
  'view',
  'reveal',
  'export',
  'dump',
  'unlock',
  'rekey',
  'policy',
  'import',
  'add',
  'set',
  'rotate',
  'delete',
  'rm',
  'remove',
  'init'
] as const;

export const VAULT_CLI_MUTATING_ACTIONS = [
  'add',
  'delete',
  'import',
  'rotate',
  'rekey',
  'unlock',
  'policy'
] as const;

export const VAULT_CI_BLOCK_ENV_VARS = [
  'CI',
  'KONOHA_NON_INTERACTIVE'
] as const;

export const VAULT_AGENT_BLOCK_ENV_VARS = [
  'KONOHA_MANAGED_CONTEXT',
  'KONOHA_IS_CHILD_WORKER',
  'KONOHA_TASK_ID',
  'KONOHA_ACTIVE_SESSION',
  'KONOHA_AGENT',
  'KONOHA_CLIENT',
  'ACTIVE_CLIENT',
  'CLAUDECODE',
  'CODEX_SANDBOX'
] as const;

export const VAULT_DOT_PROTECTED_FILENAMES = [
  '.vault_key',
  '.vault_key.dpapi',
  '.vault_passphrase.json',
  '.vault_key_mode.json',
  '.vault_key.bak',
  '.vault_passphrase.json.bak',
  '.vault_salt'
] as const;

export const MIN_VAULT_SECRET_LENGTH = 4;

export const KUBECONFIG_SECRET_FIELD_RE = /^[ \t]*(token|password|client-key-data|client-certificate-data)[ \t]*:[ \t]*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^"'\s#]+))/gim;

const KUBECONFIG_SECRET_KEY_NAMES = new Set([
  'token',
  'password',
  'client-key-data',
  'client-certificate-data'
]);

const KUBECONFIG_FLOW_WORD_RE = /(?<![A-Za-z0-9_.-])(token|password|client-key-data|client-certificate-data)(?![A-Za-z0-9_.-])/i;
const KUBECONFIG_NONPLAIN_SECRET_RE = /(?:^|[\s,{[!&*-])(["']?)(token|password|client-key-data|client-certificate-data)\1[ \t]*:/i;
const KUBECONFIG_PLAIN_KEY_RE = /^([ \t]*)(-[ \t]+)?([A-Za-z0-9_.-]+)[ \t]*:(.*)$/;
const YAML_ENTRY_PREFIX_RE = /^[ \t]*(?:-[ \t]+)*/;
const YAML_DOUBLE_ESCAPE_MAP: Record<string, string> = {
  '0': '\0', a: '\x07', b: '\b', t: '\t', '\t': '\t', n: '\n', v: '\v',
  f: '\f', r: '\r', e: '\x1b', ' ': ' ', '"': '"', '/': '/', '\\': '\\',
  N: '\u0085', _: '\u00a0', L: '\u2028', P: '\u2029'
};

export interface KubeconfigSecretFieldEntry {
  key: string;
  value: string;
}

export interface KubeconfigSecretInspectionResult {
  ok: boolean;
  reason?: string;
  secrets: KubeconfigSecretFieldEntry[];
}

function isSecretKeyName(candidate: string): boolean {
  return KUBECONFIG_SECRET_KEY_NAMES.has(candidate.toLowerCase());
}

function decodeYamlDoubleQuoted(rawInner: string): string {
  return rawInner.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|[\s\S])/g, (_m, esc: string) => {
    if (esc[0] === 'x' || esc[0] === 'u') {
      return String.fromCharCode(parseInt(esc.slice(1), 16));
    }
    if (esc[0] === 'U') {
      const cp = parseInt(esc.slice(1), 16);
      return cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    }
    return YAML_DOUBLE_ESCAPE_MAP[esc] ?? esc;
  });
}

function advanceQuotedSpan(
  line: string,
  startIdx: number
): { endIdx: number; closed: boolean; rawInner: string; quote: '"' | "'" } {
  const quote = line[startIdx] as '"' | "'";
  let i = startIdx + 1;
  while (i < line.length) {
    const ch = line[i];
    if (quote === "'" && ch === "'" && line[i + 1] === "'") {
      i += 2;
      continue;
    }
    if (quote === '"' && ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === quote) {
      return { endIdx: i, closed: true, rawInner: line.slice(startIdx + 1, i), quote };
    }
    i += 1;
  }
  return { endIdx: line.length - 1, closed: false, rawInner: line.slice(startIdx + 1), quote };
}

function readQuotedToken(raw: string): { decoded: string; rest: string; unclosed: boolean } {
  const span = advanceQuotedSpan(raw, 0);
  const decoded = span.quote === '"' ? decodeYamlDoubleQuoted(span.rawInner) : span.rawInner.replace(/''/g, "'");
  const rest = span.closed ? raw.slice(span.endIdx + 1) : '';
  return { decoded, rest, unclosed: !span.closed };
}

function scanYamlLineOutsideQuotes(
  line: string,
  currentDepth = 0
): { commentIdx: number | null; flowDepth: number; sawFlow: boolean } {
  let flowDepth = currentDepth;
  let sawFlow = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" || ch === '"') {
      i = advanceQuotedSpan(line, i).endIdx;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return { commentIdx: i, flowDepth, sawFlow };
    }
    if (ch === '{' || ch === '[') { flowDepth += 1; sawFlow = true; }
    else if (ch === '}' || ch === ']') { flowDepth = Math.max(0, flowDepth - 1); sawFlow = true; }
  }
  return { commentIdx: null, flowDepth, sawFlow };
}

function stripYamlInlineComment(line: string): string {
  const { commentIdx } = scanYamlLineOutsideQuotes(line);
  return commentIdx === null ? line : line.slice(0, commentIdx);
}

function findNextNonEmptyYamlLine(lines: string[], startIndex: number): string | null {
  for (let j = startIndex; j < lines.length; j += 1) {
    const nextLine = stripYamlInlineComment(lines[j]);
    if (nextLine.trim()) return nextLine;
  }
  return null;
}

function hasIndentedContinuation(lines: string[], startIndex: number, baseIndent: number): boolean {
  const nextLine = findNextNonEmptyYamlLine(lines, startIndex);
  if (!nextLine) return false;
  return (nextLine.match(/^[ \t]*/) || [''])[0].length > baseIndent;
}

function nextNonEmptyStartsWithColon(lines: string[], startIndex: number): boolean {
  const nextLine = findNextNonEmptyYamlLine(lines, startIndex);
  return nextLine !== null && /^[ \t]*:/.test(nextLine);
}

function findFlowSecretError(line: string, prevFlowDepth: number, sawFlow: boolean): string | null {
  if (prevFlowDepth <= 0 && !sawFlow) return null;
  const parts: string[] = [];
  let cursor = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch !== "'" && ch !== '"') continue;
    parts.push(line.slice(cursor, i));
    const span = advanceQuotedSpan(line, i);
    const decoded = span.quote === '"' ? decodeYamlDoubleQuoted(span.rawInner) : span.rawInner.replace(/''/g, "'");
    if (isSecretKeyName(decoded)) {
      return `flow mapping/sequence syntax for secret field "${decoded}" is unsupported`;
    }
    parts.push(' ');
    i = span.endIdx;
    cursor = i + 1;
  }
  parts.push(line.slice(cursor));
  const flowWord = parts.join('').match(KUBECONFIG_FLOW_WORD_RE);
  return flowWord ? `flow mapping/sequence syntax for secret field "${flowWord[1]}" is unsupported` : null;
}

function findUnsupportedKeySyntaxError(lines: string[], index: number, line: string): string | null {
  const afterDash = line.replace(YAML_ENTRY_PREFIX_RE, '');
  const hasNodeProp = /^[&!]/.test(afterDash);
  const entry = afterDash.replace(/^(?:[&!][^\s]+[ \t]+)+/, '');
  if (/^\?(?=[ \t"'{[!&*]|$)/.test(entry)) {
    return 'explicit YAML key syntax ("?") in kubeconfig is unsupported';
  }
  if (entry.startsWith('"') || entry.startsWith("'")) {
    const tok = readQuotedToken(entry);
    if (!isSecretKeyName(tok.decoded)) return null;
    if (/^[ \t]*:/.test(tok.rest) || tok.unclosed) {
      return `quoted kubeconfig secret key "${tok.decoded}" is unsupported`;
    }
    if (!tok.rest.trim() && nextNonEmptyStartsWithColon(lines, index + 1)) {
      return `split-line kubeconfig secret key "${tok.decoded}" is unsupported`;
    }
    return null;
  }
  const plainOnly = entry.match(/^([A-Za-z0-9_.-]+)[ \t]*$/);
  if (plainOnly && isSecretKeyName(plainOnly[1]) && nextNonEmptyStartsWithColon(lines, index + 1)) {
    return `split-line kubeconfig secret key "${plainOnly[1]}" is unsupported`;
  }
  if (hasNodeProp) {
    const propPlain = entry.match(/^([A-Za-z0-9_.-]+)[ \t]*:/);
    if (propPlain && isSecretKeyName(propPlain[1])) {
      return `unsupported YAML syntax before secret field "${propPlain[1]}"`;
    }
  }
  return null;
}

function parseQuotedScalar(
  key: string,
  rest: string,
  quoteChar: '"' | "'"
): { ok: true; value: string; isEmptyUnquoted: boolean } | { ok: false; reason: string } {
  const label = quoteChar === '"' ? 'double' : 'single';
  let closeIdx = -1;
  for (let i = 1; i < rest.length; i += 1) {
    if (quoteChar === '"' && rest[i] === '\\') {
      return { ok: false, reason: `backslash escape in double-quoted secret field "${key}" is unsupported` };
    }
    if (rest[i] === quoteChar) {
      closeIdx = i;
      break;
    }
  }
  if (closeIdx === -1) {
    return { ok: false, reason: `unclosed ${label} quote on secret field "${key}"` };
  }
  if (quoteChar === "'" && rest[closeIdx + 1] === "'") {
    return { ok: false, reason: `escaped single quote in secret field "${key}" is unsupported` };
  }
  const trailing = rest.slice(closeIdx + 1);
  if (!/^[ \t]*(?:#.*)?$/.test(trailing)) {
    return { ok: false, reason: `unexpected trailing tokens after ${label}-quoted secret field "${key}"` };
  }
  return { ok: true, value: rest.slice(1, closeIdx), isEmptyUnquoted: false };
}

function parseInlineKubeconfigScalar(
  key: string,
  rawAfterColon: string
): { ok: true; value: string; isEmptyUnquoted: boolean; isQuoted: boolean } | { ok: false; reason: string } {
  const rest = rawAfterColon.replace(/^[ \t]+/, '');
  if (!rest || rest.startsWith('#')) {
    return { ok: true, value: '', isEmptyUnquoted: true, isQuoted: false };
  }
  if (rest.startsWith('!') || rest.startsWith('&') || rest.startsWith('*')) {
    return { ok: false, reason: `YAML tag/anchor/alias on secret field "${key}" is unsupported` };
  }
  if (rest.startsWith('|') || rest.startsWith('>')) {
    return { ok: false, reason: `YAML block scalar on secret field "${key}" is unsupported` };
  }
  if (rest.startsWith('"') || rest.startsWith("'")) {
    const q = parseQuotedScalar(key, rest, rest[0] as '"' | "'");
    return q.ok ? { ...q, isQuoted: true } : q;
  }
  const scalar = rest.replace(/[ \t]+#.*$/, '').replace(/[ \t]+$/, '');
  if (scalar.includes('#')) {
    return { ok: false, reason: `unquoted "#" in secret field "${key}" is unsupported; quote the value` };
  }
  if (/[\s"'{}[\],]/.test(scalar)) {
    return { ok: false, reason: `unsupported unquoted delimiter or whitespace in secret field "${key}"` };
  }
  return { ok: true, value: scalar, isEmptyUnquoted: false, isQuoted: false };
}

/**
 * Inspect kubeconfig YAML for secret fields (`token`, `password`, `client-key-data`, `client-certificate-data`).
 * Fails closed (`ok: false`) on unsupported YAML syntax that could evade inline scalar extraction.
 */
export function inspectKubeconfigSecretFields(yaml: string): KubeconfigSecretInspectionResult {
  const secrets: KubeconfigSecretFieldEntry[] = [];
  if (typeof yaml !== 'string' || yaml.length === 0) {
    return { ok: true, secrets };
  }
  const lines = yaml.split(/\r?\n/);
  let flowDepth = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const scan = scanYamlLineOutsideQuotes(lines[i], flowDepth);
    const line = scan.commentIdx === null ? lines[i] : lines[i].slice(0, scan.commentIdx);
    const prevFlowDepth = flowDepth;
    flowDepth = scan.flowDepth;
    if (!line.trim()) continue;

    const flowError = findFlowSecretError(line, prevFlowDepth, scan.sawFlow);
    if (flowError) {
      return { ok: false, reason: flowError, secrets };
    }
    const keySyntaxError = findUnsupportedKeySyntaxError(lines, i, line);
    if (keySyntaxError) {
      return { ok: false, reason: keySyntaxError, secrets };
    }
    const match = line.match(KUBECONFIG_PLAIN_KEY_RE);
    if (!match) {
      const nonPlain = line.match(KUBECONFIG_NONPLAIN_SECRET_RE);
      if (nonPlain) {
        return { ok: false, reason: `unsupported YAML syntax before secret field "${nonPlain[2]}"`, secrets };
      }
      continue;
    }
    const key = match[3];
    if (!isSecretKeyName(key)) continue;

    const parsed = parseInlineKubeconfigScalar(key, match[4]);
    if (!parsed.ok) {
      return { ok: false, reason: parsed.reason, secrets };
    }
    const keyIndent = match[1].length + (match[2] ? match[2].length : 0);
    if (!parsed.isQuoted && hasIndentedContinuation(lines, i + 1, keyIndent)) {
      return { ok: false, reason: `multi-line or nested value on secret field "${key}" is unsupported`, secrets };
    }
    if (!parsed.isEmptyUnquoted && parsed.value.length > 0) {
      secrets.push({ key, value: parsed.value });
    }
  }
  return { ok: true, secrets };
}
