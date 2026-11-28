import * as path from 'node:path';
import { resolveAdaptersRepoRoot } from './repo_root.js';

function buildHostCandidates(relFromRoot: string): string[] {
  const root = resolveAdaptersRepoRoot();
  const normalized = relFromRoot.replace(/^\/+/, '');
  return [...new Set([
    path.join(root, 'dist', normalized),
    path.join(root, 'src', normalized),
    path.join(root, normalized)
  ])];
}

/**
 * Load an optional module hosted outside `@konoha/adapters` using Node's cache-aware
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
