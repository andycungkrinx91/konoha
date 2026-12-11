/**
 * Konoha file-tools router — workspace-root detection and path allowlist.
 * Split out of file_tools_router.ts to keep each module under the line cap.
 */
'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import platform = require('@konoha/kernel');

// Support both dev (require bin/lib/paths) and deployed (~/.konoha/) contexts.
interface DevPaths {
  PROJECT_ROOT: string;
}
const devPaths = (() => {
  try { return require('../bin/lib/paths') as DevPaths; } catch (err) { platform.swallow(err, 'file_tools_router_paths:dev_paths'); return null; }
})();

type AnyRec = Record<string, unknown>;

// Allow paths under the Konoha install directory (~/\.konoha/).
// This ensures the MCP server can work on workspace-internal paths
// even when the IDE workspace is something else (e.g. a brain/session dir).
const _resolveHomeDir = (): string => process.env.HOME || process.env.USERPROFILE || os.homedir();
function _getKonohaDirNorm(): string {
  const raw = process.env.KONOHA_HOME
    ? path.resolve(process.env.KONOHA_HOME)
    : path.join(_resolveHomeDir(), '.konoha');
  let real: string;
  try { real = realpathOrSelf(raw); } catch { real = path.resolve(raw); }
  return platform.normPath(platform.stripWinExtendedPrefix(real));
}

// In dev mode (running from the source repo rather than ~/.konoha/), the
// repository root is also an allowed root so tests and local dev against the
// repo itself are not rejected by the workspace guard.
const DEV_PROJECT_ROOT_NORM = devPaths
  ? platform.normPath(platform.stripWinExtendedPrefix(realpathOrSelf(devPaths.PROJECT_ROOT)))
  : null;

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
  } catch (err) {
    platform.swallow(err, 'file_tools_router_paths:is_ide_dir');
  }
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
  } catch (err) {
    platform.swallow(err, 'file_tools_router_paths:antigravity_cache');
  }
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
    const runtimeState = require('@konoha/kernel') as typeof import('@konoha/kernel');
    curClient = runtimeState.getActiveClient() || '';
  } catch (err) {
    platform.swallow(err, 'file_tools_router_paths:active_client');
  }

  if (curClient === 'antigravity') {
    const HOME2 = _resolveHomeDir();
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
    const runtimeState = require('@konoha/kernel') as typeof import('@konoha/kernel');
    runtimeState.setWorkspaceRoot(workspaceRoot);
  } catch (err) {
    platform.swallow(err, 'file_tools_router_paths:set_workspace_root');
  }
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
      ws = !isIdeInstallationDirectory(cwd) ? cwd : _resolveHomeDir();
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

// Shared symlink + ancestor resolution lives in ./file_tools/common so
// symlinked workspaces and dangling symlink escapes behave identically.
function realpathOrSelf(target: string): string {
  const common = require('./file_tools/common') as typeof import('./file_tools/common');
  return common.realpathOrSelf(target);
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
    real = realpathOrSelf(resolved);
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
  const { isTrustedKonohaTaskReadPath, assertNotSecretPath } = require('./file_tools/common') as typeof import('./file_tools/common');
  const pathNorm = platform.normPath(resolvedPath);
  const realResolved = platform.stripWinExtendedPrefix(realpathOrSelf(resolvedPath));
  const realNorm = platform.normPath(realResolved);

  // Explicit block for IDE binary installation directory
  if (
    isIdeInstallationDirectory(resolvedPath) ||
    isIdeInstallationDirectory(pathNorm) ||
    isIdeInstallationDirectory(realResolved) ||
    isIdeInstallationDirectory(realNorm)
  ) {
    throw new Error(`Access to IDE installation directory is forbidden: ${resolvedPath}`);
  }

  assertNotSecretPath(resolvedPath);
  if (realResolved !== resolvedPath) {
    assertNotSecretPath(realResolved);
  }

  // Verified read-only Konoha task coordination files (e.g. walkthrough_todos.json)
  if (isTrustedKonohaTaskReadPath(resolvedPath)) {
    return;
  }

  for (const fwdPath of [pathNorm.replace(/\\/g, '/'), realNorm.replace(/\\/g, '/')]) {
    if (fwdPath.includes('/.konoha/keys/') || fwdPath.endsWith('/.konoha/keys')) {
      throw new Error(`Access to Konoha secret key directory is forbidden: ${resolvedPath}`);
    }
  }

  const containedIn = (root: string, candidate: string): boolean => {
    const rel = path.relative(root, candidate);
    return rel !== '..' && !rel.startsWith('..' + path.sep) && !rel.startsWith('../') && !path.isAbsolute(rel);
  };

  // Konoha install directory — always allowed for managed resources (tmp, tasks, skills),
  // but deny vault/db/key/config secrets even when KONOHA_HOME uses a custom directory name.
  const konohaDirNorm = _getKonohaDirNorm();
  if (containedIn(konohaDirNorm, realNorm)) {
    const relKonoha = path.relative(konohaDirNorm, realNorm).replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
    if (
      relKonoha === 'config.json'
      || relKonoha === '.vault_key'
      || relKonoha === '.vault_salt'
      || relKonoha === '.session_token'
      || relKonoha === 'keys'
      || relKonoha.startsWith('keys/')
      || relKonoha.startsWith('vault')
      || /^[^/]*\.db(?:[-.]|$)/.test(relKonoha)
    ) {
      throw new Error(`Access to secret or credential file is forbidden: ${resolvedPath}`);
    }
    return;
  }

  // Dev repository root (source checkout) — allowed in dev mode only
  if (DEV_PROJECT_ROOT_NORM && containedIn(DEV_PROJECT_ROOT_NORM, realNorm)) {
    return;
  }

  // Inside home-scoped agent scratch dirs — IDE internal caches
  //    These paths are used by tools like read_file_head to inspect
  //    output files written by agent sub-sessions (e.g. Gemini brain/,
  //    Claude sessions, Cursor .md files).
  const HOME3 = _resolveHomeDir();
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
  ].map((d) => platform.normPath(platform.stripWinExtendedPrefix(realpathOrSelf(d))));
  for (const p of SCRATCH_PREFIXES) {
    if (containedIn(p, realNorm)) {
      return;
    }
  }

  // Inside workspace root — require configured workspace instead of failing open
  const workspace = getWorkspaceRoot();
  if (!workspace) {
    throw new Error('Workspace root is not configured; refusing fail-open file access.');
  }
  const wsReal = platform.stripWinExtendedPrefix(realpathOrSelf(path.resolve(workspace)));
  const wsNorm = platform.normPath(wsReal);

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
