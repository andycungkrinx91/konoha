import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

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

/** Resolve an optional external npm package hosted at the repository or runtime root. */
export function resolveHostNodePackageOptional(packageName: string): string | null {
  const searchPaths = [resolveKernelRepoRoot(__dirname), path.resolve(__dirname, '..', '..'), __dirname];
  try {
    return require.resolve(packageName, { paths: searchPaths });
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'MODULE_NOT_FOUND' || code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') return null;
    throw err;
  }
}

/** Load an optional external npm package hosted at the repository or runtime root. */
export function loadHostNodePackageOptional<T>(packageName: string): T | null {
  const resolved = resolveHostNodePackageOptional(packageName);
  if (!resolved) return null;
  return require(resolved) as T;
}

function resolvePackageEsmEntry(pkgJsonPath: string): string | null {
  const pkgDir = path.dirname(pkgJsonPath);
  const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as {
    exports?: { node?: { import?: string | { default?: string }; default?: string }; import?: string | { default?: string } };
    module?: string;
    main?: string;
  };
  const exp = pkg.exports;
  const nodeImport = exp?.node?.import;
  const topImport = exp?.import;
  const rel =
    (typeof nodeImport === 'string' ? nodeImport : nodeImport?.default) ||
    exp?.node?.default ||
    (typeof topImport === 'string' ? topImport : topImport?.default) ||
    pkg.module ||
    pkg.main;
  return rel ? path.resolve(pkgDir, rel) : null;
}

/** Dynamically import an external ESM/dual npm package resolved from the host runtime root. */
export async function importHostNodePackage<T>(packageName: string): Promise<T> {
  const specifier = packageName;
  try {
    return (await import(specifier)) as T;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND') {
      const pkgJsonPath = resolveHostNodePackageOptional(`${packageName}/package.json`);
      if (pkgJsonPath) {
        const entry = resolvePackageEsmEntry(pkgJsonPath);
        if (entry && fs.existsSync(entry)) {
          return (await import(pathToFileURL(entry).href)) as T;
        }
      }
      const resolved = resolveHostNodePackageOptional(packageName);
      if (resolved) {
        return (await import(pathToFileURL(resolved).href)) as T;
      }
    }
    throw err;
  }
}
