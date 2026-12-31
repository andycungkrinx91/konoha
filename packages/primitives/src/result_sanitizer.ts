/**
 * Shared deterministic, fail-closed credential & PII result sanitizer for Konoha.
 *
 * Layer: @konoha/primitives (pure ES2022, zero external or Node-only dependencies).
 */

import { hmacSha256Hex } from './hmac_sha256.js';
import { scrubExactSecrets } from './secret_redaction.js';
import {
  AUTH_HEADER_LINE_RE,
  ENV_ASSIGNMENT_RE,
  ESCAPED_JSON_KV_RE,
  ESCAPED_PEM_PRIVATE_KEY_RE,
  ID_DELIMITED_TOKEN_RE,
  JSON_KV_RE,
  JWT_RE,
  PEM_PRIVATE_KEY_RE,
  PII_EMAIL_RE,
  PII_IBAN_RE,
  PII_LABELED_BANK_RE,
  PII_LABELED_PAYEE_RE,
  PII_PHONE_RE,
  PROVIDER_TOKEN_RE,
  REDACTED_MARKER,
  REDACTED_PII_MARKER,
  REDACTED_PRIVATE_KEY_MARKER,
  SECRET_HEADER_LINE_RE,
  SENSITIVE_QUERY_PARAM_RE,
  SIBLING_LABEL_KEYS,
  SIBLING_VALUE_KEYS,
  STANDALONE_BASIC_RE,
  STANDALONE_BEARER_RE,
  TELEGRAM_BOT_TOKEN_RE,
  URL_CREDENTIAL_RE,
  isAlreadyRedactedPlaceholder,
  isIdDelimitedSecret,
  isPiiPropertyKey,
  isSensitivePropertyKey,
  looksLikeStandaloneBasicSecret,
  looksLikeStandaloneBearerSecret
} from './result_sanitizer_patterns.js';

export interface SanitizeFinding {
  type: string;
  count: number;
  timestamp: string;
  fingerprint: string;
}

export interface SanitizeResultOptions {
  fingerprintKey?: string;
  exactSecrets?: readonly string[];
  maskPii?: boolean;
  maxDepth?: number;
  timestamp?: string;
  deadlineMs?: number;
  enabled?: boolean;
}

export interface SanitizeOutcome<T = unknown> {
  sanitized: T;
  redacted: boolean;
  totalHits: number;
  findings: SanitizeFinding[];
}

const DEFAULT_FINGERPRINT_KEY = 'konoha-result-sanitizer-default-hmac-key-v1';
const DEFAULT_MAX_DEPTH = 16;
const MAX_EMBEDDED_JSON_CHARS = 512 * 1024;
const MAX_EMBEDDED_JSON_OBJECTS = 64;

export class SanitizerTimeoutError extends Error {
  constructor() {
    super('Result sanitizer exceeded timeout budget');
    this.name = 'SanitizerTimeoutError';
  }
}

interface SanitizerState {
  fingerprintKey: string;
  exactSecrets: readonly string[];
  maskPii: boolean;
  maxDepth: number;
  timestamp: string;
  deadlineMs: number | null;
  findingMap: Map<string, SanitizeFinding>;
  totalHits: number;
  ops: number;
}

function assertWithinDeadline(state: SanitizerState): void {
  state.ops += 1;
  if (state.deadlineMs !== null && (state.ops === 1 || state.ops % 16 === 0)) {
    if (Date.now() > state.deadlineMs) {
      throw new SanitizerTimeoutError();
    }
  }
}

function computeFingerprint(key: string, secretValue: string): string {
  return `hmac-sha256:${hmacSha256Hex(key, secretValue)}`;
}

function recordFinding(state: SanitizerState, type: string, rawSecret: string): void {
  const fingerprint = computeFingerprint(state.fingerprintKey, rawSecret);
  const mapKey = `${type}:${fingerprint}`;
  const existing = state.findingMap.get(mapKey);
  if (existing) {
    existing.count += 1;
  } else {
    state.findingMap.set(mapKey, {
      type,
      count: 1,
      timestamp: state.timestamp,
      fingerprint
    });
  }
  state.totalHits += 1;
}

