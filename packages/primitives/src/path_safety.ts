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
  '\\??\\'
] as const;

const SECRET_PART_PATTERNS: readonly RegExp[] = [
  /^\.env(?:\.|$)/i,
  /^secrets\.(?:ya?ml|json|toml|ini|env)$/i,
  /\.(?:tfvars|pem|key|p12|pfx)$/i,
  /^id_(?:rsa|ed25519|ecdsa|dsa)(?:\..*)?$/i,
  /^credentials(?:\.(?:json|ya?ml|toml|ini|txt|env|bak))?$/i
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

/** Return true when any path segment names a credential, private key, or `.env` file. */
export function isSecretFilePath(rawPath: unknown): boolean {
  if (typeof rawPath !== 'string') return false;
  const cleaned = stripWinExtendedPrefix(rawPath).trim().replace(/\\/g, '/');
  if (!cleaned) return false;
  if (cleaned.includes('/.konoha/keys/') || cleaned.endsWith('/.konoha/keys')) return true;

  const parts = cleaned.split('/').filter(Boolean);
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === '.npmrc' || lower === '.netrc') return true;
    if (SECRET_PART_PATTERNS.some((pattern) => pattern.test(lower))) return true;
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
