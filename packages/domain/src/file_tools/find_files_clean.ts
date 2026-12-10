/**
 * Walk a directory tree and return matching file paths (blacklisted dirs skipped).
 * Pure Node.js in-process implementation.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as common from './common';

export interface FindFilesCleanArgs {
  pattern?: string;
  Pattern?: string;
  dir?: string;
  path?: string;
  file_path?: string;
  directory?: string;
  dir_path?: string;
  DirectoryPath?: string;
  root_dir?: string;
  rootDir?: string;
  limit?: number | string;
  max_results?: number | string;
  maxResults?: number | string;
  workspace?: string | null;
  dev_root?: string | null;
}

export interface FindFilesCleanResult {
  dir: string;
  pattern: string;
  exists: boolean;
  not_found: boolean;
  count: number;
  files: string[];
  truncated?: boolean;
  limit?: number;
  hint?: string;
}

const GLOB_SPECIAL = new Set<string>(['\\', '.', '+', '^', '$', '(', ')', '{', '}', '|', '[', ']']);
const MAX_LIMIT = 1000;

function compileGlob(pattern: string): RegExp | null {
  const normalized = pattern.replace(/\\/g, '/');
  if (!normalized || normalized === '*' || normalized === '**') return null;
  let reStr = '^';
  let i = 0;
  while (i < normalized.length) {
    const c = normalized[i];
    if (c === '*' && normalized[i + 1] === '*') {
      if (normalized[i + 2] === '/') {
        reStr += '(?:.*/)?';
        i += 3;
      } else {
        reStr += '.*';
        i += 2;
      }
    } else if (c === '*') {
      reStr += '[^/]*';
      i++;
    } else if (c === '?') {
      reStr += '[^/]';
      i++;
    } else if (GLOB_SPECIAL.has(c)) {
      reStr += '\\' + c;
      i++;
    } else {
      reStr += c;
      i++;
    }
  }
  reStr += '$';
  return new RegExp(reStr, 'i');
}

function findFilesClean(args: FindFilesCleanArgs = {}): FindFilesCleanResult {
  const pattern = args.pattern || args.Pattern || '*';
  const dirPath = args.dir || args.path || args.file_path || args.directory || args.dir_path || args.DirectoryPath || args.root_dir || args.rootDir || '.';
  const rootDir = common.resolvePath(dirPath, args.workspace, args.dev_root);

  if (!fs.existsSync(rootDir)) {
    return {
      dir: rootDir,
      pattern,
      exists: false,
      not_found: true,
      count: 0,
      files: [],
      hint: common.buildMissingPathHint(rootDir, 'directory', args.workspace, args.dev_root)
    };
  }
  if (!fs.statSync(rootDir).isDirectory()) {
    const parentDir = path.dirname(rootDir);
    return {
      dir: rootDir,
      pattern,
      exists: true,
      not_found: false,
      count: 0,
      files: [],
      hint: `Path is a file, not a directory: ${rootDir}. Call konoha.find_files_clean({ dir: ${JSON.stringify(parentDir)}, limit: 50 }) or read it with konoha.read_file_head.`
    };
  }

  const DEFAULT_LIMIT = 50;
  const rawLimit = args.limit !== undefined ? args.limit : (args.max_results !== undefined ? args.max_results : (args.maxResults !== undefined ? args.maxResults : DEFAULT_LIMIT));
  const parsedLimit = parseInt(String(rawLimit), 10);
  const limit = Math.min(Math.max(Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : DEFAULT_LIMIT, 1), MAX_LIMIT);

  const compiledGlob = compileGlob(pattern);
  const results: string[] = [];
  let truncated = false;
  for (const filePath of common.walkFiles(rootDir)) {
    const rel = path.relative(rootDir, filePath).replace(/\\/g, '/');
    const name = path.basename(filePath);
    if (compiledGlob && !compiledGlob.test(name) && !compiledGlob.test(rel)) continue;
    if (results.length >= limit) {
      truncated = true;
      break;
    }
    results.push(rel);
  }

  results.sort();
  const out: FindFilesCleanResult = {
    dir: rootDir,
    pattern,
    exists: true,
    not_found: false,
    count: results.length,
    files: results
  };
  if (truncated) {
    out.truncated = true;
    out.limit = limit;
  }
  return out;
}

export { findFilesClean, findFilesClean as run };
