import * as path from 'node:path';
import type * as PrimitivesNamespace from '@konoha/primitives';
import type * as KernelNamespace from '@konoha/kernel';
import type * as DomainNamespace from '@konoha/domain';
import { resolveAdaptersRepoRoot } from './index.js';

let cachedPrimitives: typeof PrimitivesNamespace | null = null;
let cachedKernel: typeof KernelNamespace | null = null;
let cachedDomain: typeof DomainNamespace | null = null;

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

export function loadDomain(): typeof DomainNamespace {
  if (!cachedDomain) {
    cachedDomain = loadWorkspaceDep<typeof DomainNamespace>('@konoha/domain', 'domain');
  }
  return cachedDomain;
}

function buildHostCandidates(relFromRoot: string): string[] {
  const root = resolveAdaptersRepoRoot();
  const normalized = relFromRoot.replace(/^\/+/, '');
  return [...new Set([
    path.join(root, 'dist', normalized),
    path.join(root, 'src', normalized),
    path.join(root, normalized)
  ])];
}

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

export function loadHostNodePackage<T>(packageName: string): T {
  const searchPaths = [resolveAdaptersRepoRoot(), path.resolve(__dirname, '..', '..'), __dirname];
  const resolved = require.resolve(packageName, { paths: searchPaths });
  return require(resolved) as T;
}

export function loadHostNodePackageOptional<T>(packageName: string): T | null {
  const searchPaths = [resolveAdaptersRepoRoot(), path.resolve(__dirname, '..', '..'), __dirname];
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
