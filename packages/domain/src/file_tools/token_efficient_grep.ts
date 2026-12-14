/**
 * Regex grep with a hard cap of 20 compressed matches.
 * Pure Node.js in-process implementation.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadKernelSwallow } from '../workspace_bridge.js';
import * as common from './common';

const swallow = loadKernelSwallow();

const DEFAULT_MAX_MATCHES = 20;
const HARD_MAX_MATCHES = 50;
const MATCH_TRIM = 120;
const MAX_COUNTED_MATCHES = 100000;

const GLOB_SPECIAL = new Set<string>(['\\', '.', '+', '^', '$', '(', ')', '{', '}', '|', '[', ']']);

export interface TokenEfficientGrepArgs {
  pattern?: string;
  Pattern?: string;
  query?: string;
  Query?: string;
  dir?: string;
  path?: string;
  file_path?: string;
  directory?: string;
  dir_path?: string;
  DirectoryPath?: string;
  max_matches?: number | string;
  maxMatches?: number | string;
  glob?: string;
  file_glob?: string;
  Glob?: string;
  ignore_case?: boolean;
  ignoreCase?: boolean;
  workspace?: string | null;
  dev_root?: string | null;
}

export interface TokenEfficientGrepResult {
  dir: string;
  pattern: string;
  exists: boolean;
  not_found: boolean;
  count: number;
  matches: string[];
  truncated?: boolean;
  total_matches?: number;
  hint?: string;
  text: string;
}

// `**/` means zero or more directories, so `dir/**/*.js` must match `dir/a.js`
// as well as `dir/sub/a.js`. Compiling it to `.*/` would require at least one
// separator and silently match nothing one level deep.
function globToken(pattern: string, i: number): [string, number] {
  const c = pattern[i];
  if (c === '*' && pattern[i + 1] === '*') {
    return pattern[i + 2] === '/' ? ['(?:.*/)?', i + 3] : ['.*', i + 2];
  }
  if (c === '*') return ['[^/\\\\]*', i + 1];
  if (c === '?') return ['[^/\\\\]', i + 1];
  if (GLOB_SPECIAL.has(c)) return ['\\' + c, i + 1];
  return [c, i + 1];
}

function globSource(pattern: string): string {
  let out = '^';
  let i = 0;
  while (i < pattern.length) {
    const [fragment, next] = globToken(pattern, i);
    out += fragment;
    i = next;
  }
  return out + '$';
}

function compileGlob(pattern: string | undefined): RegExp | null {
  if (!pattern) return null;
  const normalized = pattern.replace(/\\/g, '/');
  if (normalized === '*' || normalized === '**') return null;
  return new RegExp(globSource(normalized), 'i');
}

function _grepFileLines(
  filePath: string,
  rootDir: string,
  regex: RegExp,
  matches: string[],
  maxCollect: number
): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size > 1024 * 1024) return false;
    const content = fs.readFileSync(filePath, 'utf8');
    if (!regex.test(content)) return false;

    const rel = path.relative(rootDir, filePath).replace(/\\/g, '/');
    const lines = content.split(/\r?\n/);
    for (let lineNo = 1; lineNo <= lines.length; lineNo++) {
      const line = lines[lineNo - 1];
      if (!regex.test(line)) continue;
      let snippet = line.trim();
      if (snippet.length > MATCH_TRIM) {
        snippet = snippet.substring(0, MATCH_TRIM) + '…';
      }
      matches.push(`[${rel}:${lineNo}] ${snippet}`);
      if (matches.length >= maxCollect) return true;
    }
  } catch (err) { swallow(err, 'token_efficient_grep#scanFile'); }
  return false;
}

function _matchesGlobFilter(
  filePath: string,
  name: string,
  rootDir: string,
  compiledGlob: RegExp | null,
  hasPathGlob: boolean
): boolean {
  if (!compiledGlob) return true;
  if (!hasPathGlob) return compiledGlob.test(name);
  const rel = path.relative(rootDir, filePath).replace(/\\/g, '/');
  return compiledGlob.test(name) || compiledGlob.test(rel);
}

function _countFileMatchingLines(filePath: string, regex: RegExp, remainingCap: number): number {
  if (remainingCap <= 0) return 0;
  try {
    const stat = fs.statSync(filePath);
    if (stat.size > 1024 * 1024) return 0;
    const content = fs.readFileSync(filePath, 'utf8');
    if (!regex.test(content)) return 0;
    let count = 0;
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (regex.test(lines[i])) {
        count++;
        if (count >= remainingCap) return count;
      }
    }
    return count;
  } catch (err) {
    swallow(err, 'token_efficient_grep:grep_file_lines');
    return 0;
  }
}

// Second pass used only when output was truncated: report how many matching
// lines actually exist. Bounded by MAX_COUNTED_MATCHES and the same 1MB file
// size guard as _grepFileLines so counts stay consistent and runaway inputs
// cannot stall the request.
function _countAllMatches(
  rootDir: string,
  regex: RegExp,
  compiledGlob: RegExp | null,
  hasPathGlob: boolean
): number {
  let total = 0;
  for (const filePath of common.walkFiles(rootDir)) {
    if (total >= MAX_COUNTED_MATCHES) return total;
    if (!common.isProbablyText(filePath)) continue;
    if (!_matchesGlobFilter(filePath, path.basename(filePath), rootDir, compiledGlob, hasPathGlob)) continue;
    total += _countFileMatchingLines(filePath, regex, MAX_COUNTED_MATCHES - total);
  }
  return total;
}

function isMatchEverythingPattern(pattern: unknown): boolean {
  if (typeof pattern !== 'string') return false;
  const normalized = pattern.replace(/\s+/g, '');
  // Only patterns that actually compile as JS regexes. `(?s).` and `(?s).*` are
  // PCRE syntax and already throw "Invalid group" before reaching this check.
  return normalized === '^' ||
    normalized === '$^' ||
    normalized === '(?s:.)' ||
    normalized === '[\\s\\S]*' ||
    normalized === '.' ||
    normalized === '.*';
}

function _buildGrepResult(
  dir: string,
  pattern: string,
  lines: string[],
  truncated = false,
  totalMatches?: number
): TokenEfficientGrepResult {
  let text = lines.join('\n');
  if (truncated) {
    const shown = lines.length;
    const known = totalMatches !== undefined && totalMatches > shown ? String(totalMatches) : `${shown}+`;
    const notice = `Showing ${shown} of ${known} matches. Refine: add a term or path filter.`;
    text = text ? `${text}\n${notice}` : notice;
  }
  return {
    dir,
    pattern,
    exists: true,
    not_found: false,
    count: lines.length,
    matches: lines,
    ...(truncated ? { truncated: true, total_matches: totalMatches } : {}),
    text
  };
}

function tokenEfficientGrep(args: TokenEfficientGrepArgs = {}): TokenEfficientGrepResult {
  const pattern = args.pattern || args.Pattern || args.query || args.Query;
  if (!pattern) {
    throw new Error('pattern is required');
  }

  const dirPath = args.dir || args.path || args.file_path || args.directory || args.dir_path || args.DirectoryPath || '.';
  const rootDir = common.resolvePath(dirPath, args.workspace, args.dev_root);

  const maxMatches = parseInt(String(args.max_matches || args.maxMatches || DEFAULT_MAX_MATCHES), 10);
  if (Number.isNaN(maxMatches) || maxMatches < 1) {
    throw new Error('max_matches must be >= 1');
  }
  if (maxMatches > HARD_MAX_MATCHES) {
    throw new Error(`max_matches cap is ${HARD_MAX_MATCHES}`);
  }

  const globPattern = args.glob || args.file_glob || args.Glob;
  const ignoreCase = Boolean(args.ignore_case || args.ignoreCase);

  const isSingleFile = fs.existsSync(rootDir) && fs.statSync(rootDir).isFile();

  // A pattern that matches every character of every file turns a bounded grep
  // into a dump of the whole tree. Reject it for directory-wide searches only:
  // a narrowing glob or single-file target already bounds the result set.
  if (!globPattern && !isSingleFile && isMatchEverythingPattern(pattern)) {
    throw new Error(
      'Pattern matches the whole document ("(?s).", "^", "[\\s\\S]*"). ' +
      'Use a specific term, or pass a glob to narrow the search.'
    );
  }

  const flags = ignoreCase ? 'im' : 'm';
  let regex: RegExp;
  try {
    regex = new RegExp(pattern, flags);
  } catch (exc) {
    const msg = exc instanceof Error ? exc.message : String(exc);
    throw new Error(`Invalid regex pattern: ${msg}`);
  }

  if (!fs.existsSync(rootDir) || (!fs.statSync(rootDir).isDirectory() && !isSingleFile)) {
    return {
      dir: rootDir,
      pattern,
      exists: false,
      not_found: true,
      count: 0,
      matches: [],
      hint: common.buildMissingPathHint(rootDir, 'directory', args.workspace, args.dev_root),
      text: ''
    };
  }

  const matches: string[] = [];
  let truncated = false;
  if (isSingleFile) {
    if (common.isProbablyText(rootDir)) {
      truncated = _grepFileLines(rootDir, path.dirname(rootDir), regex, matches, maxMatches + 1);
    }
    const lines = matches.slice(0, maxMatches);
    const totalMatches = truncated ? _countFileMatchingLines(rootDir, regex, MAX_COUNTED_MATCHES) : lines.length;
    return _buildGrepResult(rootDir, pattern, lines, truncated, truncated ? totalMatches : undefined);
  }

  const hasPathGlob = Boolean(globPattern && (globPattern.includes('/') || globPattern.includes('\\')));
  const compiledGlob = compileGlob(globPattern);

  for (const filePath of common.walkFiles(rootDir)) {
    if (!common.isProbablyText(filePath)) continue;

    const name = path.basename(filePath);
    if (!_matchesGlobFilter(filePath, name, rootDir, compiledGlob, hasPathGlob)) {
      continue;
    }

    const hit = _grepFileLines(filePath, rootDir, regex, matches, maxMatches + 1);
    if (hit) {
      truncated = true;
      break;
    }
  }

  const lines = matches.slice(0, maxMatches);
  const totalMatches = truncated ? _countAllMatches(rootDir, regex, compiledGlob, hasPathGlob) : lines.length;
  return _buildGrepResult(rootDir, pattern, lines, truncated, truncated ? totalMatches : undefined);
}

export { tokenEfficientGrep, tokenEfficientGrep as run };
