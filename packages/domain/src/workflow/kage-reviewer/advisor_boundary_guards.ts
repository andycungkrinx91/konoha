/**
 * Bounded file-boundary, ownership, worktree-containment, and conflict-marker
 * helpers shared by `@advisor` supervision hooks.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { swallow } from '@konoha/kernel';

export interface BoundaryViolation {
  type: string;
  file?: string;
  detail: string;
}

const CONFLICT_MARKER_PATTERN = /^(<<<<<<<|=======|>>>>>>>)(\s|$)/m;

export function normalizeRelPath(filePath: unknown, baseDir?: string | null): string {
  if (!filePath || typeof filePath !== 'string') return '';
  const trimmed = filePath.trim();
  if (!baseDir) return trimmed.replace(/\\/g, '/');
  const abs = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(baseDir, trimmed);
  return path.relative(path.resolve(baseDir), abs).replace(/\\/g, '/');
}

export function isInsideDir(targetPath: string, baseDir: string): boolean {
  const absBase = path.resolve(baseDir);
  const absTarget = path.resolve(targetPath);
  const rel = path.relative(absBase, absTarget);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return false;
  try {
    if (fs.existsSync(absTarget)) {
      if (fs.lstatSync(absTarget).isSymbolicLink()) return false;
      const realBase = fs.realpathSync(absBase);
      const realTarget = fs.realpathSync(absTarget);
      const realRel = path.relative(realBase, realTarget);
      if (realRel === '..' || realRel.startsWith(`..${path.sep}`) || path.isAbsolute(realRel)) return false;
    }
  } catch (err) {
    swallow(err, 'advisor_boundary_guards#isInsideDir');
    return false;
  }
  return true;
}

function _matchesOwnedPattern(rel: string, pattern: unknown, effectiveBase: string): boolean {
  if (!rel || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) return false;
  const rawPat = String(pattern || '').trim();
  if (!rawPat) return false;
  const normPat = (path.isAbsolute(rawPat) ? normalizeRelPath(rawPat, effectiveBase) : rawPat)
    .replace(/\\/g, '/')
    .replace(/^\.\//, '');
  if (!normPat || normPat === '..' || normPat.startsWith('../') || path.isAbsolute(normPat)) return false;
  if (normPat.endsWith('/**') || normPat.endsWith('/*')) {
    const prefix = normPat.replace(/\/\*+$/, '');
    return rel === prefix || rel.startsWith(`${prefix}/`);
  }
  return rel === normPat || rel.startsWith(`${normPat}/`);
}

function _checkSingleFileBoundary(
  file: string,
  opts: { ownedFiles: string[]; worktreePath: string | null; effectiveBase: string }
): BoundaryViolation[] {
  const { ownedFiles, worktreePath, effectiveBase } = opts;
  const fileViolations: BoundaryViolation[] = [];
  if (worktreePath) {
    const absTarget = path.isAbsolute(file) ? path.resolve(file) : path.resolve(worktreePath, file);
    if (!isInsideDir(absTarget, worktreePath)) {
      fileViolations.push({
        type: 'worktree_escape',
        file,
        detail: `File "${file}" is outside assigned worktree "${worktreePath}".`
      });
    }
  }
  if (Array.isArray(ownedFiles) && ownedFiles.length > 0) {
    const rel = normalizeRelPath(file, effectiveBase);
    const allowed = ownedFiles.some((pat) => _matchesOwnedPattern(rel, pat, effectiveBase));
    if (!allowed) {
      fileViolations.push({
        type: 'owned_files_breach',
        file: rel,
        detail: `Modified "${rel}" outside delegated owned_files contract (${ownedFiles.join(', ')}).`
      });
    }
  }
  return fileViolations;
}

export function checkOwnedFilesAndWorktree(opts: {
  filesCreated?: string[];
  filesModified?: string[];
  ownedFiles?: string[];
  worktreePath?: string | null;
  projectPath?: string | null;
}): BoundaryViolation[] {
  const { filesCreated = [], filesModified = [], ownedFiles = [], worktreePath = null, projectPath = null } = opts;
  const violations: BoundaryViolation[] = [];
  const allFiles = [...(Array.isArray(filesCreated) ? filesCreated : []), ...(Array.isArray(filesModified) ? filesModified : [])];
  if (allFiles.length === 0) return violations;

  const effectiveBase = worktreePath || projectPath || process.cwd();
  for (const file of allFiles) {
    if (!file || typeof file !== 'string') continue;
    violations.push(..._checkSingleFileBoundary(file, { ownedFiles, worktreePath, effectiveBase }));
  }
  return violations;
}

function _hasConflictMarkersOnDisk(absPath: string, baseDir: string | null = null): boolean {
  try {
    const lstat = fs.lstatSync(absPath);
    if (lstat.isSymbolicLink() || !lstat.isFile() || lstat.size > 512 * 1024) return false;
    if (baseDir && !isInsideDir(absPath, baseDir)) return false;
    return CONFLICT_MARKER_PATTERN.test(fs.readFileSync(absPath, 'utf8'));
  } catch (err) {
    swallow(err, 'advisor_boundary_guards#hasConflictMarkersOnDisk');
    return false;
  }
}

export function checkFabricatedAndConflictFiles(opts: {
  filesCreated?: string[];
  filesModified?: string[];
  worktreePath?: string | null;
  projectPath?: string | null;
  checkDiskExistence?: boolean;
}): BoundaryViolation[] {
  const { filesCreated = [], filesModified = [], worktreePath = null, projectPath = null, checkDiskExistence = false } = opts;
  const violations: BoundaryViolation[] = [];
  const baseDir = worktreePath || projectPath;
  if (!baseDir) return violations;

  const allFiles = [...(Array.isArray(filesCreated) ? filesCreated : []), ...(Array.isArray(filesModified) ? filesModified : [])];
  for (const file of allFiles) {
    if (!file || typeof file !== 'string') continue;
    const absPath = path.isAbsolute(file) ? file : path.resolve(baseDir, file);
    if (checkDiskExistence && !fs.existsSync(absPath)) {
      violations.push({ type: 'fabricated_file', file, detail: `Claimed file "${file}" does not exist on disk at "${absPath}".` });
      continue;
    }
    if (fs.existsSync(absPath) && _hasConflictMarkersOnDisk(absPath, baseDir)) {
      violations.push({ type: 'conflict_marker', file, detail: `Unresolved git conflict markers (<<<<<<< / ======= / >>>>>>>) detected in "${file}".` });
    }
  }
  return violations;
}

export function recordTaskOwnershipCollisions(
  t: { id?: string; owned_files?: string[]; parallel_group?: string },
  seenOwned: Map<string, { id?: string; parallel_group?: string }>,
  violations: BoundaryViolation[]
): void {
  if (!t || !Array.isArray(t.owned_files)) return;
  for (const file of t.owned_files) {
    const prev = seenOwned.get(file);
    if (prev && prev.id !== t.id && t.parallel_group && prev.parallel_group === t.parallel_group) {
      violations.push({
        type: 'parallel_ownership_collision',
        file,
        detail: `Parallel tasks "${prev.id || ''}" and "${t.id || ''}" share owned file "${file}".`
      });
    }
    seenOwned.set(file, { id: t.id, parallel_group: t.parallel_group });
  }
}
