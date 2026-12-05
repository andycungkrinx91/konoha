/**
 * Caps and exclusions for the native code-intelligence index.
 *
 * Every bound here exists to keep one `code_index` call from turning into an
 * unbounded scan of a user's filesystem. They are deliberately conservative:
 * the index is an accelerator, not an archive, and a truncated index that
 * says so beats an index that never finishes.
 */

// Never descend into these directory names at any depth. `bin` is deliberately
// absent: it is build output for .NET/Java (whose payloads are excluded by
// extension anyway) but real source in Node and shell projects, this one included.
export const EXCLUDED_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'vendor', 'dist', 'build', 'out',
  'target', 'coverage', '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache',
  '.vite', '.parcel-cache', 'test-results', 'playwright-report',
  '__pycache__', '.venv', 'venv', 'env', '.tox', '.mypy_cache', '.pytest_cache',
  'Pods', '.gradle', '.idea', '.vs', 'obj', '.terraform'
]);

// Binary and generated artifacts that would only pollute the index.
export const EXCLUDED_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.tiff', '.svg',
  '.mp4', '.mov', '.avi', '.mkv', '.webm', '.mp3', '.wav', '.flac', '.ogg',
  '.zip', '.tar', '.gz', '.bz2', '.xz', '.7z', '.rar', '.zst',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.exe', '.dll', '.so', '.dylib', '.o', '.a', '.obj', '.lib', '.wasm',
  '.class', '.jar', '.pyc', '.pyo', '.node',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.db', '.sqlite', '.sqlite3', '.db-wal', '.db-shm', '.log', '.map',
  '.lock', '.min.js', '.min.css', '.snap'
]);

// Files above this size are skipped: they are almost always generated,
// vendored, or data dumps, and one of them can dwarf the whole index.
export const MAX_FILE_BYTES = 1024 * 1024; // 1 MiB
export const MAX_FILES_PER_ROOT = 20000;
export const MAX_SYMBOLS_PER_FILE = 2000;
export const MAX_REFS_PER_FILE = 5000;

// Chunking: AST declarations are kept whole when small, split cleanly when large.
export const CHUNK_MAX_LINES = 40;
export const CHUNK_MAX_CHARS = 1800;
export const CHUNK_OVERLAP_LINES = 8;
export const CHUNK_TOKEN_TARGET = 420;
export const CHUNK_TOKEN_MIN = 80;
export const CONTENT_KINDS = new Set(['code', 'docs', 'config', 'test']);

// Query bounds.
export const SEARCH_MAX_HITS = 20;
export const SEARCH_SNIPPET_MAX_CHARS = 2000;
export const IMPACT_MAX_DEPTH = 3;
export const IMPACT_MAX_NODES = 200;

// Credential-bearing names and bloated machine lockfiles.
const SECRET_NAMES = /^(\.env(\..*)?|\.npmrc|\.netrc|\.pgpass|id_(rsa|dsa|ecdsa|ed25519)(\..*)?)$/i;
const SECRET_EXTENSIONS = new Set(['.pem', '.key', '.p12', '.pfx', '.keystore', '.jks', '.asc']);
export const EXCLUDED_BASENAMES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'shrinkwrap.yaml',
  'composer.lock',
  'cargo.lock',
  'gemfile.lock',
  'poetry.lock'
]);

export function isExcludedDir(name: string): boolean {
  return EXCLUDED_DIRS.has(name);
}

export function isExcludedFile(name: string): boolean {
  const lower = name.toLowerCase();
  if (SECRET_NAMES.test(name)) return true;
  if (EXCLUDED_BASENAMES.has(lower)) return true;
  for (const ext of EXCLUDED_EXTENSIONS) {
    if (lower.endsWith(ext)) return true;
  }
  const dot = lower.lastIndexOf('.');
  return dot >= 0 && SECRET_EXTENSIONS.has(lower.slice(dot));
}
