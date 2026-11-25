/**
 * Konoha file-tools router — workspace-root detection and path allowlist.
 * Split out of file_tools_router.ts to keep each module under the line cap.
 */
'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import platform = require('./platform_utils');

// Support both dev (require bin/lib/paths) and deployed (~/.konoha/) contexts.
interface DevPaths {
  PROJECT_ROOT: string;
}
const devPaths = (() => {
  try { return require('../bin/lib/paths') as DevPaths; } catch (_) { return null; }
})();

type AnyRec = Record<string, unknown>;

// Allow paths under the Konoha install directory (~/\.konoha/).
// This ensures the MCP server can work on workspace-internal paths
// even when the IDE workspace is something else (e.g. a brain/session dir).
const HOME = os.homedir();
const KONOHA_DIR = path.join(HOME, '.konoha');
let konoHaReal: string | null = null;
try { konoHaReal = fs.realpathSync(KONOHA_DIR); } catch { konoHaReal = path.resolve(KONOHA_DIR); }
const KONOHA_DIR_NORM = platform.normPath(konoHaReal);

// In dev mode (running from the source repo rather than ~/.konoha/), the
// repository root is also an allowed root so tests and local dev against the
// repo itself are not rejected by the workspace guard.
const DEV_PROJECT_ROOT_NORM = devPaths ? platform.normPath(devPaths.PROJECT_ROOT) : null;

let workspaceRoot: string | null = null;

export function isIdeInstallationDirectory(dirPath: unknown): boolean {
  if (!dirPath || typeof dirPath !== 'string') return false;
  const norm = dirPath.replace(/\\/g, '/').toLowerCase();
  if (
    norm.includes('/appdata/local/programs/antigravity') ||
    norm.includes('/program files/antigravity') ||
    norm.includes('/program files (x86)/antigravity') ||
    norm.includes('/antigravity ide') ||
    norm.includes('/antigravity-ide')
  ) {
    return true;
  }
  try {
    if (fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory()) {
      const entries = fs.readdirSync(dirPath);
      const isIde = entries.some((f) => {
        const fl = f.toLowerCase();
        return (
          fl === 'antigravity ide.exe' ||
          fl === 'antigravity.exe' ||
          fl === 'antigravity ide.visualelementsmanifest.xml' ||
          fl === 'dxcompiler.dll'
        );
      }) || (entries.includes('resources.pak') && entries.includes('v8_context_snapshot.bin'));
      if (isIde) return true;
    }
  } catch { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }
  return false;
}

function _matchConversationWorkspace(mapping: AnyRec, convId: unknown): string | null {
  for (const [p, id] of Object.entries(mapping)) {
    if (id === convId && fs.existsSync(p) && !isIdeInstallationDirectory(p)) {
      return p;
    }
  }
  return null;
}

function _resolveAntigravityWorkspaceFromCache(cacheDir: string, convId: unknown): string | null {
  if (!convId) return null;
  const lastConvFile = path.join(cacheDir, 'last_conversations.json');
  if (!fs.existsSync(lastConvFile)) return null;
  try {
    const mapping = JSON.parse(fs.readFileSync(lastConvFile, 'utf8')) as AnyRec;
    return _matchConversationWorkspace(mapping, convId);
  } catch (_) { /* intentional best-effort fallback */ }
  return null;
}

export function detectWorkspaceRoot(): string | null {
  const envCandidates = [
    process.env.WORKSPACE_ROOT,
    process.env.KONOHA_WORKSPACE,
    process.env.PROJECT_DIR,
    process.env.INIT_CWD
  ];
  for (const c of envCandidates) {
    if (c && typeof c === 'string' && fs.existsSync(c) && !isIdeInstallationDirectory(c)) {
      return c;
    }
  }

  let curClient = '';
  try {
    const runtimeState = require('./mcp/runtime_state') as typeof import('./mcp/runtime_state');
    curClient = runtimeState.getActiveClient() || '';
  } catch (_) { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }

  if (curClient === 'antigravity') {
    const HOME2 = os.homedir();
    const convId = process.env.ANTIGRAVITY_CONVERSATION_ID;
    const cacheDirs = [
      path.join(HOME2, '.gemini', 'antigravity-cli', 'cache'),
      path.join(HOME2, '.gemini', 'antigravity-ide', 'cache')
    ];
    for (const cacheDir of cacheDirs) {
      const match = _resolveAntigravityWorkspaceFromCache(cacheDir, convId);
      if (match) return match;
    }
  }

  return null;
}

