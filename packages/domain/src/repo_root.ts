import * as fs from 'node:fs';
import * as path from 'node:path';

/** Resolve the Konoha repository or installed runtime root from source or compiled dist locations. */
export function resolveDomainRepoRoot(startDir: string = __dirname): string {
  let cursor = path.resolve(startDir);
  for (let depth = 0; depth < 8; depth += 1) {
    if (
      fs.existsSync(path.join(cursor, 'package.json')) &&
      fs.existsSync(path.join(cursor, 'pnpm-workspace.yaml')) &&
      fs.existsSync(path.join(cursor, 'src'))
    ) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return path.resolve(startDir, '..', '..', '..');
}
