/**
 * Cross-layout dependency resolver for the 3D asset pipeline.
 * Resolves three.js and manifold-3d across repository, deployed runtime,
 * and web workspace node_modules trees so deployed daemons never fail
 * with "Cannot find module 'three'".
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as Module from 'module';

const REPO_ROOT = (require('@konoha/kernel') as { resolvePackageRoot: (d: string) => string }).resolvePackageRoot(__dirname);
const RUNTIME_ROOT = path.join(os.homedir(), '.konoha');

export function candidateNodeModulesRoots(): string[] {
  const roots = new Set([
    path.join(RUNTIME_ROOT, 'node_modules'),
    path.join(RUNTIME_ROOT, 'apps', 'web', 'node_modules'),
    path.join(REPO_ROOT, 'node_modules'),
    path.join(REPO_ROOT, 'apps', 'web', 'node_modules')
  ]);
  let cursor = __dirname;
  for (let depth = 0; depth < 8; depth += 1) {
    roots.add(path.join(cursor, 'node_modules'));
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return [...roots].filter((dir) => {
    try {
      return fs.statSync(dir).isDirectory();
    } catch {
      return false;
    }
  });
}

function createResolver(moduleRoot: string) {
  const anchor = path.join(moduleRoot, 'noop.js');
  return Module.createRequire(anchor);
}

function resolveFromRoots(specifier: string): string | null {
  const errors: string[] = [];
  for (const root of candidateNodeModulesRoots()) {
    try {
      return createResolver(root).resolve(specifier);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  return null;
}

export function loadModule(specifier: string): unknown {
  try {
    return require(specifier);
  } catch (directErr) {
    const resolved = resolveFromRoots(specifier);
    if (!resolved) {
      const message = directErr instanceof Error ? directErr.message : String(directErr);
      const err = new Error(
        `Cannot resolve module '${specifier}' from ${__dirname}: ${message}`
      ) as NodeJS.ErrnoException;
      err.code = 'MODULE_NOT_FOUND';
      throw err;
    }
    const loader = createResolver(path.dirname(resolved));
    return loader(resolved);
  }
}

function resolveThreeEntry(): string | null {
  try {
    return require.resolve('three');
  } catch {
    return resolveFromRoots('three');
  }
}

export function loadThree(): unknown {
  const entry = resolveThreeEntry();
  if (entry) {
    const modulePath = path.join(path.dirname(entry), 'three.module.js');
    if (fs.existsSync(modulePath)) {
      const loader = createResolver(path.dirname(modulePath));
      return loader(modulePath);
    }
  }
  return loadModule('three');
}

export function loadAddon(relativePath: string): unknown {
  return loadModule(`three/addons/${relativePath}`);
}

export function loadManifold(): unknown {
  return loadModule('manifold-3d');
}

export function isModuleAvailable(specifier: string): boolean {
  try {
    require.resolve(specifier);
    return true;
  } catch {
    return resolveFromRoots(specifier) !== null;
  }
}
