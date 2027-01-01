/**
 * packages/primitives/src/path_safety.ts — pure lexical path-safety primitives.
 *
 * Layer: primitives (ADR-0001) — zero filesystem I/O, zero upward dependencies.
 */

const WIN_EXTENDED_PREFIXES = [
  '\\\\?\\UNC\\',
  '\\\\?\\unc\\',
  '\\\\?\\',
  '//?/UNC/',
  '//?/unc/',
  '//?/',
  '\\??\\UNC\\',
  '\\??\\unc\\',
  '\\??\\'
] as const;

/** Canonical regex source matching vault files/directories inside Konoha home (`.vault*` and `vault*`). */
export const KONOHA_VAULT_ENTRY_SOURCE = '\\.?vault[^/]*';

/** Canonical matcher for dot-prefixed `.vault*` secret files (`.vault_key`, `.vault_key.dpapi`, `.vault_passphrase.json`, `.vault_key_mode.json`, `.vault_key.bak`, `.vault_passphrase.json.bak`). */
export const DOT_VAULT_FILE_RE = /^\.vault[^/]*$/i;

const KONOHA_HOME_PROTECTED_RE = new RegExp(
  `^(?:(?:config\\.json|\\.session_token)(?:\\/|$)|keys(?:\\/|$)|tmp\\/leak_latches(?:\\/|$)|${KONOHA_VAULT_ENTRY_SOURCE}(?:\\/|$)|[^/]*\\.db(?:[-.]|$))`,
  'i'
);

/** Return true when a path relative to `~/.konoha` / `KONOHA_HOME` targets protected vault, key, DB, or config files. */
export function isProtectedKonohaHomeRelative(relPath: string): boolean {
  const rel = relPath.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  if (!rel) return false;
  return KONOHA_HOME_PROTECTED_RE.test(rel);
}

const SECRET_PART_PATTERNS: readonly RegExp[] = [
  /^\.env(?:\.|$)/i,
  /^secrets\.(?:ya?ml|json|toml|ini|env)$/i,
  /\.(?:tfvars|pem|key|p12|pfx|jks|keystore|p8|ppk|ovpn)$/i,
  /^id_(?:rsa|ed25519|ecdsa|dsa)(?:$|\.(?!pub$).*)/i,
  /^credentials(?:\.(?:json|ya?ml|toml|ini|txt|env|bak))?$/i,
  /^konoha\.db(?:[-.].*)?$/i,
  /\.db\.backup/i,
  /^kubeconfig(?:\..+)?$/i,
  /\.kubeconfig$/i,
  DOT_VAULT_FILE_RE
];

const SECRET_EXACT_NAMES = new Set<string>([
  '.npmrc',
  '.netrc',
  '.git-credentials',
  '.pypirc',
  '.vault_key',
  '.vault_salt',
  '.session_token',
  '.fingerprint_key'
]);

const SECRET_PATH_PATTERNS: readonly RegExp[] = [
  new RegExp(
    `(?:^|\\/)\\.konoha\\/(?:keys(?:\\/|$)|tmp\\/leak_latches(?:\\/|$)|${KONOHA_VAULT_ENTRY_SOURCE}(?:\\/|$)|\\.session_token(?:\\/|$)|config\\.json(?:\\/|$)|[^/]*\\.db(?:[^/]*)(?:\\/|$))`,
    'i'
  ),
  /(?:^|\/)\.kube\/config(?:\/|$)/i,
  /(?:^|\/)\.aws(?:\/|$)/i,
  /(?:^|\/)\.docker\/config\.json(?:\/|$)/i,
  /(?:^|\/)\.gnupg(?:\/|$)/i,
  /(?:^|\/)\.config\/(?:gh|gcloud)(?:\/|$)/i,
  /(?:^|\/)proc\/(?:self|\d+)\/environ(?:\/|$)/i
];

/** Strip Windows extended-length (`\\?\`, `//?/`, `\??\`) path prefixes. */
export function stripWinExtendedPrefix(rawPath: string): string {
  for (const prefix of WIN_EXTENDED_PREFIXES) {
    if (rawPath.startsWith(prefix)) {
      if (prefix.toLowerCase().includes('unc')) {
        return '\\\\' + rawPath.substring(prefix.length);
      }
      return rawPath.substring(prefix.length);
    }
  }
  return rawPath;
}

