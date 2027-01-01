/**
 * Detection patterns, benign-control guards, and key classifiers for the shared
 * deterministic Konoha result sanitizer (@konoha/primitives).
 */

export const REDACTED_MARKER = '[REDACTED]';
export const REDACTED_PRIVATE_KEY_MARKER = '[REDACTED_PRIVATE_KEY]';
export const REDACTED_PII_MARKER = '[REDACTED_PII]';

const ALREADY_REDACTED_RE = /^(?:\[?(?:vault_)?redacted(?:_(?:private_key|secret|pii))?\]?|\*{2,}redacted\*{2,}|<redacted>|\[masked\]|redacted|none|null|undefined|true|false)$/i;
const SHELL_VAR_REF_RE = /^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$/;

const GIT_SHA_RE = /^[0-9a-f]{40}$/i;
const OCI_DIGEST_RE = /^(?:[a-z0-9._/-]+@)?(?:sha256:[0-9a-f]{64}|sha512:[0-9a-f]{128}|sha1:[0-9a-f]{40})$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BENIGN_TRACE_ID_RE = /^(?:req|trace|span|corr|run|task|sess|dispatch|flow|job|evt|msg)_[A-Za-z0-9._-]{4,64}$/i;

const NON_SECRET_KEY_EXACT_RE = /^(?:tokens?_(?:saved|used|budget|limit|count|total|input|output|cached|prompt|completion|ratio|savings|per_sec)|(?:input|output|cached|prompt|completion|total|max|min|saved)_tokens?|tokenizer|tokenize|commit_hash|git_hash|flow_hash|prompt_hash|content_hash|request_id|trace_id|span_id|correlation_id|session_id|task_id|dispatch_id|client_id|user_id|project_id|agent_id)$/;

const NON_SECRET_KEY_SUFFIX_RE = /_(?:count|counts|saved|budget|limit|usage|stats|metrics|enabled|disabled|required|mode|status|state|kind|type|alias|aliases|names|path|paths|file|files|dir|dirs|fingerprint|fingerprints|length|size|ttl|at|ms|seconds|version|policy|policies|hits|findings|redacted|masked|verified|valid|ok|label|title|description|summary|hint|message|error|code|reason)$/;

const SENSITIVE_KEY_EXACT_OR_SUFFIX_RE = /(?:^|_)(?:api_?key|x_api_?key|secret_?key|private_?key|private_?key_?pem|access_?key|access_?key_?id|secret_?access_?key|signing_?key|encryption_?key|master_?key|ssh_?key|client_?key|tls_?key|consumer_?key|app_?key|password|passwd|passphrase|pwd|db_pass|redis_pass|smtp_pass|secret|secret_value|token|authorization|proxy_authorization|cookie|set_cookie|credential|credentials|dsn|connection_string|connectionstring)$/;

const PII_KEY_RE = /(?:^|_)(?:email|email_address|phone|phone_number|mobile|telephone|bank_account|bank_account_number|account_number|iban|routing_number|swift|swift_code|bic|payee|payee_name|account_holder|account_holder_name|beneficiary|beneficiary_name|ssn|tax_id|national_id)$/;

const NON_SECRET_COLON_PREFIXES = new Set([
  'sha256', 'sha512', 'sha384', 'sha1', 'md5', 'blake2b', 'blake3',
  'http', 'https', 'ftp', 'sftp', 'ssh', 'git', 'file', 'data', 'urn',
  'mailto', 'tel', 'ws', 'wss', 'docker', 'oci', 'ghcr', 'npm', 'pnpm',
  'node', 'ts', 'js', 'err', 'error', 'warn', 'info', 'debug', 'trace',
  'span', 'req', 'sess', 'task', 'mcp', 'konoha', 'agent', 'client',
  'child_spawn_verified', 'hmac-sha256', 'sha-256',
  'onnxruntime', 'provider', 'node_modules', 'package', 'module', 'stage', 'phase'
]);

const FILE_EXT_SUFFIX_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs|json|jsonl|md|py|go|rs|ya?ml|txt|log|sh|cmd|ps1|css|html|svelte|sql|xml|toml|ini|cfg)$/i;

export const SIBLING_LABEL_KEYS = new Set([
  'name', 'key', 'field', 'env', 'env_var', 'envVar', 'var', 'variable', 'header', 'param', 'parameter'
]);

export const SIBLING_VALUE_KEYS = [
  'value', 'val', 'raw', 'rawValue', 'raw_value', 'data', 'text', 'content', 'secret'
] as const;

