/**
 * src/workspace_pkg.ts — resolve compiled `@konoha/*` workspace packages across
 * pnpm-linked checkouts and unpacked npm tarballs / `~/.konoha` mirrors.
 */

import * as fs from 'node:fs';
const Module = require('node:module') as { _resolveFilename?: (req: string, parent: unknown, isMain: boolean, opts?: unknown) => string; [key: symbol]: unknown };
import * as path from 'node:path';

const WORKSPACE_MAP: Record<string, string[]> = {
  '@konoha/contracts': ['packages', 'contracts'],
  '@konoha/primitives': ['packages', 'primitives'],
  '@konoha/motion': ['packages', 'motion'],
  '@konoha/kernel': ['packages', 'kernel'],
  '@konoha/domain': ['packages', 'domain'],
  '@konoha/adapters': ['packages', 'adapters'],
  '@konoha/cli': ['apps', 'cli'],
  '@konoha/mcp-server': ['apps', 'mcp-server']
};

const HOOK_KEY = Symbol.for('konoha.workspace_pkg.resolve_hook');

function findWorkspaceRoot(startDir: string): string | null {
  let cur = path.resolve(startDir);
  for (let i = 0; i < 6; i += 1) {
    if (fs.existsSync(path.join(cur, 'packages', 'kernel', 'dist', 'index.js'))) return cur;
    if (fs.existsSync(path.join(cur, 'apps', 'cli', 'dist', 'index.js'))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function installWorkspaceResolveFallback(rootDir: string): void {
  if (Module[HOOK_KEY] || typeof Module._resolveFilename !== 'function') return;
  const origResolve = Module._resolveFilename;
  Module._resolveFilename = function resolveWithWorkspaceFallback(
    request: string,
    parent: unknown,
    isMain: boolean,
    options?: unknown
  ): string {
    try {
      return origResolve.call(this, request, parent, isMain, options);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException | null)?.code === 'MODULE_NOT_FOUND' && request.startsWith('@konoha/')) {
        const parts = request.split('/');
        const pkgName = `${parts[0]}/${parts[1]}`;
        const wsSegs = WORKSPACE_MAP[pkgName];
        if (wsSegs) {
          const subpath = parts.slice(2);
          const candidate = subpath.length > 0
            ? path.join(rootDir, ...wsSegs, 'dist', ...subpath)
            : path.join(rootDir, ...wsSegs, 'dist', 'index.js');
          if (fs.existsSync(candidate)) return candidate;
          if (fs.existsSync(`${candidate}.js`)) return `${candidate}.js`;
        }
      }
      throw err;
    }
  };
  Module[HOOK_KEY] = true;
}

export function loadWorkspacePackage<T>(packageName: string, workspaceDirName: string): T {
  const rootDir = findWorkspaceRoot(__dirname);
  if (rootDir) installWorkspaceResolveFallback(rootDir);
  try {
    return require(packageName) as T;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'MODULE_NOT_FOUND') {
      const segments = workspaceDirName.includes('/') || workspaceDirName.includes('\\')
        ? workspaceDirName.split(/[/\\]+/).filter(Boolean)
        : ['packages', workspaceDirName];
      const subpath = packageName.startsWith('@konoha/') ? packageName.split('/').slice(2) : [];
      const relParts = subpath.length > 0 ? ['dist', ...subpath] : ['dist', 'index.js'];
      const rawCandidates = [
        ...(rootDir ? [path.resolve(rootDir, ...segments, ...relParts)] : []),
        path.resolve(__dirname, ...segments, ...relParts),
        path.resolve(__dirname, '..', ...segments, ...relParts),
        path.resolve(__dirname, '..', '..', ...segments, ...relParts)
      ];
      const candidates = rawCandidates.flatMap((c) => (
        subpath.length > 0 && !c.endsWith('.js') ? [`${c}.js`, c] : [c]
      ));
      const distEntry = candidates.find((p) => fs.existsSync(p)) || candidates[0];
      return require(distEntry) as T;
    }
    throw err;
  }
}