export function setWorkspaceRoot(root: unknown): void {
  if (root && isIdeInstallationDirectory(root)) {
    workspaceRoot = null;
    return;
  }
  workspaceRoot = root ? platform.stripWinExtendedPrefix(root as string) : null;
  try {
    const runtimeState = require('./mcp/runtime_state') as typeof import('./mcp/runtime_state');
    runtimeState.setWorkspaceRoot(workspaceRoot);
  } catch (_) { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }
}

export function getWorkspaceRoot(): string | null {
  let ws: string | null = null;
  if (workspaceRoot && !isIdeInstallationDirectory(workspaceRoot)) {
    ws = workspaceRoot;
  } else {
    const detected = detectWorkspaceRoot();
    if (detected && !isIdeInstallationDirectory(detected)) {
      workspaceRoot = detected;
      ws = detected;
    } else {
      const cwd = process.cwd();
      ws = !isIdeInstallationDirectory(cwd) ? cwd : os.homedir();
    }
  }
  return ws ? platform.stripWinExtendedPrefix(ws) : ws;
}

// Extra project roots an operator opted into, path.delimiter-separated in
// KONOHA_ALLOWED_ROOTS (the same shape as KONOHA_ALLOWED_DB_ROOTS). Empty by
// default, so the boundary only widens for a root that is named explicitly.
function getAllowedRoots(): string[] {
  const raw = process.env.KONOHA_ALLOWED_ROOTS;
  if (!raw || typeof raw !== 'string') return [];
  const roots: string[] = [];
  for (const part of raw.split(path.delimiter)) {
    const entry = part && part.trim();
    if (!entry) continue;
    let real: string;
    try {
      real = fs.realpathSync(path.resolve(platform.expandUser(entry)));
    } catch {
      continue; // An entry that does not exist authorizes nothing.
    }
    roots.push(platform.normPath(platform.stripWinExtendedPrefix(real)));
  }
  return roots;
}

// Resolve a path through symlinks, tolerating one that does not exist yet: fall
// back to resolving its deepest existing ancestor and re-appending the rest, so a
// path under a symlinked parent (macOS /var -> /private/var) still matches a root.
function realpathOrSelf(target: string): string {
  const resolved = path.resolve(target);
  try {
    return fs.realpathSync(resolved);
  } catch (_) {
    try {
      return path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved));
    } catch (_) {
      return resolved;
    }
  }
}

export function uriToPath(uri: string): string {
  const decoded = platform.uriToPath(uri);
  if (decoded === null) throw new Error('file URI could not be resolved to a path');
  return decoded;
}

export function resolveInputPath(rawPath: unknown): string {
  let p: unknown = rawPath;
  if (p && typeof p === 'object') {
    const po = p as AnyRec;
    p = po.path || po.file_path || po.filepath || po.dir_path || po.dir;
  }
  if (!p || typeof p !== 'string') {
    throw new Error('path is required');
  }
  const expanded = platform.expandUser(p);
  const base = getWorkspaceRoot() || process.cwd();
  const resolved = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(base, expanded);
  let real: string;
  try {
    real = fs.realpathSync(resolved);
  } catch {
    real = resolved;
  }
  real = platform.stripWinExtendedPrefix(real);
  assertWithinAllowed(real);
  return real;
}

/**
 * Allow a path if it's inside the workspace root, inside ~/.konoha/,
 * or inside any IDE agent scratch directory (~/.gemini/, ~/.claude/,
 * ~/.cursor/, etc).
 */
