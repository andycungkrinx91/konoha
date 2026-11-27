import * as path from 'node:path';
import type * as PrimitivesNamespace from '@konoha/primitives';
import type * as KernelNamespace from '@konoha/kernel';
import { resolveDomainRepoRoot } from './repo_root.js';

let cachedPrimitives: typeof PrimitivesNamespace | null = null;
let cachedKernel: typeof KernelNamespace | null = null;

function loadWorkspaceDep<T>(pkgName: string, dirName: string): T {
  try {
    return require(pkgName) as T;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'MODULE_NOT_FOUND') {
      const distEntry = path.resolve(__dirname, '..', '..', dirName, 'dist', 'index.js');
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

function buildHostCandidates(relFromRoot: string): string[] {
  const root = resolveDomainRepoRoot();
  const normalized = relFromRoot.replace(/^\/+/, '');
  return [...new Set([
    path.join(root, 'dist', normalized),
    path.join(root, 'src', normalized),
    path.join(root, normalized)
  ])];
}

/**
 * Load an optional module hosted outside `@konoha/domain` using Node's cache-aware
 * `require`. Only skips absent paths; real errors inside a present module propagate.
 */
export function loadOptionalHostModule<T>(relFromRoot: string): T | null {
  for (const candidate of buildHostCandidates(relFromRoot)) {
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

/** Load a required module hosted at the Konoha repository or runtime root. */
export function requireHostModule<T>(relFromRoot: string): T {
  const candidates = buildHostCandidates(relFromRoot);
  for (const candidate of candidates) {
    let resolved: string;
    try {
      resolved = require.resolve(candidate);
    } catch {
      continue;
    }
    return require(resolved) as T;
  }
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
