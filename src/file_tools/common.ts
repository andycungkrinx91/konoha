/**
 * Shared helpers for Konoha token-efficient file tools.
 * Pure Node.js replacement for file_tools/_common.py.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

interface DevPathsModule {
  PROJECT_ROOT?: string | null;
}

const devPaths = ((): DevPathsModule | null => {
  try {
    return require('../../bin/lib/paths') as DevPathsModule;
  } catch {
    return null;
  }
})();
const DEV_ROOT_DEFAULT: string | null = devPaths?.PROJECT_ROOT ?? null;

const SKIP_DIR_NAMES = new Set<string>([
  '.git', 'node_modules', 'dist', 'build', 'venv', '.venv',
  '__pycache__', '.tox', '.mypy_cache', '.pytest_cache', '.next',
  'coverage', '.nyc_output', 'target', 'go-dist', 'vendor',
  'references', '.turbo', '.cache', 'site-packages', 'third_party'
]);

const SKIP_FILE_NAMES = new Set<string>([
  'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'Cargo.lock',
  'poetry.lock', 'Gemfile.lock', 'composer.lock'
]);

const TEXT_EXTENSIONS = new Set<string>([
  '.py', '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.json', '.md',
  '.yaml', '.yml', '.toml', '.xml', '.html', '.css', '.scss', '.sass',
  '.less', '.vue', '.svelte', '.go', '.rs', '.java', '.kt', '.rb',
  '.php', '.sh', '.bash', '.zsh', '.sql', '.env', '.ini', '.cfg',
  '.conf', '.txt', '.rst', '.csv', '.graphql', '.proto'
]);

function stripWinPrefix(p: string): string;
function stripWinPrefix<T>(p: T): T;
function stripWinPrefix(p: unknown): unknown {
  if (!p || typeof p !== 'string') return p;
  const prefixes = ['\\\\?\\UNC\\', '\\\\?\\unc\\', '\\\\?\\', '//?/UNC/', '//?/unc/', '//?/', '\\??\\UNC\\', '\\??\\'];
  for (const prefix of prefixes) {
    if (p.startsWith(prefix)) {
      if (prefix.toLowerCase().includes('unc')) {
        return '\\\\' + p.substring(prefix.length);
      }
      return p.substring(prefix.length);
    }
  }
  return p;
}

function isIdeInstallationDir(dirPath: unknown): boolean {
  if (!dirPath) return false;
  const normPath = String(dirPath).replace(/\\/g, '/').toLowerCase();
  const forbidden = [
    '/appdata/local/programs/antigravity',
    '/program files/antigravity',
    '/program files (x86)/antigravity',
    '/antigravity ide',
    '/antigravity-ide'
  ];
  if (forbidden.some((x) => normPath.includes(x))) return true;

  try {
    const rawDir = String(dirPath);
    if (fs.existsSync(rawDir) && fs.statSync(rawDir).isDirectory()) {
      const entries = fs.readdirSync(rawDir).map((e) => e.toLowerCase());
      const hasIdeBin = entries.some((e) => [
        'antigravity ide.exe',
        'antigravity.exe',
        'antigravity ide.visualelementsmanifest.xml',
        'dxcompiler.dll'
      ].includes(e)) || (entries.includes('resources.pak') && entries.includes('v8_context_snapshot.bin'));
      if (hasIdeBin) return true;
    }
  } catch { /* intentional best-effort fallback: failure here must never crash the runtime */ }
  return false;
}

function norm(p: unknown): string {
  if (!p || typeof p !== 'string') return '';
  let cleaned = stripWinPrefix(p);
  cleaned = path.normalize(cleaned);
  cleaned = stripWinPrefix(cleaned);
  if (process.platform === 'win32') {
    cleaned = cleaned.toLowerCase();
  }
  return cleaned;
}

let _KONOHA_HOME: string | null = null;

// Extra project roots an operator opted into, path.delimiter-separated in
// KONOHA_ALLOWED_ROOTS (the same shape as KONOHA_ALLOWED_DB_ROOTS). Empty by
// default, so the boundary only widens for a root that is named explicitly.
// Resolve a path through symlinks, tolerating one that does not exist yet: fall
// back to resolving its deepest existing ancestor and re-appending the rest, so a
// path under a symlinked parent (macOS /var -> /private/var) still matches a root.
function realpathOrSelf(target: string): string {
  const resolved = path.resolve(target);
  try {
    return fs.realpathSync(resolved);
  } catch {
    try {
      return path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved));
    } catch {
      return resolved;
    }
  }
}

function getAllowedRoots(): string[] {
  const raw = process.env.KONOHA_ALLOWED_ROOTS;
  if (!raw || typeof raw !== 'string') return [];
  const roots: string[] = [];
  for (const part of raw.split(path.delimiter)) {
    const entry = part && part.trim();
    if (!entry) continue;
    let real: string;
    try {
      real = fs.realpathSync(path.resolve(entry));
    } catch {
      continue; // An entry that does not exist authorizes nothing.
    }
    roots.push(norm(stripWinPrefix(real)));
  }
  return roots;
}

