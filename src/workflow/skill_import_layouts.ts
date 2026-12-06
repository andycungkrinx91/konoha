'use strict';

/**
 * src/skill_import_layouts.ts — detect and normalize an external skill source.
 *
 * A skill arrives from more than one ecosystem, and each ships its own tree:
 * a repository with `skills/<name>/SKILL.md`, a bare single-skill directory, a
 * Claude skills tree (`<root>/skills/<name>`), and a Hermes tree
 * (`~/.hermes/skills/<name>`, which is the same per-skill shape). Konoha needs
 * one canonical layout — `<dir>/<name>/SKILL.md` plus its references — so the
 * installer normalizes every source into that shape before anything is scanned
 * or deployed.
 *
 * Detection never guesses: a layout that does not match is reported as
 * unsupported, with the roots that were examined. Normalization copies through
 * an allowlist of text extensions, refuses symlinks that escape the source root,
 * and refuses an oversized skill, so a hostile tree cannot smuggle a binary or
 * a path outside itself into the active skill directory.
 */

import fs = require('node:fs');
import path = require('node:path');

export type SkillSourceLayout =
  | 'repo-skills'
  | 'claude-skills'
  | 'hermes-skills'
  | 'single-skill'
  | 'unsupported';

export interface DetectedSkill {
  /** Canonical skill name taken from the containing directory. */
  name: string;
  /** Absolute path of the skill directory that holds SKILL.md. */
  dir: string;
}

export interface LayoutDetection {
  layout: SkillSourceLayout;
  skills: DetectedSkill[];
  /** Roots examined, in the order they were tried, for the error message. */
  examined: string[];
}

export interface NormalizeOptions {
  /** Name to select when the source holds more than one skill. */
  selectName?: string | null;
  /** Reject a skill larger than this many bytes in total. Default 2 MiB. */
  maxBytes?: number;
  /** Reject a skill with more files than this. Default 200. */
  maxFiles?: number;
}

export interface NormalizedSkill {
  name: string;
  /** The directory that was written, laid out as <destRoot>/<name>. */
  dir: string;
  layout: SkillSourceLayout;
  files: string[];
  bytes: number;
}

export class SkillLayoutError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'SkillLayoutError';
    this.code = code;
  }
}

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_FILES = 200;

// A skill is instructions plus text references. An extension outside this list
// is either a binary payload or an executable, and neither belongs in a skill
// that the agent will read and obey.
const ALLOWED_EXTENSIONS = new Set([
  '.md', '.markdown', '.txt', '.json', '.yaml', '.yml', '.toml',
  '.csv', '.tsv', '.xml', '.svg', '.html', '.css', '.ini', '.cfg'
]);

// Directories that are never part of a skill's meaning: VCS metadata, installed
// dependencies, and the caches a package manager leaves behind.
const SKIP_DIRS = new Set([
  '.git', '.hg', '.svn', 'node_modules', '__pycache__',
  '.venv', 'venv', 'dist', 'build', '.cache', '.next'
]);

