/**
 * apps/cli/src/host_loader.ts — Repository/runtime root and host module resolution
 * for @konoha/cli. Mirrors packages/adapters/src/repo_root.ts without importing
 * Node 24-only runtime modules before CLI version validation runs.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

function isMonorepoRoot(dir: string): boolean {
  return (
    fs.existsSync(path.join(dir, 'package.json')) &&
    fs.existsSync(path.join(dir, 'pnpm-workspace.yaml')) &&
    (fs.existsSync(path.join(dir, 'dist', 'bin', 'cli.js')) || fs.existsSync(path.join(dir, 'bin', 'cli.ts')))
  );
}

function isDeployedOrTarballRoot(dir: string): boolean {
  const pkgPath = path.join(dir, 'package.json');
  if (!fs.existsSync(pkgPath)) return false;
  if (
    !fs.existsSync(path.join(dir, 'bin', 'cli.js')) &&
    !fs.existsSync(path.join(dir, 'dist', 'bin', 'cli.js')) &&
    !fs.existsSync(path.join(dir, 'src'))
  ) {
    return false;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { name?: unknown };
    return !(typeof parsed.name === 'string' && parsed.name.startsWith('@konoha/'));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[cli host_loader] Invalid package.json at ${pkgPath}: ${msg}\n`);
    return false;
  }
}

/** Resolve the Konoha repository or deployed runtime root from source or dist paths. */
export function resolveCliHostRepoRoot(startDir: string = __dirname): string {
  let cursor = path.resolve(startDir);
  for (let depth = 0; depth < 8; depth += 1) {
    if (isMonorepoRoot(cursor)) return cursor;
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  cursor = path.resolve(startDir);
  for (let depth = 0; depth < 8; depth += 1) {
    if (isDeployedOrTarballRoot(cursor)) return cursor;
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  return path.resolve(startDir, '..', '..', '..');
}

function isModuleNotFound(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | null)?.code === 'MODULE_NOT_FOUND';
}

function resolveFirstCandidate<T>(candidates: string[]): T | null {
  for (const candidate of candidates) {
    let resolved: string;
    try {
      resolved = require.resolve(candidate);
    } catch (err) {
      if (isModuleNotFound(err)) continue;
      throw err;
    }
    return require(resolved) as T;
  }
  return null;
}

function buildBinCandidates(relFromBin: string, repoRoot?: string): string[] {
  const root = repoRoot ? path.resolve(repoRoot) : resolveCliHostRepoRoot();
  const normalized = relFromBin.replace(/^\/+/, '').replace(/^\.\//, '');
  return [...new Set([
    path.join(root, 'dist', 'bin', normalized),
    path.join(root, 'bin', normalized)
  ])];
}

/** Load a required module hosted under bin/ (or its compiled dist/bin/ mirror). */
export function requireHostBinModule<T>(relFromBin: string, repoRoot?: string): T {
  const candidates = buildBinCandidates(relFromBin, repoRoot);
  const loaded = resolveFirstCandidate<T>(candidates);
  if (loaded !== null) return loaded;
  throw new Error(`Required CLI bin module "${relFromBin}" not found (searched: ${candidates.join(', ')})`);
}

/** Load an optional module hosted under bin/ (returns null only when absent). */
export function loadOptionalHostBinModule<T>(relFromBin: string, repoRoot?: string): T | null {
  return resolveFirstCandidate<T>(buildBinCandidates(relFromBin, repoRoot));
}
