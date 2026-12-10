/**
 * Filesystem walker for the code index.
 *
 * Read-only by construction: supports nested `.gitignore` and `.konohaignore`
 * pathspec matching with `!` negations, single-`lstat` metadata collection,
 * symlink protection, and secret file exclusion.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { swallow } from '@konoha/kernel';
import { MAX_FILE_BYTES, MAX_FILES_PER_ROOT, isExcludedDir, isExcludedFile } from './config';
import { detectLanguage, detectContentKind, type ContentKind } from './parser';

export interface WalkOptions {
  respectGitignore?: boolean;
  maxFileBytes?: number;
  maxFiles?: number;
}

export interface WalkedFileEntry {
  relPath: string;
  absPath: string;
  language: string;
  contentKind: ContentKind;
  byteSize: number;
  mtimeMs: number;
  ctimeMs: number;
  inodeId: string;
}

export interface WalkSkippedEntry {
  relPath: string;
  reason: string;
}

export interface WalkResult {
  files: WalkedFileEntry[];
  skipped: WalkSkippedEntry[];
}

interface IgnoreRule {
  negated: boolean;
  dirOnly: boolean;
  baseRelDir: string;
  exactName: string | null;
  regex: RegExp;
}

interface WalkContext {
  root: string;
  maxFileBytes: number;
  maxFiles: number;
}

interface WalkStackFrame {
  relDir: string;
  rules: IgnoreRule[];
}

interface WalkAccumulator {
  files: WalkedFileEntry[];
  skipped: WalkSkippedEntry[];
  stack: WalkStackFrame[];
}

interface WalkOutcome {
  dir?: boolean;
  skip?: string;
  file?: WalkedFileEntry;
}

function _globToRegExp(pattern: string, anchored: boolean): RegExp {
  let re = anchored ? '^' : '(?:^|/)';
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === '*' && pattern[i + 1] === '*') {
      if (pattern[i + 2] === '/') {
        re += '(?:.*/)?';
        i += 3;
      } else {
        re += '.*';
        i += 2;
      }
      continue;
    }
    if (ch === '*') { re += '[^/]*'; i++; continue; }
    if (ch === '?') { re += '[^/]'; i++; continue; }
    if ('\\^$.|+()[]{}'.includes(ch)) re += `\\${ch}`;
    else re += ch;
    i++;
  }
  re += '(?:/.*)?$';
  return new RegExp(re);
}

function _parseIgnoreContent(content: string, baseRelDir: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const rawLine of content.split('\n')) {
    const line = rawLine.replace(/\r$/, '').trim();
    if (!line || line.startsWith('#')) continue;
    const negated = line.startsWith('!');
    const rawPat = negated ? line.slice(1).trim() : line;
    if (!rawPat) continue;
    const dirOnly = rawPat.endsWith('/');
    const stripped = rawPat.replace(/^\/+/, '').replace(/\/+$/, '');
    if (!stripped) continue;
    const hasSlash = rawPat.startsWith('/') || stripped.includes('/');
    const scoped = baseRelDir ? `${baseRelDir}/${stripped}` : stripped;
    rules.push({
      negated,
      dirOnly,
      baseRelDir,
      exactName: !hasSlash && !/[*?]/.test(stripped) ? stripped : null,
      regex: _globToRegExp(scoped, Boolean(baseRelDir) || hasSlash)
    });
  }
  return rules;
}

function _parseIgnoreFile(filePath: string, baseRelDir: string): IgnoreRule[] {
  let content = '';
  try {
    if (!fs.existsSync(filePath)) return [];
    content = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    swallow(err, 'code_intel_walker:parse_ignore_sync');
    return [];
  }
  return _parseIgnoreContent(content, baseRelDir);
}

async function _parseIgnoreFileAsync(filePath: string, baseRelDir: string): Promise<IgnoreRule[]> {
  try {
    const content = await fs.promises.readFile(filePath, 'utf8');
    return _parseIgnoreContent(content, baseRelDir);
  } catch (err) {
    swallow(err, 'code_intel_walker:parse_ignore_async');
    return [];
  }
}

function _ruleMatches(rule: IgnoreRule, relPath: string, isDir: boolean): boolean {
  if (rule.dirOnly && !isDir) return false;
  if (rule.baseRelDir && !relPath.startsWith(`${rule.baseRelDir}/`)) return false;
  if (rule.exactName) {
    const sub = rule.baseRelDir ? relPath.slice(rule.baseRelDir.length + 1) : relPath;
    return sub.split('/').includes(rule.exactName);
  }
  return rule.regex.test(relPath);
}

