'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';

export interface PruneRuntimeResult {
  prunedMirrorJs: string[];
  prunedRootSymlinks: string[];
  prunedLegacyDirs: string[];
  errors: string[];
}

interface CleanResultLike {
  purgedFiles: number;
  errors: string[];
  details: string[];
}

const LEGACY_FLAT_RUNTIME_DIRS = new Set([
  'src',
  'bin',
  'bridge',
  'code_intel',
  'file_tools',
  'mcp',
  'mcp_clients',
  'workflow',
  'web',
  'telegram',
  'templates',
  'prompts',
  'document_engine',
  'diagram_engine',
  'animation_engine',
]);

const LEGACY_ROOT_FILES = new Set([
  'file_tools_launcher.sh',
  'mcp_tool_manifest.json',
]);

function tryUnlinkEntry(targetPath: string, label: string, errors: string[]): boolean {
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

function tryRemoveDir(targetPath: string, label: string, errors: string[]): boolean {
  try {
    fs.rmSync(targetPath, { recursive: true, force: true });
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') return false;
    errors.push(`Failed to remove ${label}: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

function pointsIntoMirroredSrc(linkTarget: string): boolean {
  const normalized = linkTarget.replace(/\\/g, '/').replace(/^\.\//, '');
  return normalized === 'src' || normalized.startsWith('src/');
}

function isProtectedRepoDir(targetPath: string, compiledSrcDir?: string, sourceSrcDir?: string): boolean {
  const resolved = path.resolve(targetPath);
  if (compiledSrcDir && resolved === path.resolve(compiledSrcDir)) return true;
  if (sourceSrcDir && resolved === path.resolve(sourceSrcDir)) return true;
  if (sourceSrcDir) {
    const repoRoot = path.resolve(sourceSrcDir, '..');
    if (resolved === path.join(repoRoot, 'bin') || resolved === path.join(repoRoot, 'src')) return true;
  }
  return false;
}

/**
 * Removes all legacy flat `~/.konoha/*.js` files, `src/*` symlinks, and legacy
 * `~/.konoha/src/` + `~/.konoha/bin/` mirrors once the compiled `~/.konoha/dist/`
 * runtime is deployed. Never touches user state (`konoha.db*`, `config.json`,
 * `web_token`, `bridges.json`, `backups/`, `live_agents/`, `3d-output/`, etc.)
 * or non-`src/` user symlinks.
 */
export function pruneStaleRuntimeMirrors(
  destDir: string,
  compiledSrcDir?: string,
  sourceSrcDir?: string
): PruneRuntimeResult {
  const result: PruneRuntimeResult = {
    prunedMirrorJs: [],
    prunedRootSymlinks: [],
    prunedLegacyDirs: [],
    errors: [],
  };
  if (!destDir || !fs.existsSync(destDir)) return result;

  // Never prune a live git repository root.
  const isGitRepo = fs.existsSync(path.join(destDir, '.git'));
  const hasCompiledDist = fs.existsSync(path.join(destDir, 'dist', 'src'));

  let rootEntries: fs.Dirent[] = [];
  try {
    rootEntries = fs.readdirSync(destDir, { withFileTypes: true });
  } catch (err: unknown) {
    result.errors.push(`Failed to read runtime root: ${err instanceof Error ? err.message : String(err)}`);
    return result;
  }

  for (const entry of rootEntries) {
    const entryPath = path.join(destDir, entry.name);

    if (entry.isSymbolicLink()) {
      let target = '';
      try {
        target = fs.readlinkSync(entryPath);
      } catch {
        continue;
      }
      if (pointsIntoMirroredSrc(target) || entry.name.endsWith('.js')) {
        if (tryUnlinkEntry(entryPath, entry.name, result.errors)) {
          result.prunedRootSymlinks.push(entry.name);
        }
      }
      continue;
    }

    if (isGitRepo) continue;

    if (entry.isFile() && (entry.name.endsWith('.js') || LEGACY_ROOT_FILES.has(entry.name))) {
      if (tryUnlinkEntry(entryPath, entry.name, result.errors)) {
        result.prunedMirrorJs.push(entry.name);
      }
      continue;
    }

    if (entry.isDirectory() && LEGACY_FLAT_RUNTIME_DIRS.has(entry.name)) {
      if (isProtectedRepoDir(entryPath, compiledSrcDir, sourceSrcDir)) continue;
      if (entry.name !== 'src' && entry.name !== 'bin' && !hasCompiledDist) continue;
      if (tryRemoveDir(entryPath, `${entry.name}/`, result.errors)) {
        result.prunedLegacyDirs.push(entry.name);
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
    cleanResult.details.push(`${name} (legacy root runtime file)`);
  }
  for (const name of pruned.prunedRootSymlinks) {
    cleanResult.purgedFiles++;
    cleanResult.details.push(`${name} (legacy root mirror symlink)`);
  }
  for (const name of pruned.prunedLegacyDirs) {
    cleanResult.purgedFiles++;
    cleanResult.details.push(`${name}/ (legacy flat runtime mirror)`);
  }
  if (pruned.errors.length > 0) {
    cleanResult.errors.push(...pruned.errors);
  }
  return pruned;
}
