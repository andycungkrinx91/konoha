'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';

export interface PruneRuntimeResult {
  prunedMirrorJs: string[];
  prunedRootSymlinks: string[];
}

const PRESERVED_ROOT_JS = new Set([
  'server.js',
  'file_tools_launcher.js',
  'workflow_reminder.js',
]);

function collectTopLevelJsNames(dir: string | undefined): Set<string> {
  const names = new Set<string>();
  if (!dir || !fs.existsSync(dir)) return names;
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return names;
  }
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith('.js')) {
      names.add(entry.name);
    }
  }
  return names;
}

function pointsIntoMirroredSrc(linkTarget: string): boolean {
  const normalized = linkTarget.replace(/\\/g, '/').replace(/^\.\//, '');
  return normalized === 'src' || normalized.startsWith('src/');
}

function isResolvableLink(linkPath: string): boolean {
  try {
    fs.statSync(linkPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Prunes retired top-level `.js` files from `<destDir>/src/` and unlinks stale
 * or dangling `<destDir>/* -> src/*` symlinks without touching user state
 * (`konoha.db*`, `config.json`, `web_token`, `backups/`, `live_agents/`, etc.).
 */
export function pruneStaleRuntimeMirrors(
  destDir: string,
  compiledSrcDir: string,
  sourceSrcDir?: string
): PruneRuntimeResult {
  const result: PruneRuntimeResult = { prunedMirrorJs: [], prunedRootSymlinks: [] };
  if (!destDir || !fs.existsSync(destDir)) return result;

  const validJs = collectTopLevelJsNames(compiledSrcDir);
  if (sourceSrcDir && path.resolve(sourceSrcDir) !== path.resolve(compiledSrcDir)) {
    for (const name of collectTopLevelJsNames(sourceSrcDir)) validJs.add(name);
  }

  const mirrorSrc = path.join(destDir, 'src');
  const resolvedMirror = path.resolve(mirrorSrc);
  const mirrorIsSource =
    resolvedMirror === path.resolve(compiledSrcDir)
    || (sourceSrcDir ? resolvedMirror === path.resolve(sourceSrcDir) : false);

  if (validJs.size > 0 && !mirrorIsSource && fs.existsSync(mirrorSrc)) {
    let mirrorEntries: fs.Dirent[] = [];
    try {
      mirrorEntries = fs.readdirSync(mirrorSrc, { withFileTypes: true });
    } catch {
      mirrorEntries = [];
    }
    for (const entry of mirrorEntries) {
      if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
      if (validJs.has(entry.name)) continue;
      try {
        fs.unlinkSync(path.join(mirrorSrc, entry.name));
        result.prunedMirrorJs.push(entry.name);
      } catch { /* best effort */ }
    }
  }

  let rootEntries: fs.Dirent[] = [];
  try {
    rootEntries = fs.readdirSync(destDir, { withFileTypes: true });
  } catch {
    return result;
  }

  for (const entry of rootEntries) {
    if (!entry.isSymbolicLink()) continue;
    const entryPath = path.join(destDir, entry.name);
    let target = '';
    try {
      target = fs.readlinkSync(entryPath);
    } catch {
      continue;
    }
    if (!pointsIntoMirroredSrc(target)) continue;

    const dangling = !isResolvableLink(entryPath);
    const retiredJs =
      validJs.size > 0
      && entry.name.endsWith('.js')
      && !PRESERVED_ROOT_JS.has(entry.name)
      && !validJs.has(entry.name);

    if (dangling || retiredJs) {
      try {
        fs.unlinkSync(entryPath);
        result.prunedRootSymlinks.push(entry.name);
      } catch { /* best effort */ }
    }
  }

  return result;
}
