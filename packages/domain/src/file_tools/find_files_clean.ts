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

function matchGlob(name: string, pattern: string): boolean {
  if (pattern === '*' || pattern === '**') return true;
  let reStr = '^';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        reStr += '.*';
        i++;
      } else {
        reStr += '[^/\\\\]*';
      }
    } else if (c === '?') {
      reStr += '[^/\\\\]';
    } else if (['\\', '.', '+', '^', '$', '(', ')', '{', '}', '|', '[', ']'].includes(c)) {
      reStr += '\\' + c;
    } else {
      reStr += c;
    }
  }
  reStr += '$';
  const re = new RegExp(reStr, 'i');
  return re.test(name) || re.test(name.replace(/\\/g, '/'));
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
  const limit = Math.min(Math.max(parseInt(String(rawLimit), 10) || DEFAULT_LIMIT, 1), 500);

  const results: string[] = [];
  let truncated = false;
  for (const filePath of common.walkFiles(rootDir)) {
    const rel = path.relative(rootDir, filePath).replace(/\\/g, '/');
    const name = path.basename(filePath);
    if (!matchGlob(name, pattern) && !matchGlob(rel, pattern)) continue;
    results.push(rel);
    if (results.length >= limit) {
      truncated = true;
      break;
    }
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
