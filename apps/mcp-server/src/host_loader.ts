/**
 * apps/mcp-server/src/host_loader.ts — Repository/runtime root and host module resolution
 * for @konoha/mcp-server. Mirrors packages/adapters/src/repo_root.ts without barrel cycles.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

function loadKernelSwallow(): (err: unknown, context: string) => void {
  try {
    return (require('@konoha/kernel') as { swallow: (err: unknown, context: string) => void }).swallow;
  } catch {
    try {
      const localKernel = path.resolve(__dirname, '..', '..', '..', 'packages', 'kernel', 'dist', 'index.js');
      return (require(localKernel) as { swallow: (err: unknown, context: string) => void }).swallow;
    } catch {
      return () => undefined;
    }
  }
}

const swallow = loadKernelSwallow();

function isMonorepoRoot(dir: string): boolean {
  return (
    fs.existsSync(path.join(dir, 'package.json')) &&
    fs.existsSync(path.join(dir, 'pnpm-workspace.yaml')) &&
    fs.existsSync(path.join(dir, 'src'))
  );
}

function isDeployedOrTarballRoot(dir: string): boolean {
  const pkgPath = path.join(dir, 'package.json');
  if (!fs.existsSync(pkgPath)) return false;
  if (!fs.existsSync(path.join(dir, 'src')) && !fs.existsSync(path.join(dir, 'mcp'))) {
    return false;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { name?: unknown };
    return !(typeof parsed.name === 'string' && parsed.name.startsWith('@konoha/'));
  } catch (err) {
    swallow(err, 'mcp_server.host_loader.read_root_pkg');
    return false;
  }
}

/** Resolve the Konoha repository or deployed runtime root from source or dist paths. */
export function resolveMcpServerRepoRoot(startDir: string = __dirname): string {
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

function buildSrcCandidates(relFromSrc: string, repoRoot?: string): string[] {
  const root = repoRoot ? path.resolve(repoRoot) : resolveMcpServerRepoRoot();
  const normalized = relFromSrc.replace(/^\/+/, '').replace(/^\.\//, '');
  return [...new Set([
    path.join(root, 'dist', 'src', normalized),
    path.join(root, 'dist', normalized),
    path.join(root, 'src', normalized),
    path.join(root, normalized)
  ])];
}

function tryRequireCandidate<T>(candidates: string[]): { found: true; value: T } | { found: false } {
  for (const candidate of candidates) {
    let resolved: string;
    try {
      resolved = require.resolve(candidate);
    } catch (err) {
      if (isModuleNotFound(err)) continue;
      throw err;
    }
    return { found: true, value: require(resolved) as T };
  }
  return { found: false };
}

/** Load an unextracted module hosted under src/ (or its compiled dist/ mirror). */
export function requireHostSrcModule<T>(relFromSrc: string, repoRoot?: string): T {
  const candidates = buildSrcCandidates(relFromSrc, repoRoot);
  const loaded = tryRequireCandidate<T>(candidates);
  if (loaded.found) {
    return loaded.value;
  }
  throw new Error(`Required MCP host module "${relFromSrc}" not found (searched: ${candidates.join(', ')})`);
}

/**
 * Load an optional module hosted under src/ (returns null when absent).
 *
 * @public Exercised dynamically from compiled `dist/host_loader.js` by `tests/test_mcp_server_app_composition.ts`.
 */
export function loadOptionalHostSrcModule<T>(relFromSrc: string, repoRoot?: string): T | null {
  const loaded = tryRequireCandidate<T>(buildSrcCandidates(relFromSrc, repoRoot));
  return loaded.found ? loaded.value : null;
}

/** Load an optional module from bin/lib/ across dev and compiled layouts. */
export function loadOptionalHostBinLib<T>(moduleName: string, repoRoot?: string): T | null {
  const root = repoRoot ? path.resolve(repoRoot) : resolveMcpServerRepoRoot();
  const cleanName = moduleName.replace(/^\/+/, '');
  const candidates = [...new Set([
    path.join(root, 'dist', 'bin', 'lib', cleanName),
    path.join(root, 'bin', 'lib', cleanName)
  ])];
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

/** Resolve bridge/vscode-mock.js via @konoha/adapters or repo/deployed root candidates. */
export function resolveVscodeMockPath(repoRoot?: string): string | null {
  const root = repoRoot ? path.resolve(repoRoot) : resolveMcpServerRepoRoot();
  const candidates: string[] = [];
  try {
    const adaptersEntry = require.resolve('@konoha/adapters');
    candidates.push(path.join(path.dirname(adaptersEntry), 'bridge', 'vscode-mock.js'));
  } catch (err) {
    if (!isModuleNotFound(err)) throw err;
  }
  candidates.push(
    path.join(root, 'packages', 'adapters', 'dist', 'bridge', 'vscode-mock.js'),
    path.join(root, 'dist', 'bridge', 'vscode-mock.js'),
    path.join(root, 'src', 'bridge', 'vscode-mock.js'),
    path.join(root, 'bridge', 'vscode-mock.js')
  );
  for (const candidate of new Set(candidates)) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/** Read Konoha root or deployed runtime package.json version without picking workspace 0.0.0 manifests. */
export function resolveKonohaPackageVersion(repoRoot?: string): string | null {
  const root = repoRoot ? path.resolve(repoRoot) : resolveMcpServerRepoRoot();
  const candidates = [...new Set([
    path.join(root, 'package.json'),
    path.join(__dirname, '..', '..', '..', 'package.json'),
    path.join(os.homedir(), '.konoha', 'package.json')
  ])];
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as { name?: unknown; version?: unknown };
      if (typeof parsed.name === 'string' && parsed.name.startsWith('@konoha/')) continue;
      if (typeof parsed.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim();
      }
    } catch (err) {
      swallow(err, 'mcp_server.host_loader.read_pkg_version');
    }
  }
  return null;
}