export const PEM_PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[\s\S]*?)-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
export const ESCAPED_PEM_PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:\\r\\n|\\n|[^"'\s]){16,}-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

export const JWT_RE = /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{10,}(?![A-Za-z0-9_-])/g;

export const PROVIDER_TOKEN_RE = /(?<![A-Za-z0-9_])(?:sk-proj-[A-Za-z0-9_-]{16,}|sk-svcacct-[A-Za-z0-9_-]{16,}|sk-ant-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}|npm_[A-Za-z0-9]{20,}|pypi-[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{20,}|sbp_[A-Za-z0-9]{20,}|sb_secret_[A-Za-z0-9_-]{16,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|whsec_[A-Za-z0-9]{16,}|sk_live_[A-Za-z0-9]{16,}|rk_live_[A-Za-z0-9]{16,}|sq0csp-[A-Za-z0-9_-]{16,}|dop_v1_[a-f0-9]{32,}|shpat_[A-Fa-f0-9]{24,}|shpca_[A-Fa-f0-9]{24,}|shppa_[A-Fa-f0-9]{24,}|lin_api_[A-Za-z0-9]{20,}|dapi[a-f0-9]{32})(?![A-Za-z0-9_-])/g;

export const TELEGRAM_BOT_TOKEN_RE = /(?<![A-Za-z0-9_/:.-])\d{7,12}:[A-Za-z0-9_-]{30,60}(?![A-Za-z0-9_-])/g;
export const ID_DELIMITED_TOKEN_RE = /(?<![A-Za-z0-9_/:."'-])([A-Za-z0-9][A-Za-z0-9_.-]{2,31}):([A-Za-z0-9_+=/~-]{16,})(?![A-Za-z0-9_./:-])/g;

export const URL_CREDENTIAL_RE = /\b(https?|wss?|postgres(?:ql)?|mysql|mariadb|redis|rediss|mongodb(?:\+srv)?|amqp|amqps|ftp|sftp|smtp|smtps):\/\/([^:\s/@"'<>]+):([^@\s/"'<>]+)@/gi;

export const SENSITIVE_QUERY_PARAM_RE = /([?&](?:token|api[_-]?key|apikey|access_token|refresh_token|client_secret|secret|password|passwd|sig|signature|auth_token|session_token|x-api-key)=)([^&\s"'#<>]+)/gi;

export const AUTH_HEADER_LINE_RE = /((?:^|[\r\n]\s*)(?:proxy-)?authorization\s*:\s*(?:(?:bearer|basic|token|digest|apikey)\s+)?)([^\r\n]+)/gim;
export const SECRET_HEADER_LINE_RE = /((?:^|[\r\n]\s*)(?:set-cookie|cookie|x-api-key|x-auth-token|x-access-token|x-session-token)\s*:\s*)([^\r\n]+)/gim;

export const STANDALONE_BEARER_RE = /\b(Bearer\s+)([A-Za-z0-9._~+/=-]{8,})/gi;
export const STANDALONE_BASIC_RE = /\b(Basic\s+)([A-Za-z0-9+/]{12,}={0,2})/g;

export const JSON_KV_RE = /("([^"\\]{1,64})"\s*:\s*)"((?:\\.|[^"\\]){4,})"/g;
export const ESCAPED_JSON_KV_RE = /(\\"([^"\\]{1,64})\\"\s*:\s*\\")([^"\\]{4,})(\\")/g;
export const ENV_ASSIGNMENT_RE = /(?<![A-Za-z0-9_.-])([A-Za-z_][A-Za-z0-9_]{1,63})=((?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"'`;&|<>]{4,}))/g;

export const PII_EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
export const PII_PHONE_RE = /(?<![\w.-])(?:\+\d{1,3}[\s.-]?(?:\(\d{1,4}\)[\s.-]?)?\d{2,4}[\s.-]?\d{3,4}[\s.-]?\d{3,4}|\(\d{3}\)[\s.-]?\d{3}[\s.-]?\d{4}|\b\d{3}-\d{3}-\d{4}\b)(?!\w)/g;
export const PII_IBAN_RE = /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g;
export const PII_LABELED_BANK_RE = /((?:bank[_\s-]?account(?:[_\s-]?number)?|account[_\s-]?number|routing[_\s-]?number|iban)\s*[:=]\s*)([A-Za-z0-9][A-Za-z0-9 -]{5,33})/gi;
export const PII_LABELED_PAYEE_RE = /((?:payee(?:[_\s-]?name)?|account[_\s-]?holder(?:[_\s-]?name)?|beneficiary(?:[_\s-]?name)?)\s*[:=]\s*)([^\r\n,;"{}]{2,80})/gi;

export function normalizeKeyName(rawKey: string): string {
  return rawKey.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

export function isAlreadyRedactedPlaceholder(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (ALREADY_REDACTED_RE.test(trimmed)) return true;
  if (SHELL_VAR_REF_RE.test(trimmed)) return true;
  if (trimmed.includes(REDACTED_MARKER) && trimmed.replace(/\[REDACTED\]/g, '').trim().length === 0) return true;
  return false;
}

export function isBenignIdentifier(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (GIT_SHA_RE.test(trimmed)) return true;
  if (OCI_DIGEST_RE.test(trimmed)) return true;
  if (UUID_RE.test(trimmed)) return true;
  if (BENIGN_TRACE_ID_RE.test(trimmed)) return true;
  return false;
}

export function isSensitivePropertyKey(rawKey: string): boolean {
  const norm = normalizeKeyName(rawKey);
  if (!norm) return false;
  if (NON_SECRET_KEY_EXACT_RE.test(norm)) return false;
  if (NON_SECRET_KEY_SUFFIX_RE.test(norm)) return false;
  return SENSITIVE_KEY_EXACT_OR_SUFFIX_RE.test(norm);
}

export function isPiiPropertyKey(rawKey: string): boolean {
  const norm = normalizeKeyName(rawKey);
  if (!norm) return false;
  return PII_KEY_RE.test(norm);
}

export function shannonEntropy(text: string): number {
  if (!text) return 0;
  const freq = new Map<string, number>();
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  const len = text.length;
  for (const count of freq.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

export function looksLikeHighEntropySecret(value: string): boolean {
  if (value.length < 16) return false;
  if (isAlreadyRedactedPlaceholder(value) || isBenignIdentifier(value)) return false;
  const hasLower = /[a-z]/.test(value);
  const hasUpper = /[A-Z]/.test(value);
  const hasDigit = /\d/.test(value);
  const hasSymbol = /[_+=/~-]/.test(value);
  const classes = Number(hasLower) + Number(hasUpper) + Number(hasDigit) + Number(hasSymbol);
  if (classes < 2) return false;
  return shannonEntropy(value) >= 3.2;
}

export function isIdDelimitedSecret(prefix: string, secret: string): boolean {
  const lowerPrefix = prefix.toLowerCase();
  if (NON_SECRET_COLON_PREFIXES.has(lowerPrefix)) return false;
  if (FILE_EXT_SUFFIX_RE.test(prefix)) return false;
  if (isAlreadyRedactedPlaceholder(secret) || isBenignIdentifier(secret)) return false;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}$/i.test(prefix)) return false;
  // Pure alphabetic kebab-case or snake_case identifiers (e.g. `onnxruntime:onnxruntime-node`)
  // are package/symbol names, never high-entropy credentials.
  if (/^[A-Za-z]+(?:[-_][A-Za-z]+)*$/.test(secret)) return false;
  if (!/(?:\d|[+/=])/.test(secret)) return false;
  if (looksLikeHighEntropySecret(secret)) return true;
  if (/^[0-9a-f]{32,}$/i.test(secret) && /^(?:\d{5,}|(?:AC|SK|AP|CF|ID|USR|CLI|KEY|APP|BOT|ORG|ACC)[A-Za-z0-9_-]{2,})$/i.test(prefix)) {
    return true;
  }
  return false;
}

export function looksLikeStandaloneBearerSecret(token: string): boolean {
  if (isAlreadyRedactedPlaceholder(token)) return false;
  if (token.length >= 16) return true;
  return /[0-9._~+/=-]/.test(token) || (/[A-Z]/.test(token) && /[a-z]/.test(token));
}

export function looksLikeStandaloneBasicSecret(token: string): boolean {
  if (isAlreadyRedactedPlaceholder(token)) return false;
  if (token.endsWith('=')) return true;
  const hasUpper = /[A-Z]/.test(token);
  const hasLower = /[a-z]/.test(token);
  const hasDigitOrSym = /[0-9+/]/.test(token);
  return Number(hasUpper) + Number(hasLower) + Number(hasDigitOrSym) >= 2 && shannonEntropy(token) >= 3.1;
}