export function assertWithinAllowed(resolvedPath: string): void {
  const { isTrustedKonohaTaskReadPath } = require('./file_tools/common') as typeof import('./file_tools/common');
  const pathNorm = platform.normPath(resolvedPath);

  // Explicit block for IDE binary installation directory
  if (isIdeInstallationDirectory(resolvedPath) || isIdeInstallationDirectory(pathNorm)) {
    throw new Error(`Access to IDE installation directory is forbidden: ${resolvedPath}`);
  }

  // Verified read-only Konoha task coordination files (e.g. walkthrough_todos.json)
  if (isTrustedKonohaTaskReadPath(resolvedPath)) {
    return;
  }

  const fwdPath = pathNorm.replace(/\\/g, '/');
  if (fwdPath.includes('/.konoha/keys/') || fwdPath.endsWith('/.konoha/keys')) {
    throw new Error(`Access to Konoha secret key directory is forbidden: ${resolvedPath}`);
  }

  // Konoha install directory — always allowed
  if (pathNorm === KONOHA_DIR_NORM || pathNorm.startsWith(KONOHA_DIR_NORM + path.sep) || pathNorm.startsWith(KONOHA_DIR_NORM + '/')) {
    return;
  }

  // Dev repository root (source checkout) — allowed in dev mode only
  if (DEV_PROJECT_ROOT_NORM && (pathNorm === DEV_PROJECT_ROOT_NORM || pathNorm.startsWith(DEV_PROJECT_ROOT_NORM + path.sep) || pathNorm.startsWith(DEV_PROJECT_ROOT_NORM + '/'))) {
    return;
  }

  // Inside home-scoped agent scratch dirs — IDE internal caches
  //    These paths are used by tools like read_file_head to inspect
  //    output files written by agent sub-sessions (e.g. Gemini brain/,
  //    Claude sessions, Cursor .md files).
  const HOME3 = os.homedir();
  const SCRATCH_PREFIXES = [
    path.join(HOME3, '.gemini'),
    path.join(HOME3, '.claude'),
    path.join(HOME3, '.cursor'),
    path.join(HOME3, '.vscode'),
    path.join(HOME3, '.openai'),
    path.join(HOME3, '.windsurf'),
    path.join(HOME3, '.commandcode'),
    path.join(HOME3, '.opencode'),
    path.join(HOME3, '.config'),
    path.join(HOME3, '.codex'),
    path.join(HOME3, '.agents'),
    path.join(HOME3, '.claude.json'),
    path.join(HOME3, '.pi'),
    path.join(HOME3, '.omp'),
  ].map((d) => platform.normPath(d));
  for (const p of SCRATCH_PREFIXES) {
    if (pathNorm === p || pathNorm.startsWith(p + path.sep) || pathNorm.startsWith(p + '/')) {
      return;
    }
  }

  // Inside workspace root — if set
  const workspace = getWorkspaceRoot();
  if (!workspace) return;
  let wsReal: string;
  try {
    wsReal = fs.realpathSync(path.resolve(workspace));
  } catch {
    wsReal = path.resolve(workspace);
  }
  wsReal = platform.stripWinExtendedPrefix(wsReal);
  const wsNorm = platform.normPath(wsReal);

  // macOS exposes /var as a symlink to /private/var, and every root above is
  // realpath'd, so an input that still carries the unresolved form would never
  // match its own root. Compare both forms; containment must hold for the real
  // path, and a sibling of a named root still fails closed in both.
  const candidates = [pathNorm];
  const realNorm = platform.normPath(
    platform.stripWinExtendedPrefix(realpathOrSelf(resolvedPath))
  );
  if (realNorm !== pathNorm) candidates.push(realNorm);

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

  // Name the boundary and the remedy: a bare path leaves nothing to act on.
  throw new Error(
    `Path outside workspace: ${resolvedPath}. Allowed: the workspace root (${wsNorm}) or any root in KONOHA_ALLOWED_ROOTS. Set WORKSPACE_ROOT to the project, or add it to KONOHA_ALLOWED_ROOTS (path-delimiter separated) and restart the MCP server.`
  );
}

module.exports = {
  isIdeInstallationDirectory,
  detectWorkspaceRoot,
  setWorkspaceRoot,
  getWorkspaceRoot,
  uriToPath,
  resolveInputPath,
  assertWithinAllowed
};