function replaceWithRecorder(
  input: string,
  pattern: RegExp,
  type: string,
  state: SanitizerState,
  handler: (...args: string[]) => { replacement: string; secret?: string } | null
): string {
  assertWithinDeadline(state);
  pattern.lastIndex = 0;
  return input.replace(pattern, (...rawArgs: unknown[]) => {
    const match = String(rawArgs[0]);
    const stringArgs = rawArgs.slice(0, -2).map((a) => (a === undefined ? '' : String(a)));
    const decision = handler(...stringArgs);
    if (!decision) return match;
    recordFinding(state, type, decision.secret ?? match);
    return decision.replacement;
  });
}

function extractBalancedJsonSpan(text: string, startIndex: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  const maxEnd = Math.min(text.length, startIndex + 65536);
  for (let i = startIndex; i < maxEnd; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function sanitizeEmbeddedJsonObjects(text: string, state: SanitizerState, depth: number): string {
  if (depth >= state.maxDepth || text.length > MAX_EMBEDDED_JSON_CHARS) return text;
  if (!text.includes('{') || !text.includes('":')) return text;

  let result = '';
  let cursor = 0;
  let scanned = 0;

  while (cursor < text.length && scanned < MAX_EMBEDDED_JSON_OBJECTS) {
    const openIdx = text.indexOf('{', cursor);
    if (openIdx === -1) break;
    const closeIdx = extractBalancedJsonSpan(text, openIdx);
    if (closeIdx === -1) break;
    scanned += 1;
    const candidate = text.slice(openIdx, closeIdx + 1);
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      parsed = null;
    }
    if (parsed && typeof parsed === 'object') {
      const beforeHits = state.totalHits;
      const sanitizedObj = sanitizeValueInternal(parsed, state, depth + 1, new WeakSet<object>());
      if (state.totalHits > beforeHits) {
        result += text.slice(cursor, openIdx) + JSON.stringify(sanitizedObj);
        cursor = closeIdx + 1;
        continue;
      }
    }
    result += text.slice(cursor, openIdx + 1);
    cursor = openIdx + 1;
  }

  return result ? result + text.slice(cursor) : text;
}

function sanitizeEmbeddedEscapedJson(text: string, state: SanitizerState, depth: number): string {
  if (depth >= state.maxDepth || text.length > MAX_EMBEDDED_JSON_CHARS) return text;
  if (!text.includes('{\\"') && !text.includes('{\\\\"')) return text;

  const pattern = /\{\\"[\s\S]{2,8192}?\\"\}/g;
  pattern.lastIndex = 0;
  return text.replace(pattern, (segment) => {
    assertWithinDeadline(state);
    const unescaped = segment.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    const beforeHits = state.totalHits;
    const cleaned = sanitizeStringInternal(unescaped, state, depth + 1);
    if (state.totalHits === beforeHits) return segment;
    return cleaned.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  });
}

const LOCAL_HITL_PICKER_SIG_RE = /https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/api\/v1\/hitl\/picker\?[^\s"'<>]*$/i;

function redactSensitiveQueryParams(input: string, state: SanitizerState): string {
  assertWithinDeadline(state);
  SENSITIVE_QUERY_PARAM_RE.lastIndex = 0;
  return input.replace(SENSITIVE_QUERY_PARAM_RE, (full, prefix: string, val: string, offset: number, source: string) => {
    if (isAlreadyRedactedPlaceholder(val)) return full;
    if (/^[?&]sig=$/i.test(prefix)) {
      const before = source.slice(Math.max(0, offset - 512), offset);
      if (LOCAL_HITL_PICKER_SIG_RE.test(before)) return full;
    }
    recordFinding(state, 'query_param_secret', val);
    return `${prefix}${REDACTED_MARKER}`;
  });
}

function sanitizeStringPatterns(input: string, state: SanitizerState): string {
  let out = input;

  if (state.exactSecrets.length > 0) {
    assertWithinDeadline(state);
    for (const secret of state.exactSecrets) {
      if (typeof secret !== 'string' || secret.length < 4) continue;
      const res = scrubExactSecrets(out, [secret]);
      if (res.text !== out && res.hits > 0) {
        out = res.text;
        recordFinding(state, 'exact_secret', secret);
      }
    }
  }

  out = replaceWithRecorder(out, PEM_PRIVATE_KEY_RE, 'private_key', state, (match) => ({
    replacement: REDACTED_PRIVATE_KEY_MARKER,
    secret: match
  }));

  out = replaceWithRecorder(out, ESCAPED_PEM_PRIVATE_KEY_RE, 'private_key', state, (match) => ({
    replacement: REDACTED_PRIVATE_KEY_MARKER,
    secret: match
  }));

  out = replaceWithRecorder(out, JWT_RE, 'jwt', state, (match) => ({
    replacement: REDACTED_MARKER,
    secret: match
  }));

  out = replaceWithRecorder(out, PROVIDER_TOKEN_RE, 'provider_token', state, (match) => ({
    replacement: REDACTED_MARKER,
    secret: match
  }));

  out = replaceWithRecorder(out, URL_CREDENTIAL_RE, 'url_credential', state, (_full, scheme, user, pass) => {
    if (isAlreadyRedactedPlaceholder(pass)) return null;
    return {
      replacement: `${scheme}://${REDACTED_MARKER}@`,
      secret: `${user}:${pass}`
    };
  });

  out = redactSensitiveQueryParams(out, state);

  out = replaceWithRecorder(out, AUTH_HEADER_LINE_RE, 'auth_header', state, (_full, prefix, val) => {
    const trimmed = val.trim();
    if (isAlreadyRedactedPlaceholder(trimmed)) return null;
    return {
      replacement: `${prefix}${REDACTED_MARKER}`,
      secret: trimmed
    };
  });

  out = replaceWithRecorder(out, SECRET_HEADER_LINE_RE, 'auth_header', state, (_full, prefix, val) => {
    const trimmed = val.trim();
    if (isAlreadyRedactedPlaceholder(trimmed)) return null;
    return {
      replacement: `${prefix}${REDACTED_MARKER}`,
      secret: trimmed
    };
  });

  out = replaceWithRecorder(out, STANDALONE_BEARER_RE, 'auth_header', state, (_full, prefix, token) => {
    if (!looksLikeStandaloneBearerSecret(token)) return null;
    return {
      replacement: `${prefix}${REDACTED_MARKER}`,
      secret: token
    };
  });

  out = replaceWithRecorder(out, STANDALONE_BASIC_RE, 'auth_header', state, (_full, prefix, token) => {
    if (!looksLikeStandaloneBasicSecret(token)) return null;
    return {
      replacement: `${prefix}${REDACTED_MARKER}`,
      secret: token
    };
  });

  out = replaceWithRecorder(out, TELEGRAM_BOT_TOKEN_RE, 'id_delimited_token', state, (match) => ({
    replacement: REDACTED_MARKER,
    secret: match
  }));

  out = replaceWithRecorder(out, ID_DELIMITED_TOKEN_RE, 'id_delimited_token', state, (match, prefix, secret) => {
    if (!isIdDelimitedSecret(prefix, secret)) return null;
    return {
      replacement: REDACTED_MARKER,
      secret: match
    };
  });

  out = replaceWithRecorder(out, JSON_KV_RE, 'inline_secret_kv', state, (_full, prefix, key, val) => {
    if (!isSensitivePropertyKey(key) || isAlreadyRedactedPlaceholder(val)) return null;
    return {
      replacement: `${prefix}"${REDACTED_MARKER}"`,
      secret: val
    };
  });

  out = replaceWithRecorder(out, ESCAPED_JSON_KV_RE, 'inline_secret_kv', state, (_full, prefix, key, val, suffix) => {
    if (!isSensitivePropertyKey(key) || isAlreadyRedactedPlaceholder(val)) return null;
    return {
      replacement: `${prefix}${REDACTED_MARKER}${suffix}`,
      secret: val
    };
  });

  out = replaceWithRecorder(out, ENV_ASSIGNMENT_RE, 'inline_secret_kv', state, (_full, key, rawVal) => {
    if (!isSensitivePropertyKey(key)) return null;
    const quote = (rawVal.startsWith('"') && rawVal.endsWith('"')) || (rawVal.startsWith("'") && rawVal.endsWith("'"))
      ? rawVal[0]
      : '';
    const unwrapped = quote ? rawVal.slice(1, -1) : rawVal;
    if (isAlreadyRedactedPlaceholder(unwrapped)) return null;
    return {
      replacement: quote ? `${key}=${quote}${REDACTED_MARKER}${quote}` : `${key}=${REDACTED_MARKER}`,
      secret: unwrapped
    };
  });

  if (state.maskPii) {
    out = replaceWithRecorder(out, PII_EMAIL_RE, 'pii_email', state, (match) => ({
      replacement: REDACTED_PII_MARKER,
      secret: match
    }));

    out = replaceWithRecorder(out, PII_PHONE_RE, 'pii_phone', state, (match) => ({
      replacement: REDACTED_PII_MARKER,
      secret: match
    }));

    out = replaceWithRecorder(out, PII_IBAN_RE, 'pii_bank_account', state, (match) => ({
      replacement: REDACTED_PII_MARKER,
      secret: match
    }));

    out = replaceWithRecorder(out, PII_LABELED_BANK_RE, 'pii_bank_account', state, (_full, prefix, val) => {
      const trimmed = val.trim();
      if (isAlreadyRedactedPlaceholder(trimmed)) return null;
      return {
        replacement: `${prefix}${REDACTED_PII_MARKER}`,
        secret: trimmed
      };
    });

    out = replaceWithRecorder(out, PII_LABELED_PAYEE_RE, 'pii_payee', state, (_full, prefix, val) => {
      const trimmed = val.trim();
      if (isAlreadyRedactedPlaceholder(trimmed)) return null;
      return {
        replacement: `${prefix}${REDACTED_PII_MARKER}`,
        secret: trimmed
      };
    });
  }

  return out;
}

function trySanitizeWholeJsonString(input: string, state: SanitizerState, depth: number): string | null {
  const trimmed = input.trim();
  if (depth >= state.maxDepth || trimmed.length < 2 || trimmed.length > MAX_EMBEDDED_JSON_CHARS) {
    return null;
  }
  const looksStructured = trimmed.startsWith('{') || trimmed.startsWith('[') || (trimmed.startsWith('"') && trimmed.endsWith('"'));
  if (!looksStructured) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  const beforeHits = state.totalHits;
  if (parsed && typeof parsed === 'object') {
    const cleanedObj = sanitizeValueInternal(parsed, state, depth + 1, new WeakSet<object>());
    return state.totalHits > beforeHits ? JSON.stringify(cleanedObj) : input;
  }
  if (typeof parsed === 'string') {
    const cleanedInner = sanitizeStringInternal(parsed, state, depth + 1);
    return state.totalHits > beforeHits ? JSON.stringify(cleanedInner) : input;
  }
  return null;
}

function sanitizeStringInternal(input: string, state: SanitizerState, depth: number): string {
  assertWithinDeadline(state);
  if (!input) return input;

  const jsonHandled = trySanitizeWholeJsonString(input, state, depth);
  if (jsonHandled !== null) return jsonHandled;

  let out = sanitizeEmbeddedEscapedJson(input, state, depth);
  out = sanitizeEmbeddedJsonObjects(out, state, depth);
  out = sanitizeStringPatterns(out, state);
  return out;
}

function sanitizeObjectInternal(
  record: Record<string, unknown>,
  state: SanitizerState,
  depth: number,
  ancestors: WeakSet<object>
): Record<string, unknown> {
  const entries = Object.entries(record);
  let siblingSecretKind: 'sensitive_pair' | 'pii_pair' | null = null;

  for (const [k, v] of entries) {
    if (SIBLING_LABEL_KEYS.has(k) && typeof v === 'string') {
      if (isSensitivePropertyKey(v)) {
        siblingSecretKind = 'sensitive_pair';
        break;
      }
      if (state.maskPii && isPiiPropertyKey(v)) {
        siblingSecretKind = 'pii_pair';
      }
    }
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of entries) {
    assertWithinDeadline(state);
    if (
      siblingSecretKind &&
      (SIBLING_VALUE_KEYS as readonly string[]).includes(k) &&
      typeof v === 'string' &&
      !isAlreadyRedactedPlaceholder(v)
    ) {
      recordFinding(state, siblingSecretKind, v);
      out[k] = siblingSecretKind === 'pii_pair' ? REDACTED_PII_MARKER : REDACTED_MARKER;
      continue;
    }

    if (typeof v === 'string') {
      if (isSensitivePropertyKey(k) && !isAlreadyRedactedPlaceholder(v)) {
        recordFinding(state, 'sensitive_property', v);
        out[k] = REDACTED_MARKER;
      } else if (state.maskPii && isPiiPropertyKey(k) && !isAlreadyRedactedPlaceholder(v)) {
        recordFinding(state, 'pii_property', v);
        out[k] = REDACTED_PII_MARKER;
      } else {
        out[k] = sanitizeStringInternal(v, state, depth + 1);
      }
      continue;
    }

    out[k] = sanitizeValueInternal(v, state, depth + 1, ancestors);
  }
  return out;
}

function sanitizeValueInternal(
  value: unknown,
  state: SanitizerState,
  depth: number,
  ancestors: WeakSet<object>
): unknown {
  assertWithinDeadline(state);
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeStringInternal(value, state, depth);
  if (typeof value !== 'object') return value;

  if (ancestors.has(value)) {
    return '[CIRCULAR]';
  }
  if (depth >= state.maxDepth) {
    try {
      const serialized = JSON.stringify(value);
      if (typeof serialized === 'string') {
        const cleaned = sanitizeStringPatterns(serialized, state);
        return cleaned !== serialized ? '[REDACTED_DEEP_VALUE]' : '[MAX_DEPTH]';
      }
    } catch {
      return '[MAX_DEPTH]';
    }
    return '[MAX_DEPTH]';
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => sanitizeValueInternal(item, state, depth + 1, ancestors));
    }
    return sanitizeObjectInternal(value as Record<string, unknown>, state, depth, ancestors);
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Deterministically sanitize a string or structured object/array and return
 * metadata-only keyed HMAC-SHA256 findings (never raw secret text).
 */
export function sanitizeResult<T>(input: T, options: SanitizeResultOptions = {}): SanitizeOutcome<T> {
  const state: SanitizerState = {
    fingerprintKey: options.fingerprintKey || DEFAULT_FINGERPRINT_KEY,
    exactSecrets: Array.isArray(options.exactSecrets) ? options.exactSecrets : [],
    maskPii: options.maskPii === true,
    maxDepth: typeof options.maxDepth === 'number' && options.maxDepth > 0 ? Math.floor(options.maxDepth) : DEFAULT_MAX_DEPTH,
    timestamp: options.timestamp || new Date().toISOString(),
    deadlineMs: typeof options.deadlineMs === 'number' && Number.isFinite(options.deadlineMs) ? options.deadlineMs : null,
    findingMap: new Map<string, SanitizeFinding>(),
    totalHits: 0,
    ops: 0
  };

  const sanitized = sanitizeValueInternal(input, state, 0, new WeakSet<object>()) as T;
  assertWithinDeadline(state);
  const findings = Array.from(state.findingMap.values());
  return {
    sanitized,
    redacted: findings.length > 0,
    totalHits: state.totalHits,
    findings
  };
}
