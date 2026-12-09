'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';

export interface PruneSkippedEntry {
  name: string;
  reason: string;
}

export interface QuarantinedLegacyDir {
  name: string;
  quarantinePath: string;
  unexpectedFiles: string[];
}

export interface PruneRuntimeResult {
  prunedMirrorJs: string[];
  prunedRootSymlinks: string[];
  prunedLegacyDirs: string[];
  quarantinedLegacyDirs: QuarantinedLegacyDir[];
  quarantineDir: string | null;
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

function stripWinExtendedPrefixSafe(p: string): string {
  if (process.platform !== 'win32') return p;
  if (/^\\\\\?\\UNC\\/i.test(p)) return `\\\\${p.slice(8)}`;
  if (/^\\\\[?.]\\[a-zA-Z]:/i.test(p)) return p.slice(4);
  return p;
}

function canonicalizePath(p: string, platform: NodeJS.Platform = process.platform): string {
  const clean = platform === 'win32'
    ? p.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\[?.]\\([a-zA-Z]:)/i, '$1')
    : stripWinExtendedPrefixSafe(p);
  const pathApi = platform === 'win32' ? path.win32 : path;
  const resolved = pathApi.resolve(clean);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function _isStrictlyInsideDir(
  candidateReal: string,
  baseReal: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const pathApi = platform === 'win32' ? path.win32 : path;
  const rel = pathApi.relative(canonicalizePath(baseReal, platform), canonicalizePath(candidateReal, platform));
  return rel !== '' && !rel.startsWith('..') && !pathApi.isAbsolute(rel);
}

const isStrictlyInsideDir = _isStrictlyInsideDir;

function resolveRealPathSafe(targetPath: string): string | null {
  try {
    return fs.realpathSync(stripWinExtendedPrefixSafe(targetPath));
  } catch {
    return null;
  }
}

function resolveWithAncestorRealpath(targetPath: string): string {
  const cleanAbs = path.resolve(stripWinExtendedPrefixSafe(targetPath));
  const direct = resolveRealPathSafe(cleanAbs);
  if (direct) return direct;
  const tail: string[] = [];
  let cursor = cleanAbs;
  while (cursor && cursor !== path.dirname(cursor)) {
    const existingReal = resolveRealPathSafe(cursor);
    if (existingReal) {
      return tail.length > 0 ? path.join(existingReal, ...tail) : existingReal;
    }
    tail.unshift(path.basename(cursor));
    cursor = path.dirname(cursor);
  }
  return cleanAbs;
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
    if (lstat.isSymbolicLink() && process.platform === 'win32' && (code === 'EPERM' || code === 'EISDIR' || code === 'EACCES')) {
      try {
        fs.rmdirSync(targetPath);
        return true;
      } catch (rmdirErr: unknown) {
        if ((rmdirErr as NodeJS.ErrnoException)?.code === 'ENOENT') return false;
      }
    }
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
    fs.rmSync(targetPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') return false;
    errors.push(`Failed to remove ${label}: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

function _isRelInsideSrc(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/').replace(/\/+$/, '');
  return normalized === 'src' || normalized.startsWith('src/');
}

export function _pointsIntoMirroredSrc(
  linkTarget: string,
  destDir?: string,
  destReal?: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const cleanTarget = platform === 'win32'
    ? linkTarget.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\[?.]\\([a-zA-Z]:)/i, '$1')
    : stripWinExtendedPrefixSafe(linkTarget);
  const normalized = cleanTarget.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (_isRelInsideSrc(normalized)) {
    return true;
  }

  const isWinAbs = /^[a-zA-Z]:[\\/]/.test(cleanTarget) || cleanTarget.startsWith('\\\\');
  if (!path.isAbsolute(cleanTarget) && !isWinAbs) {
    return false;
  }

  const pathApi = platform === 'win32' ? path.win32 : path;
  const normCase = (p: string) => (platform === 'win32' ? p.toLowerCase() : p);
  const targetResolved = platform === 'win32' ? cleanTarget : resolveWithAncestorRealpath(cleanTarget);
  const candidates = [destReal, destDir].filter((base): base is string => Boolean(base));

  for (const base of candidates) {
    const relDirect = pathApi.relative(normCase(pathApi.resolve(base)), normCase(pathApi.resolve(cleanTarget)));
    if (_isRelInsideSrc(relDirect)) return true;
    if (platform !== 'win32') {
      const relResolved = pathApi.relative(normCase(pathApi.resolve(base)), normCase(targetResolved));
      if (_isRelInsideSrc(relResolved)) return true;
    } else {
      const realResolved = resolveWithAncestorRealpath(cleanTarget);
      const relResolved = pathApi.relative(normCase(pathApi.resolve(stripWinExtendedPrefixSafe(base))), normCase(realResolved));
      if (_isRelInsideSrc(relResolved)) return true;
    }
  }
  return false;
}

const pointsIntoMirroredSrc = _pointsIntoMirroredSrc;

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

function normalizePosixRel(relPath: string): string {
  return relPath.replace(/\\/g, '/').replace(/^\/+/, '');
}

function expandSourceRelVariants(relPosix: string, includeTsCompiled: boolean): string[] {
  if (!includeTsCompiled || !relPosix.endsWith('.ts') || relPosix.endsWith('.d.ts')) {
    return [relPosix];
  }
  const stem = relPosix.slice(0, -3);
  return [relPosix, `${stem}.js`, `${stem}.js.map`, `${stem}.d.ts`, `${stem}.d.ts.map`];
}

function recordMirrorRelVariants(
  relChild: string,
  dirPrefix: string,
  includeTsCompiled: boolean,
  targetSet: Set<string>,
  alsoAddBareRel: boolean
): void {
  for (const variant of expandSourceRelVariants(normalizePosixRel(relChild), includeTsCompiled)) {
    targetSet.add(`${dirPrefix}/${variant}`);
    if (alsoAddBareRel) {
      targetSet.add(variant);
    }
  }
}

function collectRelFilesIntoSet(
  rootDir: string | undefined,
  dirPrefix: string,
  includeTsCompiled: boolean,
  targetSet: Set<string>,
  alsoAddBareRel: boolean
): void {
  if (!rootDir || !fs.existsSync(rootDir)) return;
  let rootStat: fs.Stats;
  try {
    rootStat = fs.lstatSync(rootDir);
  } catch {
    return;
  }
  if (!rootStat.isDirectory()) return;

  const stack: Array<{ abs: string; rel: string }> = [{ abs: rootDir, rel: '' }];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries: string[];
    try {
      entries = fs.readdirSync(current.abs);
    } catch {
      continue;
    }
    for (const name of entries) {
      const absChild = path.join(current.abs, name);
      const relChild = current.rel ? `${current.rel}/${name}` : name;
      let childStat: fs.Stats;
      try {
        childStat = fs.lstatSync(absChild);
      } catch {
        continue;
      }
      if (childStat.isSymbolicLink()) continue;
      if (childStat.isDirectory()) {
        stack.push({ abs: absChild, rel: relChild });
        continue;
      }
      if (!childStat.isFile()) continue;
      recordMirrorRelVariants(relChild, dirPrefix, includeTsCompiled, targetSet, alsoAddBareRel);
    }
  }
}

function buildKnownMirrorSet(destDir: string, compiledSrcDir?: string, sourceSrcDir?: string): Set<string> {
  const known = new Set<string>();
  const addSrcAndSiblingBin = (srcRoot: string | undefined, includeTsCompiled: boolean) => {
    if (!srcRoot) return;
    collectRelFilesIntoSet(srcRoot, 'src', includeTsCompiled, known, true);
    const siblingBin = path.join(path.dirname(path.resolve(srcRoot)), 'bin');
    if (path.resolve(siblingBin) !== path.resolve(srcRoot)) {
      collectRelFilesIntoSet(siblingBin, 'bin', includeTsCompiled, known, true);
    }
  };

  addSrcAndSiblingBin(compiledSrcDir, false);
  addSrcAndSiblingBin(sourceSrcDir, true);
  collectRelFilesIntoSet(path.join(destDir, 'dist', 'src'), 'src', false, known, true);
  collectRelFilesIntoSet(path.join(destDir, 'dist', 'bin'), 'bin', false, known, true);
  return known;
}

interface LegacyDirInspection {
  safe: boolean;
  skipReason?: string;
  unexpectedFiles: string[];
}

function inspectChildEntry(
  childAbs: string,
  childRel: string,
  dirName: string,
  destReal: string,
  knownMirrorSet: Set<string>,
  stack: Array<{ abs: string; rel: string }>,
  unexpectedFiles: string[]
): string | null {
  const prefixed = normalizePosixRel(`${dirName}/${childRel}`);
  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(childAbs);
  } catch {
    unexpectedFiles.push(prefixed);
    return null;
  }
  if (lstat.isSymbolicLink()) {
    const resolved = resolveRealPathSafe(childAbs);
    if (!resolved || !isStrictlyInsideDir(resolved, destReal)) {
      return `contains symlink resolving outside runtime directory (${prefixed})`;
    }
    unexpectedFiles.push(prefixed);
    return null;
  }
  if (lstat.isDirectory()) {
    stack.push({ abs: childAbs, rel: childRel });
    return null;
  }
  if (!knownMirrorSet.has(prefixed)) {
    unexpectedFiles.push(prefixed);
  }
  return null;
}

function inspectLegacyDirContents(
  entryPath: string,
  dirName: string,
  destReal: string,
  knownMirrorSet: Set<string>
): LegacyDirInspection {
  const unexpectedFiles: string[] = [];
  const stack: Array<{ abs: string; rel: string }> = [{ abs: entryPath, rel: '' }];

  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries: string[];
    try {
      entries = fs.readdirSync(current.abs);
    } catch (err: unknown) {
      return {
        safe: false,
        skipReason: `failed to read directory (${err instanceof Error ? err.message : String(err)})`,
        unexpectedFiles: [],
      };
    }
    for (const childName of entries) {
      const childAbs = path.join(current.abs, childName);
      const childRel = current.rel ? `${current.rel}/${childName}` : childName;
      const unsafeReason = inspectChildEntry(
        childAbs,
        childRel,
        dirName,
        destReal,
        knownMirrorSet,
        stack,
        unexpectedFiles
      );
      if (unsafeReason) {
        return { safe: false, skipReason: unsafeReason, unexpectedFiles: [] };
      }
    }
  }

  unexpectedFiles.sort();
  return { safe: true, unexpectedFiles };
}

function allocateQuarantineDir(destDir: string, destReal: string, errors: string[]): string | null {
  const backupsDir = path.join(destDir, 'backups');
  if (fs.existsSync(backupsDir)) {
    const bStat = fs.lstatSync(backupsDir);
    const bReal = resolveRealPathSafe(backupsDir);
    if (bStat.isSymbolicLink() || !bStat.isDirectory() || !bReal || !isStrictlyInsideDir(bReal, destReal)) {
      errors.push(`Refused to create quarantine inside unsafe backups path: ${backupsDir}`);
      return null;
    }
  } else {
    fs.mkdirSync(backupsDir, { recursive: true, mode: 0o700 });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let candidate = path.join(backupsDir, `legacy-runtime-${stamp}`);
  let suffix = 1;
  while (fs.existsSync(candidate)) {
    suffix++;
    candidate = path.join(backupsDir, `legacy-runtime-${stamp}-${suffix}`);
  }
  fs.mkdirSync(candidate, { recursive: true, mode: 0o700 });
  return candidate;
}

export function _moveDirToQuarantine(
  sourceDir: string,
  targetDir: string,
  renameImpl: (src: string, dst: string) => void = fs.renameSync
): void {
  try {
    renameImpl(sourceDir, targetDir);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code !== 'EXDEV') {
      throw err;
    }
    fs.cpSync(sourceDir, targetDir, { recursive: true, verbatimSymlinks: true });
    fs.rmSync(sourceDir, { recursive: true, force: true });
  }
}

function pruneOrQuarantineLegacyDir(
  name: string,
  entryPath: string,
  destDir: string,
  destReal: string,
  knownMirrorSet: Set<string>,
  result: PruneRuntimeResult
): void {
  const dirReal = resolveRealPathSafe(entryPath);
  if (!dirReal || !isStrictlyInsideDir(dirReal, destReal)) {
    result.skipped.push({ name, reason: 'directory resolves outside runtime directory' });
    return;
  }
  const inspection = inspectLegacyDirContents(entryPath, name, destReal, knownMirrorSet);
  if (!inspection.safe) {
    result.skipped.push({ name, reason: inspection.skipReason || 'unsafe legacy directory' });
    return;
  }
  if (inspection.unexpectedFiles.length === 0) {
    if (tryRemoveDir(entryPath, `${name}/`, destReal, result.errors)) {
      result.prunedLegacyDirs.push(name);
    }
    return;
  }
  if (!result.quarantineDir) {
    result.quarantineDir = allocateQuarantineDir(destDir, destReal, result.errors);
  }
  if (!result.quarantineDir) return;
  const targetQuarantinePath = path.join(result.quarantineDir, name);
  try {
    _moveDirToQuarantine(entryPath, targetQuarantinePath);
    result.quarantinedLegacyDirs.push({
      name,
      quarantinePath: targetQuarantinePath,
      unexpectedFiles: inspection.unexpectedFiles,
    });
  } catch (moveErr: unknown) {
    result.errors.push(
      `Failed to quarantine ${name}/ to ${targetQuarantinePath}: ${moveErr instanceof Error ? moveErr.message : String(moveErr)}`
    );
  }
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
  const srcPrefixPointsOutside = pointsIntoMirroredSrc(target, destDir, destReal) && isExternalMirroredSrcPrefix(destDir, destReal);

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
    if (pointsIntoMirroredSrc(target, destDir, destReal) || entryName.endsWith('.js')) {
      if (tryUnlinkEntry(entryPath, entryName, destReal, false, result.errors)) {
        result.prunedRootSymlinks.push(entryName);
      }
    }
    return;
  }

  // Dangling symlink: unlink only when the raw link points into internal src/ (never external targets).
  if (pointsIntoMirroredSrc(target, destDir, destReal)) {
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

  const cleanTarget = stripWinExtendedPrefixSafe(target);
  const candidateTarget = path.isAbsolute(cleanTarget)
    ? resolveWithAncestorRealpath(cleanTarget)
    : resolveWithAncestorRealpath(path.resolve(destDir, cleanTarget));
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
    quarantinedLegacyDirs: [],
    quarantineDir: null,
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
  const knownMirrorSet = buildKnownMirrorSet(destDir, compiledSrcDir, sourceSrcDir);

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
      pruneOrQuarantineLegacyDir(name, entryPath, destDir, destReal, knownMirrorSet, result);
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
  for (const quarantined of pruned.quarantinedLegacyDirs) {
    cleanResult.details.push(
      `${quarantined.name}/ (quarantined ${quarantined.unexpectedFiles.length} unexpected file(s) to ${quarantined.quarantinePath})`
    );
  }
  for (const skipped of pruned.skipped) {
    cleanResult.details.push(`${skipped.name} (skipped: ${skipped.reason})`);
  }
  if (pruned.errors.length > 0) {
    cleanResult.errors.push(...pruned.errors);
  }
  return pruned;
}