function _isIgnored(relPath: string, isDir: boolean, rules: readonly IgnoreRule[]): boolean {
  let ignored = false;
  for (const rule of rules) {
    if (_ruleMatches(rule, relPath, isDir)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

function _collectDirRules(
  absDir: string,
  relDir: string,
  parentRules: IgnoreRule[],
  respectGitignore: boolean
): IgnoreRule[] {
  if (!respectGitignore) return parentRules;
  const local = [
    ..._parseIgnoreFile(path.join(absDir, '.gitignore'), relDir),
    ..._parseIgnoreFile(path.join(absDir, '.konohaignore'), relDir)
  ];
  return local.length > 0 ? [...parentRules, ...local] : parentRules;
}

async function _collectDirRulesAsync(
  absDir: string,
  relDir: string,
  parentRules: IgnoreRule[],
  respectGitignore: boolean
): Promise<IgnoreRule[]> {
  if (!respectGitignore) return parentRules;
  const [gitRules, konohaRules] = await Promise.all([
    _parseIgnoreFileAsync(path.join(absDir, '.gitignore'), relDir),
    _parseIgnoreFileAsync(path.join(absDir, '.konohaignore'), relDir)
  ]);
  const local = [...gitRules, ...konohaRules];
  return local.length > 0 ? [...parentRules, ...local] : parentRules;
}

function _buildFileEntry(relPath: string, absPath: string, language: string, stat: fs.Stats): WalkOutcome {
  return {
    file: {
      relPath,
      absPath,
      language,
      contentKind: detectContentKind(relPath, language),
      byteSize: stat.size,
      mtimeMs: Number.isFinite(stat.mtimeMs) ? stat.mtimeMs : 0,
      ctimeMs: Number.isFinite(stat.ctimeMs) ? stat.ctimeMs : 0,
      inodeId: `${stat.dev || 0}:${stat.ino || 0}`
    }
  };
}

function _mapLstatResult(
  entry: fs.Dirent,
  relPath: string,
  absPath: string,
  ctx: WalkContext,
  outcome: { stat: fs.Stats | null; err: unknown }
): WalkOutcome {
  const { stat, err } = outcome;
  if (err || !stat) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    const msg = err instanceof Error ? err.message : String(err || '');
    if (code === 'ENOENT') return { skip: `transient enoent: ${code}` };
    if (code === 'EACCES' || code === 'EPERM') return { skip: `unreadable file: ${code}` };
    return { skip: `stat failed: ${code || msg}` };
  }
  if (stat.isSymbolicLink()) return { skip: 'symlink' };
  if (stat.size > ctx.maxFileBytes) return { skip: `too large: ${stat.size} bytes` };
  const lang = detectLanguage(entry.name) || 'unknown';
  return _buildFileEntry(relPath, absPath, lang, stat);
}

function _precheckEntry(
  entry: fs.Dirent,
  relPath: string,
  rules: readonly IgnoreRule[]
): { done: WalkOutcome | null } {
  if (entry.isSymbolicLink()) return { done: { skip: 'symlink' } };
  if (entry.isDirectory()) {
    if (isExcludedDir(entry.name, relPath) || _isIgnored(relPath, true, rules)) return { done: {} };
    return { done: { dir: true } };
  }
  if (!entry.isFile()) return { done: {} };
  if (isExcludedFile(entry.name, relPath) || _isIgnored(relPath, false, rules)) return { done: {} };
  if (!detectLanguage(entry.name)) return { done: {} };
  return { done: null };
}

function _considerEntry(entry: fs.Dirent, relPath: string, rules: readonly IgnoreRule[], ctx: WalkContext): WalkOutcome {
  const pre = _precheckEntry(entry, relPath, rules);
  if (pre.done !== null) return pre.done;
  const absPath = path.join(ctx.root, relPath);
  try {
    return _mapLstatResult(entry, relPath, absPath, ctx, { stat: fs.lstatSync(absPath), err: null });
  } catch (err) {
    return _mapLstatResult(entry, relPath, absPath, ctx, { stat: null, err });
  }
}

async function _considerEntryAsync(
  entry: fs.Dirent,
  relPath: string,
  rules: readonly IgnoreRule[],
  ctx: WalkContext
): Promise<WalkOutcome> {
  const pre = _precheckEntry(entry, relPath, rules);
  if (pre.done !== null) return pre.done;
  const absPath = path.join(ctx.root, relPath);
  try {
    const stat = await fs.promises.lstat(absPath);
    return _mapLstatResult(entry, relPath, absPath, ctx, { stat, err: null });
  } catch (err) {
    return _mapLstatResult(entry, relPath, absPath, ctx, { stat: null, err });
  }
}

function _recordOutcome(outcome: WalkOutcome, relPath: string, rules: IgnoreRule[], acc: WalkAccumulator): void {
  if (outcome.dir) acc.stack.push({ relDir: relPath, rules });
  if (outcome.skip) acc.skipped.push({ relPath, reason: outcome.skip });
  if (outcome.file) acc.files.push(outcome.file);
}

function _readDir(root: string, relDir: string, acc: WalkAccumulator): fs.Dirent[] | null {
  const absDir = relDir ? path.join(root, relDir) : root;
  try {
    return fs.readdirSync(absDir, { withFileTypes: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    const msg = err instanceof Error ? err.message : String(err);
    acc.skipped.push({ relPath: relDir || '.', reason: `unreadable directory: ${code || msg}` });
    return null;
  }
}

async function _readDirAsync(root: string, relDir: string, acc: WalkAccumulator): Promise<fs.Dirent[] | null> {
  const absDir = relDir ? path.join(root, relDir) : root;
  try {
    return await fs.promises.readdir(absDir, { withFileTypes: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    const msg = err instanceof Error ? err.message : String(err);
    acc.skipped.push({ relPath: relDir || '.', reason: `unreadable directory: ${code || msg}` });
    return null;
  }
}

function _finalizeWalk(acc: WalkAccumulator, maxFiles: number): WalkResult {
  if (acc.files.length >= maxFiles) {
    acc.skipped.push({ relPath: '.', reason: `file cap reached (${maxFiles})` });
  }
  acc.files.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  return { files: acc.files, skipped: acc.skipped };
}

function _createWalkState(root: string, options: WalkOptions): {
  respectGitignore: boolean;
  ctx: WalkContext;
  acc: WalkAccumulator;
} {
  return {
    respectGitignore: options.respectGitignore !== false,
    ctx: {
      root,
      maxFileBytes: options.maxFileBytes || MAX_FILE_BYTES,
      maxFiles: options.maxFiles || MAX_FILES_PER_ROOT
    },
    acc: {
      files: [],
      skipped: [],
      stack: [{ relDir: '', rules: [] }]
    }
  };
}

/** Collects indexable files under `root`, recording exclusions and cap truncations in `skipped`. */
function walk(root: string, options: WalkOptions = {}): WalkResult {
  const { respectGitignore, ctx, acc } = _createWalkState(root, options);

  while (acc.stack.length > 0 && acc.files.length < ctx.maxFiles) {
    const frame = acc.stack.pop();
    if (!frame) continue;
    const absDir = frame.relDir ? path.join(root, frame.relDir) : root;
    const rules = _collectDirRules(absDir, frame.relDir, frame.rules, respectGitignore);
    const entries = _readDir(root, frame.relDir, acc);
    if (!entries) continue;

    for (const entry of entries) {
      if (acc.files.length >= ctx.maxFiles) break;
      const relPath = frame.relDir ? `${frame.relDir}/${entry.name}` : entry.name;
      _recordOutcome(_considerEntry(entry, relPath, rules, ctx), relPath, rules, acc);
    }
  }

  return _finalizeWalk(acc, ctx.maxFiles);
}

async function _drainDirAsync(
  dirState: { entries: fs.Dirent[]; relDir: string; rules: IgnoreRule[] },
  ctx: WalkContext,
  acc: WalkAccumulator,
  pace: { lastYieldMs: number }
): Promise<void> {
  const { entries, relDir, rules } = dirState;
  for (let idx = 0; idx < entries.length; idx++) {
    if (acc.files.length >= ctx.maxFiles) return;
    const entry = entries[idx];
    const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
    const outcome = await _considerEntryAsync(entry, relPath, rules, ctx);
    _recordOutcome(outcome, relPath, rules, acc);
    if ((idx + 1) % 32 === 0 || Date.now() - pace.lastYieldMs >= 8) {
      await new Promise((resolve) => setImmediate(resolve));
      pace.lastYieldMs = Date.now();
    }
  }
}

/** Asynchronous counterpart to `walk` using non-blocking directory/stat calls with periodic yields. */
async function walkAsync(root: string, options: WalkOptions = {}): Promise<WalkResult> {
  const { respectGitignore, ctx, acc } = _createWalkState(root, options);
  const pace = { lastYieldMs: Date.now() };
  let dirsVisited = 0;

  while (acc.stack.length > 0 && acc.files.length < ctx.maxFiles) {
    const frame = acc.stack.pop();
    if (!frame) continue;
    const absDir = frame.relDir ? path.join(root, frame.relDir) : root;
    const rules = await _collectDirRulesAsync(absDir, frame.relDir, frame.rules, respectGitignore);
    const entries = await _readDirAsync(root, frame.relDir, acc);
    if (!entries) continue;
    await _drainDirAsync({ entries, relDir: frame.relDir, rules }, ctx, acc, pace);

    dirsVisited += 1;
    if (dirsVisited % 16 === 0 || Date.now() - pace.lastYieldMs >= 8) {
      await new Promise((resolve) => setImmediate(resolve));
      pace.lastYieldMs = Date.now();
    }
  }

  return _finalizeWalk(acc, ctx.maxFiles);
}

export { walk, walkAsync };