function _isDir(p: string): boolean {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function _hasSkillMd(p: string): boolean {
  try { return fs.statSync(path.join(p, 'SKILL.md')).isFile(); } catch { return false; }
}

/**
 * Read the skill name from SKILL.md frontmatter when present, so a directory
 * named differently from the skill still installs under its declared name.
 */
export function readDeclaredSkillName(skillDir: string): string | null {
  let text: string;
  try {
    text = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
  } catch {
    return null;
  }
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!frontmatter) return null;
  const nameLine = /^name:\s*(.+)$/m.exec(frontmatter[1]);
  if (!nameLine) return null;
  const raw = nameLine[1].trim().replace(/^["']|["']$/g, '').trim();
  if (!raw) return null;
  const normalized = raw.toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-{2,}/g, '-').replace(/^-|-$/g, '');
  return normalized || null;
}

function _listSkillDirs(root: string): DetectedSkill[] {
  if (!_isDir(root)) return [];
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
  const found: DetectedSkill[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
    const dir = path.join(root, entry.name);
    if (!_hasSkillMd(dir)) continue;
    found.push({ name: readDeclaredSkillName(dir) || entry.name, dir });
  }
  return found;
}

/**
 * Detect the layout of an external skill source without copying anything.
 * Roots are tried most-specific first, so a repo that carries both `skills/` and
 * a stray top-level SKILL.md is read as the repository layout.
 */
export function detectSkillLayout(sourceRoot: string): LayoutDetection {
  const root = path.resolve(sourceRoot);
  const examined: string[] = [];
  if (!_isDir(root)) {
    return { layout: 'unsupported', skills: [], examined: [root] };
  }

  // Repository or Claude/Hermes tree: a `skills/` container of skill dirs.
  const skillsContainer = path.join(root, 'skills');
  examined.push(skillsContainer);
  const contained = _listSkillDirs(skillsContainer);
  if (contained.length > 0) {
    // Hermes keeps its tree at ~/.hermes/skills; a repo checkout rarely does.
    const layout: SkillSourceLayout = /(^|[\\/])\.hermes([\\/]|$)/.test(root)
      ? 'hermes-skills'
      : (path.basename(root) === '.claude' || /(^|[\\/])\.claude([\\/]|$)/.test(root)
          ? 'claude-skills'
          : 'repo-skills');
    return { layout, skills: contained, examined };
  }

  // Single skill: the root itself holds SKILL.md.
  examined.push(root);
  if (_hasSkillMd(root)) {
    return {
      layout: 'single-skill',
      skills: [{ name: readDeclaredSkillName(root) || path.basename(root), dir: root }],
      examined
    };
  }

  // One level of nesting: a checkout that wraps everything in a directory.
  let entries: fs.Dirent[] = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { entries = []; }
  for (const entry of entries) {
    if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
    const nested = path.join(root, entry.name);
    examined.push(nested);
    if (_hasSkillMd(nested)) {
      return {
        layout: 'single-skill',
        skills: [{ name: readDeclaredSkillName(nested) || entry.name, dir: nested }],
        examined
      };
    }
    const nestedContainer = path.join(nested, 'skills');
    examined.push(nestedContainer);
    const nestedSkills = _listSkillDirs(nestedContainer);
    if (nestedSkills.length > 0) {
      return { layout: 'repo-skills', skills: nestedSkills, examined };
    }
  }

  return { layout: 'unsupported', skills: [], examined };
}

/**
 * True when `target` resolves inside `root`. Symlinks are resolved first, so a
 * link pointing outside the source cannot pass as a plain file.
 */
function _isInsideRoot(root: string, target: string): boolean {
  let realRoot: string;
  let realTarget: string;
  try {
    realRoot = fs.realpathSync(root);
    realTarget = fs.realpathSync(target);
  } catch {
    return false;
  }
  const rel = path.relative(realRoot, realTarget);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

interface CollectState {
  skillDir: string;
  maxFiles: number;
  files: string[];
  /** Canonical realpath of every directory already walked. */
  seen: Set<string>;
  /** Canonical realpaths of the directories on the active recursion stack. */
  ancestors: Set<string>;
}

function _collectPath(state: CollectState, full: string): void {
  if (state.files.length >= state.maxFiles) {
    throw new SkillLayoutError(
      'TOO_MANY_FILES',
      `Skill has more than the ${state.maxFiles}-file limit.`
    );
  }
  state.files.push(full);
}

/**
 * Resolve one directory entry into the file list. A link leaving the skill root
 * is a traversal attempt; a link that returns to a directory already on the
 * active stack is a cycle, which would otherwise recurse until the OS raises
 * ELOOP. Both fail closed with a stable error code.
 */
function _walkEntry(state: CollectState, full: string, isSymlink: boolean): void {
  if (isSymlink && !_isInsideRoot(state.skillDir, full)) {
    throw new SkillLayoutError(
      'SYMLINK_ESCAPE',
      `Symbolic link escapes the skill root: ${path.relative(state.skillDir, full)}`
    );
  }
  const real = fs.realpathSync(full);
  const stat = fs.statSync(real);
  if (!stat.isDirectory()) {
    _collectPath(state, full);
    return;
  }
  if (state.ancestors.has(real)) {
    throw new SkillLayoutError(
      'SYMLINK_CYCLE',
      `Symbolic link creates a directory cycle: ${path.relative(state.skillDir, full)}`
    );
  }
  // A second path to an already-walked directory would duplicate its files and
  // inflate the byte count for the same content, so it is walked once.
  if (state.seen.has(real)) return;
  state.seen.add(real);
  state.ancestors.add(real);
  try {
    _walkDir(state, full);
  } finally {
    state.ancestors.delete(real);
  }
}

function _walkDir(state: CollectState, dir: string): void {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
    _walkEntry(state, full, entry.isSymbolicLink());
  }
}

function _collectFrom(skillDir: string, dir: string, maxFiles: number): string[] {
  const rootReal = fs.realpathSync(skillDir);
  const state: CollectState = {
    skillDir,
    maxFiles,
    files: [],
    seen: new Set<string>([rootReal]),
    ancestors: new Set<string>([rootReal])
  };
  _walkDir(state, dir);
  return state.files;
}

/**
 * Copy one detected skill into `<destRoot>/<name>` in Konoha's canonical layout.
 * Every refusal is an explicit error: a partial or surprising tree is never
 * written into the destination.
 */
export function normalizeSkillInto(
  detected: DetectedSkill,
  destRoot: string,
  layout: SkillSourceLayout,
  options: NormalizeOptions = {}
): NormalizedSkill {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const name = detected.name;

  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new SkillLayoutError(
      'INVALID_NAME',
      `Skill name "${name}" must be lowercase letters, digits and dashes.`
    );
  }
  if (!_hasSkillMd(detected.dir)) {
    throw new SkillLayoutError('MISSING_SKILL_MD', `Skill "${name}" has no SKILL.md.`);
  }

  const sources = _collectFrom(detected.dir, detected.dir, maxFiles);

  let totalBytes = 0;
  const relFiles: string[] = [];
  for (const file of sources) {
    const rel = path.relative(detected.dir, file).split(path.sep).join('/');
    if (rel.split('/').includes('..') || path.isAbsolute(rel)) {
      throw new SkillLayoutError('PATH_TRAVERSAL', `Skill "${name}" contains a path outside itself: ${rel}`);
    }
    const ext = path.extname(file).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      throw new SkillLayoutError(
        'UNSUPPORTED_FILE',
        `Skill "${name}" contains "${rel}" (${ext || 'no extension'}); skills carry text references only.`
      );
    }
    totalBytes += fs.statSync(file).size;
    if (totalBytes > maxBytes) {
      throw new SkillLayoutError(
        'TOO_LARGE',
        `Skill "${name}" exceeds the ${maxBytes}-byte limit.`
      );
    }
    relFiles.push(rel);
  }

  const targetDir = path.join(destRoot, name);
  fs.rmSync(targetDir, { recursive: true, force: true });
  const resolvedTargetRoot = path.resolve(targetDir);
  for (const rel of relFiles) {
    const dest = path.resolve(resolvedTargetRoot, rel);
    // The destination does not exist yet, so containment is decided lexically on
    // the resolved path: anything that would land outside the skill directory is
    // refused before a single byte is written.
    if (dest !== resolvedTargetRoot && !dest.startsWith(resolvedTargetRoot + path.sep)) {
      throw new SkillLayoutError('PATH_TRAVERSAL', `Refusing to write outside the skill directory: ${rel}`);
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(detected.dir, rel), dest);
  }

  return { name, dir: targetDir, layout, files: relFiles.sort(), bytes: totalBytes };
}

