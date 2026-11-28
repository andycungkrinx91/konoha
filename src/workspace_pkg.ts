/**
 * src/workspace_pkg.ts — resolve compiled `@konoha/*` workspace packages across
 * pnpm-linked checkouts and unpacked npm tarballs / `~/.konoha` mirrors.
 */

import * as path from 'node:path';

export function loadWorkspacePackage<T>(packageName: string, workspaceDirName: string): T {
  try {
    return require(packageName) as T;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'MODULE_NOT_FOUND') {
      const segments = workspaceDirName.includes('/') || workspaceDirName.includes('\\')
        ? workspaceDirName.split(/[/\\]+/).filter(Boolean)
        : ['packages', workspaceDirName];
      const distEntry = path.resolve(__dirname, '..', ...segments, 'dist', 'index.js');
      return require(distEntry) as T;
    }
    throw err;
  }
}
