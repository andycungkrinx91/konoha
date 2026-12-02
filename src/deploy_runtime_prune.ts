'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';

export interface PruneSkippedEntry {
  name: string;
  reason: string;
}

export interface PruneRuntimeResult {
  prunedMirrorJs: string[];
  prunedRootSymlinks: string[];
  prunedLegacyDirs: string[];
  skipped: PruneSkippedEntry[];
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

function canonicalizePath(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isStrictlyInsideDir(candidateReal: string, baseReal: string): boolean {
  const rel = path.relative(canonicalizePath(baseReal), canonicalizePath(candidateReal));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function resolveRealPathSafe(targetPath: string): string | null {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return null;
  }
}

function tryUnlinkEntry(
  targetPath: string,
  label: string,
  destReal: string,
  allowDanglingInternal: boolean,
  errors: string[]
): boolean {
  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(targetPath);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return false;
    errors.push(`Failed to lstat ${label}: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }

  const real = resolveRealPathSafe(targetPath);
  if (real !== null) {
    if (!isStrictlyInsideDir(real, destReal)) {
      errors.push(`Refused to unlink ${label}: realpath ${real} is outside ${destReal}`);
      return false;
    }
  } else if (!lstat.isSymbolicLink() || !allowDanglingInternal) {
    return false;
  }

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

function tryRemoveDir(targetPath: string, label: string, destReal: string, errors: string[]): boolean {
  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(targetPath);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return false;
    errors.push(`Failed to lstat ${label}: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }

  if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
    errors.push(`Refused to recursively remove non-directory ${label}`);
    return false;
  }

  const real = resolveRealPathSafe(targetPath);
  if (!real || !isStrictlyInsideDir(real, destReal)) {
    errors.push(`Refused to remove ${label}: realpath ${real || '<unresolvable>'} is outside ${destReal}`);
    return false;
  }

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

function isExternalMirroredSrcPrefix(destDir: string, destReal: string): boolean {
  const mirrorSrc = path.join(destDir, 'src');
  try {
    if (!fs.lstatSync(mirrorSrc).isSymbolicLink()) return false;
  } catch {
    return false;
  }
  const realSrc = resolveRealPathSafe(mirrorSrc);
  return realSrc === null || !isStrictlyInsideDir(realSrc, destReal);
}

function handleSymlinkEntry(
  entryName: string,
  entryPath: string,
  destDir: string,
  destReal: string,
  result: PruneRuntimeResult
): void {
  let target = '';
  try {
    target = fs.readlinkSync(entryPath);
  } catch {
    return;
  }

  const resolvedTarget = resolveRealPathSafe(entryPath);
  const srcPrefixPointsOutside = pointsIntoMirroredSrc(target) && isExternalMirroredSrcPrefix(destDir, destReal);

  if (resolvedTarget !== null) {
    if (!isStrictlyInsideDir(resolvedTarget, destReal)) {
      result.skipped.push({
        name: entryName,
        reason: `symlink target resolves outside runtime directory (${resolvedTarget})`,
      });
      return;
    }
    if (srcPrefixPointsOutside) {
      result.skipped.push({
        name: entryName,
        reason: 'symlink points through external src symlink',
      });
      return;
    }
    if (pointsIntoMirroredSrc(target) || entryName.endsWith('.js')) {
      if (tryUnlinkEntry(entryPath, entryName, destReal, false, result.errors)) {
        result.prunedRootSymlinks.push(entryName);
      }
    }
    return;
  }

  // Dangling symlink: unlink only when the raw link points into internal src/ (never external targets).
  if (pointsIntoMirroredSrc(target)) {
    if (srcPrefixPointsOutside) {
      result.skipped.push({
        name: entryName,
        reason: 'dangling symlink points through external src symlink',
      });
      return;
    }
    if (tryUnlinkEntry(entryPath, entryName, destReal, true, result.errors)) {
      result.prunedRootSymlinks.push(entryName);
    }
    return;
  }

  const candidateTarget = path.isAbsolute(target) ? target : path.resolve(destDir, target);
  if (!isStrictlyInsideDir(candidateTarget, destReal)) {
    result.skipped.push({
      name: entryName,
      reason: `dangling symlink target points outside runtime directory (${target})`,
    });
  }
}

/**
 * Removes legacy flat `~/.konoha/*.js` files, internal `src/*` symlinks, and
 * legacy `~/.konoha/src/` + `~/.konoha/bin/` mirrors once the compiled
 * `~/.konoha/dist/` runtime is deployed. Never follows or deletes external
 * symlink targets, and never touches user state (`konoha.db*`, `config.json`,
 * `web_token`, `bridges.json`, `backups/`, `live_agents/`, `3d-output/`, etc.).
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
    skipped: [],
    errors: [],
  };
  if (!destDir || !fs.existsSync(destDir)) return result;

  const destReal = resolveRealPathSafe(destDir);
  if (!destReal) {
    result.errors.push(`Failed to resolve runtime root realpath: ${destDir}`);
    return result;
  }

  // Never prune a live git repository root.
  const isGitRepo = fs.existsSync(path.join(destDir, '.git'));
  const hasCompiledDist = fs.existsSync(path.join(destDir, 'dist', 'src'));

  let entryNames: string[] = [];
  try {
    entryNames = fs.readdirSync(destDir);
  } catch (err: unknown) {
    result.errors.push(`Failed to read runtime root: ${err instanceof Error ? err.message : String(err)}`);
    return result;
  }

  for (const name of entryNames) {
    const entryPath = path.join(destDir, name);
    let lstat: fs.Stats;
    try {
      lstat = fs.lstatSync(entryPath);
    } catch {
      continue;
    }

    if (lstat.isSymbolicLink()) {
      handleSymlinkEntry(name, entryPath, destDir, destReal, result);
      continue;
    }

    if (isGitRepo) continue;

    if (lstat.isFile() && (name.endsWith('.js') || LEGACY_ROOT_FILES.has(name))) {
      const fileReal = resolveRealPathSafe(entryPath);
      if (!fileReal || !isStrictlyInsideDir(fileReal, destReal)) {
        result.skipped.push({ name, reason: 'file resolves outside runtime directory' });
        continue;
      }
      if (tryUnlinkEntry(entryPath, name, destReal, false, result.errors)) {
        result.prunedMirrorJs.push(name);
      }
      continue;
    }

    if (lstat.isDirectory() && LEGACY_FLAT_RUNTIME_DIRS.has(name)) {
      if (isProtectedRepoDir(entryPath, compiledSrcDir, sourceSrcDir)) continue;
      if (name !== 'src' && name !== 'bin' && !hasCompiledDist) continue;
      const dirReal = resolveRealPathSafe(entryPath);
      if (!dirReal || !isStrictlyInsideDir(dirReal, destReal)) {
        result.skipped.push({ name, reason: 'directory resolves outside runtime directory' });
        continue;
      }
      if (tryRemoveDir(entryPath, `${name}/`, destReal, result.errors)) {
        result.prunedLegacyDirs.push(name);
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
  for (const skipped of pruned.skipped) {
    cleanResult.details.push(`${skipped.name} (skipped: ${skipped.reason})`);
  }
  if (pruned.errors.length > 0) {
    cleanResult.errors.push(...pruned.errors);
  }
  return pruned;
}