function getKonohaHome(): string {
  const dynamicHome = process.env.HOME || process.env.USERPROFILE || os.homedir();
  const candidate = stripWinPrefix(path.resolve(path.normalize(path.join(dynamicHome, '.konoha'))));
  if (_KONOHA_HOME === null || !candidate.startsWith(_KONOHA_HOME)) {
    _KONOHA_HOME = candidate;
  }
  return candidate;
}

const TRUSTED_KONOHA_TASK_FILE_RE = /(?:^|\/)(?:\.konoha\/tmp|konoha-tmp)\/([a-zA-Z0-9_-]{1,32})\/([a-zA-Z0-9._-]{1,64})\/([a-zA-Z0-9._-]{1,96})\/scratch\/tasks\/([a-zA-Z0-9._-]{1,96})\/(walkthrough_todos\.json|status\.json|walkthrough\.md|compact_checkpoint\.json|plan\.md|final_report\.md)$/;

function isTrustedKonohaTaskReadPath(rawPath: unknown): boolean {
  if (!rawPath || typeof rawPath !== 'string') return false;
  if (rawPath.includes('\0')) return false;
  const trimmed = stripWinPrefix(rawPath.trim().replace(/^file:\/\//i, ''));
  if (!trimmed || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(trimmed)) return false;

  let expanded = trimmed;
  if (expanded.startsWith('~/') || expanded.startsWith('~\\')) {
    const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
    expanded = path.join(home, expanded.slice(2));
  }
  const normalizedFwd = path.resolve(expanded).replace(/\\/g, '/');
  if (!TRUSTED_KONOHA_TASK_FILE_RE.test(normalizedFwd)) {
    return false;
  }

  try {
    if (fs.existsSync(expanded)) {
      const lstat = fs.lstatSync(expanded);
      if (lstat.isSymbolicLink()) return false;
      const realFwd = stripWinPrefix(fs.realpathSync(expanded)).replace(/\\/g, '/');
      if (!TRUSTED_KONOHA_TASK_FILE_RE.test(realFwd)) return false;
    } else {
      const parentDir = path.dirname(expanded);
      if (fs.existsSync(parentDir)) {
        const lstatParent = fs.lstatSync(parentDir);
        if (lstatParent.isSymbolicLink()) return false;
      }
    }
  } catch {
    return false;
  }
  return true;
}

function assertWithinAllowed(resolvedPath: string, baseDir: string | null = null, devRoot: string | null = null): void {
  const cleanResolved = stripWinPrefix(resolvedPath);
  const cleanBaseDir = baseDir ? stripWinPrefix(baseDir) : null;
  const effectiveDevRoot = devRoot || DEV_ROOT_DEFAULT;

  if (isIdeInstallationDir(cleanResolved)) {
    throw new Error(`Access to IDE installation directory is forbidden: ${cleanResolved}`);
  }

  const normPath = norm(cleanResolved);
  if (isIdeInstallationDir(normPath)) {
    throw new Error(`Access to IDE installation directory is forbidden: ${cleanResolved}`);
  }

  // Verified read-only Konoha task coordination files (e.g. walkthrough_todos.json)
  if (isTrustedKonohaTaskReadPath(cleanResolved)) {
    return;
  }

  // Block sensitive Konoha key material even inside ~/.konoha
  const fwdPath = normPath.replace(/\\/g, '/');
  if (fwdPath.includes('/.konoha/keys/') || fwdPath.endsWith('/.konoha/keys')) {
    throw new Error(`Access to Konoha secret key directory is forbidden: ${cleanResolved}`);
  }

  // Konoha install directory — allowed for managed resources
  const normKonoha = norm(getKonohaHome());
  const sep = path.sep;
  if (normPath === normKonoha || normPath.startsWith(normKonoha + sep) || normPath.startsWith(normKonoha + '/')) {
    return;
  }

  // Dev repository root
  if (effectiveDevRoot) {
    const normDev = norm(effectiveDevRoot);
    if (normPath === normDev || normPath.startsWith(normDev + sep) || normPath.startsWith(normDev + '/')) {
      return;
    }
  }

  // Inside home-scoped agent scratch dirs
  const homeDir = os.homedir();
  const scratchPrefixes = [
    path.join(homeDir, '.gemini'),
    path.join(homeDir, '.claude'),
    path.join(homeDir, '.cursor'),
    path.join(homeDir, '.vscode'),
    path.join(homeDir, '.openai'),
    path.join(homeDir, '.windsurf'),
    path.join(homeDir, '.commandcode'),
    path.join(homeDir, '.opencode'),
    path.join(homeDir, '.config'),
    path.join(homeDir, '.codex'),
    path.join(homeDir, '.agents'),
    path.join(homeDir, '.claude.json'),
    path.join(homeDir, '.pi'),
    path.join(homeDir, '.omp')
  ];
  for (const p of scratchPrefixes) {
    const pNorm = norm(p);
    if (normPath === pNorm || normPath.startsWith(pNorm + sep) || normPath.startsWith(pNorm + '/')) {
      return;
    }
  }

  // Inside workspace root — if provided
  const workspace = cleanBaseDir || process.cwd();
  if (!workspace) return;
  let wsReal = stripWinPrefix(workspace);
  try {
    wsReal = fs.realpathSync(path.resolve(wsReal));
  } catch {
    wsReal = path.resolve(wsReal);
  }
  wsReal = stripWinPrefix(wsReal);
  const wsNorm = norm(wsReal);

  // macOS exposes /var as a symlink to /private/var, and the roots above are
  // realpath'd, so an input still carrying the unresolved form would not match
  // its own root. Compare both forms; a sibling still fails closed in both.
  const candidates = [normPath];
  const realNorm = norm(realpathOrSelf(cleanResolved));
  if (realNorm !== normPath) candidates.push(realNorm);
  const containedIn = (root: string, candidate: string): boolean => {
    const rel = path.relative(root, candidate);
    return !rel.startsWith('..') && !path.isAbsolute(rel);
  };

  if (candidates.some((candidate) => containedIn(wsNorm, candidate))) {
    return;
  }

  // Operator-allowlisted project roots, checked with the same containment rule
  // as the workspace so a sibling of a named root still fails closed.
  for (const allowed of getAllowedRoots()) {
    if (candidates.some((candidate) => containedIn(allowed, candidate))) {
      return;
    }
  }

  // Name the boundary and the remedy: a bare path leaves the reader with nothing
  // to act on, and this refusal is the most common report against the file tools.
  throw new Error(
    `Path outside workspace: ${cleanResolved}. `
    + `Allowed: the workspace root (${wsNorm}), any root named in KONOHA_ALLOWED_ROOTS, `
    + 'or a Konoha scratch directory. Set WORKSPACE_ROOT to the project, or add it to '
    + 'KONOHA_ALLOWED_ROOTS (path-delimiter separated) and restart the MCP server.'
  );
}

function resolvePath(rawPath: unknown, baseDir: string | null = null, devRoot: string | null = null): string {
  if (!rawPath || typeof rawPath !== 'string') {
    throw new Error('path is required');
  }
  let p = stripWinPrefix(rawPath);
  const cleanBaseDir = baseDir ? stripWinPrefix(baseDir) : null;
  const effectiveDevRoot = devRoot || DEV_ROOT_DEFAULT;

  if (p.startsWith('~/') || p === '~') {
    p = path.join(os.homedir(), p.substring(1));
  }

  let expanded: string;
  if (!path.isAbsolute(p)) {
    let base = cleanBaseDir && !isIdeInstallationDir(cleanBaseDir) ? cleanBaseDir : null;
    if (!base) {
      const cwd = process.cwd();
      base = !isIdeInstallationDir(cwd) ? cwd : os.homedir();
    }
    expanded = path.resolve(base, p);
  } else {
    expanded = path.resolve(p);
  }

  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(rawPath) && rawPath.includes('.konoha/tmp')) {
    throw new Error(`Path traversal forbidden in Konoha task path: ${rawPath}`);
  }
  let real: string;
  try {
    real = fs.realpathSync(expanded);
  } catch {
    real = expanded;
  }
  real = stripWinPrefix(real);
  assertWithinAllowed(real, cleanBaseDir, effectiveDevRoot);
  return real;
}

function isProbablyText(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  if (TEXT_EXTENSIONS.has(ext)) return true;
  if (ext === '') {
    const base = path.basename(filePath).toLowerCase();
    if (['dockerfile', 'makefile', 'readme', 'license', 'jenkinsfile', 'vagrantfile'].includes(base)) return true;
  }
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(1024);
    const bytesRead = fs.readSync(fd, buf, 0, 1024, 0);
    fs.closeSync(fd);
    for (let i = 0; i < bytesRead; i++) {
      if (buf[i] === 0) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function* walkFiles(
  dirPath: string,
  skipDirs: Set<string> = SKIP_DIR_NAMES,
  skipFiles: Set<string> = SKIP_FILE_NAMES
): Generator<string, void, unknown> {
  if (!fs.existsSync(dirPath)) return;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const name = entry.name;
    const fullPath = path.join(dirPath, name);
    if (entry.isDirectory()) {
      if (skipDirs.has(name) || name.startsWith('.')) continue;
      yield* walkFiles(fullPath, skipDirs, skipFiles);
    } else if (entry.isFile()) {
      if (skipFiles && skipFiles.has(name)) continue;
      yield fullPath;
    }
  }
}

export {
  SKIP_DIR_NAMES,
  SKIP_FILE_NAMES,
  TEXT_EXTENSIONS,
  TRUSTED_KONOHA_TASK_FILE_RE,
  stripWinPrefix,
  isIdeInstallationDir,
  isTrustedKonohaTaskReadPath,
  norm,
  assertWithinAllowed,
  resolvePath,
  isProbablyText,
  walkFiles
};
