/**
 * Shared helpers for Konoha token-efficient file tools.
 * Pure Node.js replacement for file_tools/_common.py.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isProtectedKonohaHomeRelative, isSecretFilePath } from '@konoha/primitives';
import { loadBinPathsOptional } from '../host_bridges.js';
import { loadKernelSwallow } from '../workspace_bridge.js';

const swallow = loadKernelSwallow();

const devPaths = loadBinPathsOptional();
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
  } catch (err) {
    swallow(err, 'file_tools_common:is_ide_install_dir');
  }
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
function _resolveDanglingSymlinkTarget(startPath: string): string {
  let current = startPath;
  const seen = new Set<string>();
  for (let hop = 0; hop < 8 && !seen.has(current); hop++) {
    seen.add(current);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(current);
    } catch {
      return current;
    }
    if (!st.isSymbolicLink()) return current;
    const rawTarget = fs.readlinkSync(current);
    current = path.isAbsolute(rawTarget) ? path.resolve(rawTarget) : path.resolve(path.dirname(current), rawTarget);
  }
  return current;
}

// Resolve a path through symlinks, tolerating paths that do not exist yet:
// follow any dangling symlink target first, then walk up to the deepest
// existing ancestor and re-append the missing tail segments.
function realpathOrSelf(target: string): string {
  const initial = _resolveDanglingSymlinkTarget(path.resolve(target));
  try {
    return fs.realpathSync(initial);
  } catch {
    const tail: string[] = [];
    let cur = initial;
    for (let depth = 0; depth < 64; depth++) {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      tail.unshift(path.basename(cur));
      cur = parent;
      if (fs.existsSync(cur)) {
        try {
          return path.join(fs.realpathSync(cur), ...tail);
        } catch {
          return initial;
        }
      }
    }
    return initial;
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
  const raw = process.env.KONOHA_HOME
    ? path.resolve(process.env.KONOHA_HOME)
    : path.join(process.env.HOME || process.env.USERPROFILE || os.homedir(), '.konoha');
  const candidate = stripWinPrefix(realpathOrSelf(path.normalize(raw)));
  _KONOHA_HOME = candidate;
  return candidate;
}

const TRUSTED_KONOHA_TASK_FILE_RE = /(?:^|\/)(?:\.konoha\/tmp|konoha-tmp)\/([a-zA-Z0-9_-]{1,32})\/([a-zA-Z0-9._-]{1,64})\/([a-zA-Z0-9._-]{1,96})\/scratch\/tasks\/([a-zA-Z0-9._-]{1,96})\/(walkthrough_todos\.json|status\.json|walkthrough\.md|compact_checkpoint\.json|plan\.md|final_report\.md)$/;
const SCOPED_KONOHA_SCRATCH_FILE_RE = /(?:^|\/)(?:\.konoha\/tmp|konoha-tmp)\/([a-zA-Z0-9_-]{1,32})\/([a-zA-Z0-9._-]{1,64})\/([a-zA-Z0-9._-]{1,96})\/scratch\/.+\.(?:json|jsonl|md|txt|log|csv|ya?ml|xml|diff|patch)$/i;

function isScopedSessionScratchReadPath(
  rawPath: unknown,
  opts: { sessionId?: string | null } = {}
): boolean {
  if (!rawPath || typeof rawPath !== 'string' || rawPath.includes('\0')) return false;
  const trimmed = stripWinPrefix(rawPath.trim().replace(/^file:\/\//i, ''));
  if (!trimmed || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(trimmed)) return false;

  let expanded = trimmed;
  if (expanded.startsWith('~/') || expanded.startsWith('~\\')) {
    const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
    expanded = path.join(home, expanded.slice(2));
  }
  const normalizedFwd = path.resolve(expanded).replace(/\\/g, '/');
  if (isSecretFilePath(normalizedFwd)) return false;
  const match = normalizedFwd.match(SCOPED_KONOHA_SCRATCH_FILE_RE);
  if (!match) return false;
  if (opts.sessionId && opts.sessionId.trim() && match[3] !== opts.sessionId.trim()) {
    return false;
  }

  try {
    if (fs.existsSync(expanded)) {
      if (fs.lstatSync(expanded).isSymbolicLink()) return false;
      const realFwd = stripWinPrefix(fs.realpathSync(expanded)).replace(/\\/g, '/');
      if (isSecretFilePath(realFwd)) return false;
      const realMatch = realFwd.match(SCOPED_KONOHA_SCRATCH_FILE_RE);
      if (!realMatch) return false;
      if (opts.sessionId && opts.sessionId.trim() && realMatch[3] !== opts.sessionId.trim()) return false;
    } else {
      const parentDir = path.dirname(expanded);
      if (fs.existsSync(parentDir) && fs.lstatSync(parentDir).isSymbolicLink()) return false;
    }
  } catch (err) {
    swallow(err, 'file_tools_common:scoped_scratch_read_path');
    return false;
  }
  return true;
}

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
  } catch (err) {
    swallow(err, 'file_tools_common:trusted_task_read_path');
    return false;
  }
  return true;
}

function assertNotSecretPath(targetPath: string): void {
  if (isSecretFilePath(targetPath)) {
    throw new Error(
      `Access to secret or credential file is forbidden: ${targetPath}. `
      + 'Safe alternative: use konoha vault_list / vault_run for brokered credential use without reading raw secret files.'
    );
  }
}

function _isAllowedDirectory(dir: string, baseDir: string | null, devRoot: string | null): boolean {
  if (!fs.existsSync(dir)) return false;
  try {
    if (!fs.statSync(dir).isDirectory()) return false;
    assertWithinAllowed(dir, baseDir, devRoot);
    return true;
  } catch (err) {
    swallow(err, 'file_tools_common:is_allowed_directory');
    return false;
  }
}

function _resolveSuggestedListingDir(targetPath: string, baseDir: string | null = null, devRoot: string | null = null): string {
  const cleanTarget = stripWinPrefix(targetPath);
  const fallback = baseDir ? stripWinPrefix(baseDir) : (devRoot ? stripWinPrefix(devRoot) : process.cwd());
  let cur = path.dirname(cleanTarget);
  for (let depth = 0; depth < 32 && cur && cur !== path.dirname(cur); depth++) {
    if (_isAllowedDirectory(cur, baseDir, devRoot)) return cur;
    if (fs.existsSync(cur)) break;
    cur = path.dirname(cur);
  }
  return fallback;
}

function buildMissingPathHint(
  targetPath: string,
  kind: 'file' | 'directory' | 'path' = 'path',
  baseDir: string | null = null,
  devRoot: string | null = null
): string {
  const label = kind === 'directory' ? 'Directory' : (kind === 'file' ? 'File' : 'Path');
  const suggestedDir = _resolveSuggestedListingDir(targetPath, baseDir, devRoot);
  return (
    `${label} not found: ${targetPath}. Do NOT fall back to shell find/ls/cat/grep (even with rtk). `
    + `List existing project files with konoha.find_files_clean({ dir: ${JSON.stringify(suggestedDir)}, limit: 50 }) or retry with a valid path.`
  );
}

function buildNotDirectoryHint(targetPath: string): string {
  return (
    `Path is a directory, not a file: ${targetPath}. `
    + `Inspect directory entries with konoha.find_files_clean({ dir: ${JSON.stringify(targetPath)}, limit: 50 }) `
    + `or konoha.get_file_structure({ path: ${JSON.stringify(targetPath)} }).`
  );
}

function assertWithinAllowed(resolvedPath: string, baseDir: string | null = null, devRoot: string | null = null): void {
  const cleanResolved = stripWinPrefix(resolvedPath);
  const cleanBaseDir = baseDir ? stripWinPrefix(baseDir) : null;
  const effectiveDevRoot = devRoot || DEV_ROOT_DEFAULT;
  const realResolved = stripWinPrefix(realpathOrSelf(cleanResolved));
  const normPath = norm(cleanResolved);
  const realNorm = norm(realResolved);

  if (isIdeInstallationDir(cleanResolved) || isIdeInstallationDir(normPath) || isIdeInstallationDir(realResolved) || isIdeInstallationDir(realNorm)) {
    throw new Error(`Access to IDE installation directory is forbidden: ${cleanResolved}`);
  }

  assertNotSecretPath(cleanResolved);
  if (realResolved !== cleanResolved) {
    assertNotSecretPath(realResolved);
  }

  // Verified read-only Konoha task coordination & scoped session scratch files
  if (isTrustedKonohaTaskReadPath(cleanResolved) || isScopedSessionScratchReadPath(cleanResolved)) {
    return;
  }

  // Block sensitive Konoha key material even inside ~/.konoha
  for (const candidateFwd of [normPath.replace(/\\/g, '/'), realNorm.replace(/\\/g, '/')]) {
    if (candidateFwd.includes('/.konoha/keys/') || candidateFwd.endsWith('/.konoha/keys')) {
      throw new Error(`Access to Konoha secret key directory is forbidden: ${cleanResolved}`);
    }
  }

  const containedIn = (root: string, candidate: string): boolean => {
    const rel = path.relative(root, candidate);
    return rel !== '..' && !rel.startsWith('..' + path.sep) && !rel.startsWith('../') && !path.isAbsolute(rel);
  };

  // Konoha install directory — allowed for managed resources (tmp, tasks, skills),
  // but deny vault/db/key/config secrets even when KONOHA_HOME uses a custom directory name.
  const normKonoha = norm(getKonohaHome());
  if (containedIn(normKonoha, realNorm)) {
    const relKonoha = path.relative(normKonoha, realNorm);
    if (isProtectedKonohaHomeRelative(relKonoha)) {
      throw new Error(`Access to secret or credential file is forbidden: ${cleanResolved}`);
    }
    return;
  }

  // Dev repository root
  if (effectiveDevRoot) {
    const normDev = norm(stripWinPrefix(realpathOrSelf(path.resolve(stripWinPrefix(effectiveDevRoot)))));
    if (containedIn(normDev, realNorm)) {
      return;
    }
  }

  // Inside home-scoped agent scratch dirs
  const homeDir = process.env.HOME || process.env.USERPROFILE || os.homedir();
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
    const pNorm = norm(stripWinPrefix(realpathOrSelf(p)));
    if (containedIn(pNorm, realNorm)) {
      return;
    }
  }

  // Inside workspace root — require configured workspace instead of failing open
  const workspace = cleanBaseDir || process.cwd();
  if (!workspace) {
    throw new Error('Workspace root is not configured; refusing fail-open file access.');
  }
  const wsReal = stripWinPrefix(realpathOrSelf(path.resolve(stripWinPrefix(workspace))));
  const wsNorm = norm(wsReal);

  // Enforce containment strictly on realNorm so symlinks inside the workspace
  // cannot escape outside wsNorm (macOS /var -> /private/var still matches
  // because both wsNorm and realNorm are realpath'd).
  if (containedIn(wsNorm, realNorm)) {
    return;
  }

  // Operator-allowlisted project roots, checked with the same containment rule
  // as the workspace so a sibling of a named root still fails closed.
  for (const allowed of getAllowedRoots()) {
    if (containedIn(allowed, realNorm)) {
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

  if (p.startsWith('~/') || p.startsWith('~\\') || p === '~') {
    const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
    p = path.join(home, p.substring(1));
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
    real = realpathOrSelf(expanded);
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
  } catch (err) {
    swallow(err, 'file_tools_common:is_probably_text');
    return false;
  }
}

function* walkFiles(
  dirPath: string,
  skipDirs: Set<string> = SKIP_DIR_NAMES,
  skipFiles: Set<string> = SKIP_FILE_NAMES
): Generator<string, void, unknown> {
  if (!fs.existsSync(dirPath)) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch (err) {
    swallow(err, 'file_tools_common:walk_readdir');
    return;
  }
  for (const entry of entries) {
    const name = entry.name;
    const fullPath = path.join(dirPath, name);
    if (entry.isDirectory()) {
      if (skipDirs.has(name) || name.startsWith('.')) continue;
      yield* walkFiles(fullPath, skipDirs, skipFiles);
    } else if (entry.isFile()) {
      if ((skipFiles && skipFiles.has(name)) || isSecretFilePath(fullPath)) continue;
      const normKonoha = norm(getKonohaHome());
      const normFull = norm(stripWinPrefix(fullPath));
      const relKonoha = path.relative(normKonoha, normFull);
      if (relKonoha && relKonoha !== '..' && !relKonoha.startsWith('..' + path.sep) && !relKonoha.startsWith('../') && !path.isAbsolute(relKonoha) && isProtectedKonohaHomeRelative(relKonoha)) {
        continue;
      }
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
  isScopedSessionScratchReadPath,
  isSecretFilePath,
  isProtectedKonohaHomeRelative,
  assertNotSecretPath,
  buildMissingPathHint,
  buildNotDirectoryHint,
  norm,
  realpathOrSelf,
  assertWithinAllowed,
  resolvePath,
  isProbablyText,
  walkFiles
};