/**
 * Detect, select, and normalize in one step. Selection is explicit: a source
 * holding several skills needs `selectName`, because installing the wrong one
 * silently would be worse than refusing.
 */
export function normalizeExternalSkill(
  sourceRoot: string,
  destRoot: string,
  options: NormalizeOptions = {}
): NormalizedSkill {
  const detection = detectSkillLayout(sourceRoot);
  if (detection.layout === 'unsupported' || detection.skills.length === 0) {
    throw new SkillLayoutError(
      'UNSUPPORTED_LAYOUT',
      `No skill found under ${sourceRoot}. Expected a directory holding SKILL.md, ` +
      `or a skills/<name>/SKILL.md tree (repository, Claude, or Hermes layout). ` +
      `Examined: ${detection.examined.join(', ')}`
    );
  }
  const wanted = options.selectName ? options.selectName.trim().toLowerCase() : null;
  let chosen: DetectedSkill | undefined;
  if (wanted) {
    chosen = detection.skills.find((s) => s.name.toLowerCase() === wanted)
      || detection.skills.find((s) => path.basename(s.dir).toLowerCase() === wanted);
    if (!chosen) {
      throw new SkillLayoutError(
        'SKILL_NOT_FOUND',
        `Skill "${wanted}" is not in ${sourceRoot}. Available: ${detection.skills.map((s) => s.name).join(', ')}`
      );
    }
  } else if (detection.skills.length === 1) {
    chosen = detection.skills[0];
  } else {
    throw new SkillLayoutError(
      'AMBIGUOUS_SOURCE',
      `${sourceRoot} holds ${detection.skills.length} skills ` +
      `(${detection.skills.map((s) => s.name).join(', ')}); name the one to install.`
    );
  }
  return normalizeSkillInto(chosen, destRoot, detection.layout, options);
}

export { DEFAULT_MAX_BYTES, DEFAULT_MAX_FILES, ALLOWED_EXTENSIONS };
