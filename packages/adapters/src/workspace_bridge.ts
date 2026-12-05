import * as path from 'node:path';
import { resolveAdaptersRepoRoot } from './repo_root.js';

function buildHostCandidates(relFromRoot: string, preferSrc = false): string[] {
  const root = resolveAdaptersRepoRoot();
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
 * Load an optional module hosted outside `@konoha/adapters` using Node's cache-aware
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
