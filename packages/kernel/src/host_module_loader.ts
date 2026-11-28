import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

function readPackageName(pkgPath: string): string | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { name?: string };
    return parsed && typeof parsed.name === 'string' ? parsed.name : null;
  } catch {
    return null;
  }
}

function hasKonohaLayoutMarker(dir: string): boolean {
  return (
    fs.existsSync(path.join(dir, 'dist')) ||
    fs.existsSync(path.join(dir, 'src')) ||
    fs.existsSync(path.join(dir, 'bin'))
  );
}

/**
 * Walk upward from `fromDir` to find the nearest Konoha package root (`package.json`
 * with `name === 'konoha-mcp'`, or fallback to a directory with `package.json` and
 * `dist`/`src`/`bin`). Works identically from `src/`, `bin/`, `dist/src/`, `dist/bin/`,
 * `packages/<pkg>/dist/`, and installed `~/.konoha/` layouts.
 */
export function resolvePackageRoot(fromDir: string = __dirname): string {
  let cursor = path.resolve(fromDir);
  let fallback: string | null = null;

  for (let depth = 0; depth < 10; depth += 1) {
    const pkgPath = path.join(cursor, 'package.json');
    if (fs.existsSync(pkgPath)) {
      if (readPackageName(pkgPath) === 'konoha-mcp') return cursor;
      if (!fallback && hasKonohaLayoutMarker(cursor)) fallback = cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  return fallback || path.resolve(fromDir, '..', '..');
}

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

function buildHostCandidates(moduleName: string, preferSrc = false): string[] {
  const root = resolveKernelRepoRoot();
  const ordered = preferSrc
    ? [
        path.join(__dirname, moduleName),
        path.join(root, 'dist', 'src', moduleName),
        path.join(root, 'dist', moduleName),
        path.join(root, 'src', moduleName),
        path.join(root, moduleName)
      ]
    : [
        path.join(__dirname, moduleName),
        path.join(root, 'dist', 'src', moduleName),
        path.join(root, 'dist', moduleName),
        path.join(root, 'src', moduleName),
        path.join(root, moduleName)
      ];
  return [...new Set(ordered)];
}

function resolveHostCandidate(moduleName: string): { path: string | null; candidates: string[] } {
  const candidates = buildHostCandidates(moduleName, false);
  for (const cachedCandidate of buildHostCandidates(moduleName, true)) {
    try {
      const resolved = require.resolve(cachedCandidate);
      if (Object.prototype.hasOwnProperty.call(require.cache, resolved)) {
        return { path: resolved, candidates };
      }
    } catch {
      continue;
    }
  }
  for (const candidate of candidates) {
    try {
      return { path: require.resolve(candidate), candidates };
    } catch {
      continue;
    }
  }
  return { path: null, candidates };
}

/**
 * Load an optional higher-layer module hosted at the repository or runtime root.
 * Only skips absent candidate paths via `require.resolve`; real errors inside a
 * present module always propagate.
 */
export function loadOptionalHostModule<T>(moduleName: string): T | null {
  const { path: resolved } = resolveHostCandidate(moduleName);
  return resolved ? (require(resolved) as T) : null;
}

/** Fail-closed host module loader for security-critical modules outside `@konoha/kernel`. */
export function requireHostModule<T>(moduleName: string): T {
  const { path: resolved, candidates } = resolveHostCandidate(moduleName);
  if (resolved) return require(resolved) as T;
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