/** Return true if a raw path carries NUL bytes or explicit `..` traversal segments. */
export function hasPathTraversalSegment(rawPath: unknown): boolean {
  if (typeof rawPath !== 'string' || !rawPath) return false;
  if (rawPath.includes('\0')) return true;
  return /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(rawPath);
}

/** Return true when any path or segment names a vault, credential, private key, or `.env` file. */
export function isSecretFilePath(rawPath: unknown): boolean {
  if (typeof rawPath !== 'string') return false;
  const cleaned = stripWinExtendedPrefix(rawPath).trim().replace(/\\/g, '/').replace(/\/+/g, '/');
  if (!cleaned) return false;

  const collapsedSegs = normalizePosixSegments(cleaned);
  const collapsed = (cleaned.startsWith('/') ? '/' : '') + collapsedSegs.join('/');
  const candidates = collapsed && collapsed !== cleaned ? [cleaned, collapsed] : [cleaned];

  for (const candidate of candidates) {
    if (SECRET_PATH_PATTERNS.some((pattern) => pattern.test(candidate))) return true;
    if (/(?:^|\/)\.ssh(?:\/|$)/i.test(candidate) && !/\.pub$/i.test(candidate)) return true;

    const parts = candidate.split('/').filter(Boolean);
    for (const part of parts) {
      const lower = part.toLowerCase();
      if (SECRET_EXACT_NAMES.has(lower)) return true;
      if (SECRET_PART_PATTERNS.some((pattern) => pattern.test(lower))) return true;
    }
  }
  return false;
}

function normalizePosixSegments(rawPath: string): string[] {
  const cleaned = stripWinExtendedPrefix(rawPath).replace(/\\/g, '/');
  const out: string[] = [];
  for (const seg of cleaned.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') {
        out.pop();
      } else {
        out.push('..');
      }
      continue;
    }
    out.push(seg);
  }
  return out;
}

/**
 * Normalize and validate a relative path so it cannot escape its base directory.
 * Rejects empty strings, NUL bytes, drive-qualified/absolute paths, and `..` escapes.
 */
export function assertSafeRelativePath(relPath: unknown): string {
  if (typeof relPath !== 'string' || !relPath.trim()) {
    throw new Error('Relative path must be a non-empty string.');
  }
  if (relPath.includes('\0')) {
    throw new Error('Relative path contains forbidden NUL byte.');
  }
  const cleaned = stripWinExtendedPrefix(relPath.trim()).replace(/\\/g, '/');
  if (cleaned.startsWith('/') || /^[a-zA-Z]:/.test(cleaned)) {
    throw new Error(`Expected relative path, received absolute path: ${relPath}`);
  }
  const segments = normalizePosixSegments(cleaned);
  if (segments.length === 0 || segments[0] === '..') {
    throw new Error(`Relative path escapes root boundary: ${relPath}`);
  }
  return segments.join('/');
}

/**
 * Pure lexical containment check verifying `candidatePath` resides inside `rootPath`.
 * Callers requiring symlink resolution should apply `realpath` prior to calling this.
 */
export function isPathWithinRoot(
  rootPath: string,
  candidatePath: string,
  caseInsensitive = false
): boolean {
  if (!rootPath || !candidatePath) return false;
  if (rootPath.includes('\0') || candidatePath.includes('\0')) return false;

  const normRootRaw = stripWinExtendedPrefix(rootPath).replace(/\\/g, '/');
  const normCandRaw = stripWinExtendedPrefix(candidatePath).replace(/\\/g, '/');
  if (normRootRaw.startsWith('/') !== normCandRaw.startsWith('/')) return false;

  const rootSegs = normalizePosixSegments(normRootRaw);
  const candSegs = normalizePosixSegments(normCandRaw);
  if (candSegs.length < rootSegs.length) return false;

  for (let i = 0; i < rootSegs.length; i++) {
    const a = caseInsensitive ? rootSegs[i].toLowerCase() : rootSegs[i];
    const b = caseInsensitive ? candSegs[i].toLowerCase() : candSegs[i];
    if (a !== b) return false;
  }
  return true;
}
