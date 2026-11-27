import * as fs from 'node:fs';
import * as path from 'node:path';

/** Resolve the Konoha repository or installed runtime root from source or compiled dist locations. */
export function resolveKernelRepoRoot(startDir: string = __dirname): string {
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

function buildHostCandidates(moduleName: string): string[] {
  const root = resolveKernelRepoRoot();
  const raw = [
    path.join(__dirname, moduleName),
    path.join(root, 'dist', moduleName),
    path.join(root, 'src', moduleName),
    path.join(root, moduleName)
  ];
  return [...new Set(raw)];
}

/**
 * Load an optional higher-layer module hosted at the repository or runtime root.
 * Only skips absent candidate paths via `require.resolve`; real errors inside a
 * present module always propagate.
 */
export function loadOptionalHostModule<T>(moduleName: string): T | null {
  for (const candidate of buildHostCandidates(moduleName)) {
    let resolved: string;
    try {
      resolved = require.resolve(candidate);
    } catch {
      continue;
    }
    return require(resolved) as T;
  }
  return null;
}

/** Fail-closed host module loader for security-critical modules outside `@konoha/kernel`. */
export function requireHostModule<T>(moduleName: string): T {
  const candidates = buildHostCandidates(moduleName);
  for (const candidate of candidates) {
    let resolved: string;
    try {
      resolved = require.resolve(candidate);
    } catch {
      continue;
    }
    return require(resolved) as T;
  }
  throw new Error(`Required host module "${moduleName}" not found (searched: ${candidates.join(', ')})`);
}
