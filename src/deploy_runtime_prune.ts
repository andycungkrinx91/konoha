'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';

export interface PruneRuntimeResult {
  prunedMirrorJs: string[];
  prunedRootSymlinks: string[];
  errors: string[];
}

interface CleanResultLike {
  purgedFiles: number;
  errors: string[];
  details: string[];
}

const PRESERVED_ROOT_JS = new Set([
  'server.js',
  'file_tools_launcher.js',
  'workflow_reminder.js',
]);

function tryUnlinkMirrorEntry(targetPath: string, label: string, errors: string[]): boolean {
  try {
    fs.unlinkSync(targetPath);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') return false;
    errors.push(`Failed to unlink ${label}: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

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
  const result: PruneRuntimeResult = { prunedMirrorJs: [], prunedRootSymlinks: [], errors: [] };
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
    } catch (err: unknown) {
      result.errors.push(`Failed to read mirrored src/: ${err instanceof Error ? err.message : String(err)}`);
      mirrorEntries = [];
    }
    for (const entry of mirrorEntries) {
      if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
      if (validJs.has(entry.name)) continue;
      if (tryUnlinkMirrorEntry(path.join(mirrorSrc, entry.name), `src/${entry.name}`, result.errors)) {
        result.prunedMirrorJs.push(entry.name);
      }
    }
  }

  let rootEntries: fs.Dirent[] = [];
  try {
    rootEntries = fs.readdirSync(destDir, { withFileTypes: true });
  } catch (err: unknown) {
    result.errors.push(`Failed to read runtime root: ${err instanceof Error ? err.message : String(err)}`);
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
      if (tryUnlinkMirrorEntry(entryPath, entry.name, result.errors)) {
        result.prunedRootSymlinks.push(entry.name);
      }
    }
  }

  return result;
}

export function applyPruneToCleanResult(
  destDir: string,
  compiledSrcDir: string,
  sourceSrcDir: string | undefined,
  cleanResult: CleanResultLike
): PruneRuntimeResult {
  const pruned = pruneStaleRuntimeMirrors(destDir, compiledSrcDir, sourceSrcDir);
  for (const name of pruned.prunedMirrorJs) {
    cleanResult.purgedFiles++;
    cleanResult.details.push(`src/${name} (retired runtime mirror)`);
  }
  for (const name of pruned.prunedRootSymlinks) {
    cleanResult.purgedFiles++;
    cleanResult.details.push(`${name} (stale/dangling src symlink)`);
  }
  if (pruned.errors.length > 0) {
    cleanResult.errors.push(...pruned.errors);
  }
  return pruned;
}
