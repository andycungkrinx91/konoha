import * as path from 'node:path';
import type * as PrimitivesNamespace from '@konoha/primitives';
import type * as KernelNamespace from '@konoha/kernel';
import { resolveDomainRepoRoot } from './repo_root.js';

let cachedPrimitives: typeof PrimitivesNamespace | null = null;
let cachedKernel: typeof KernelNamespace | null = null;
let cachedKernelDb: KernelNamespace.KernelDbFacade | null = null;

function loadWorkspaceDep<T>(pkgName: string, dirName: string, subpath?: string): T {
  try {
    return require(pkgName) as T;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'MODULE_NOT_FOUND') {
      const entry = subpath ? `${subpath}.js` : 'index.js';
      const distEntry = path.resolve(__dirname, '..', '..', dirName, 'dist', entry);
      return require(distEntry) as T;
    }
    throw err;
  }
}

export function loadPrimitives(): typeof PrimitivesNamespace {
  if (!cachedPrimitives) {
    cachedPrimitives = loadWorkspaceDep<typeof PrimitivesNamespace>('@konoha/primitives', 'primitives');
  }
  return cachedPrimitives;
}

export function loadKernel(): typeof KernelNamespace {
  if (!cachedKernel) {
    cachedKernel = loadWorkspaceDep<typeof KernelNamespace>('@konoha/kernel', 'kernel');
  }
  return cachedKernel;
}

export function loadKernelDb(): KernelNamespace.KernelDbFacade {
  if (!cachedKernelDb) {
    cachedKernelDb = loadWorkspaceDep<KernelNamespace.KernelDbFacade>('@konoha/kernel/db', 'kernel', 'db');
  }
  return cachedKernelDb;
}

export function loadKernelSwallow(): typeof KernelNamespace.swallow {
  const mod = loadWorkspaceDep<{ swallow: typeof KernelNamespace.swallow }>('@konoha/kernel/swallowed_error', 'kernel', 'swallowed_error');
  return mod.swallow;
}

function buildHostCandidates(relFromRoot: string, preferSrc = false): string[] {
  const root = resolveDomainRepoRoot();
  const normalized = relFromRoot.replace(/^\/+/, '');
  const ordered = preferSrc
    ? [path.join(root, 'dist', 'src', normalized), path.join(root, 'src', normalized), path.join(root, 'dist', normalized), path.join(root, normalized)]
    : [path.join(root, 'dist', 'src', normalized), path.join(root, 'dist', normalized), path.join(root, 'src', normalized), path.join(root, normalized)];
  return [...new Set(ordered)];
}

function resolveHostCandidate(relFromRoot: string): { path: string | null; candidates: string[] } {
  const candidates = buildHostCandidates(relFromRoot, false);
  for (const cachedCandidate of buildHostCandidates(relFromRoot, true)) {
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
 * Load an optional module hosted outside `@konoha/domain` using Node's cache-aware
 * `require`. Only skips absent paths; real errors inside a present module propagate.
 */
export function loadOptionalHostModule<T>(relFromRoot: string): T | null {
  const { path: resolved } = resolveHostCandidate(relFromRoot);
  return resolved ? (require(resolved) as T) : null;
}

/** Load a required module hosted at the Konoha repository or runtime root. */
export function requireHostModule<T>(relFromRoot: string): T {
  const { path: resolved, candidates } = resolveHostCandidate(relFromRoot);
  if (resolved) return require(resolved) as T;
  throw new Error(`Required host module "${relFromRoot}" not found (searched: ${candidates.join(', ')})`);
}

/** Load an external npm package provided by the host workspace root runtime. */
export function loadHostNodePackage<T>(packageName: string): T {
  const searchPaths = [resolveDomainRepoRoot(), path.resolve(__dirname, '..', '..'), __dirname];
  const resolved = require.resolve(packageName, { paths: searchPaths });
  return require(resolved) as T;
}

/** Load an optional external npm package from the host runtime, returning null only when missing. */
export function loadHostNodePackageOptional<T>(packageName: string): T | null {
  const searchPaths = [resolveDomainRepoRoot(), path.resolve(__dirname, '..', '..'), __dirname];
  let resolved: string;
  try {
    resolved = require.resolve(packageName, { paths: searchPaths });
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'MODULE_NOT_FOUND') return null;
    throw err;
  }
  return require(resolved) as T;
}
