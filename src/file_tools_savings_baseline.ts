'use strict';

/**
 * Byte-baseline measurement for tool-call savings accounting, kept separate
 * from the MCP server entrypoint so the transport file stays focused.
 */

import fs = require('fs');
import path = require('path');

interface FileToolsRouterLike {
  resolveInputPath: (target: unknown) => string;
}

function loadRouter(): FileToolsRouterLike {
  for (const candidate of ['./file_tools_router', '../src/file_tools_router']) {
    try {
      return require(candidate) as FileToolsRouterLike;
    } catch (_) { /* layout without that candidate */ }
  }
  throw new Error('file_tools_router is unreachable');
}

const BASELINE_MAX_ENTRIES = 5000;
const BASELINE_MAX_DEPTH = 8;

function _measureTreeBytes(rootPath: string): number {
  let total = 0;
  let visited = 0;
  const stack: Array<{ dir: string; depth: number }> = [{ dir: rootPath, depth: 0 }];
  while (stack.length > 0 && visited < BASELINE_MAX_ENTRIES) {
    const next = stack.pop();
    if (!next) break;
    const { dir, depth } = next;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    for (const entry of entries) {
      if (visited >= BASELINE_MAX_ENTRIES) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name.startsWith('.')) continue;
        if (depth < BASELINE_MAX_DEPTH) stack.push({ dir: full, depth: depth + 1 });
        continue;
      }
      if (!entry.isFile()) continue;
      visited += 1;
      try {
        total += fs.statSync(full).size;
      } catch (_) { /* unreadable entry: skip */ }
    }
  }
  return total;
}

export interface BaselineToolArgs {
  path?: unknown;
  file_path?: unknown;
  filepath?: unknown;
  dir?: unknown;
  directory?: unknown;
  target?: unknown;
}

function getBaselineBytesForTool(_toolName: string, args: BaselineToolArgs): number {
  try {
    const target = args.path || args.file_path || args.filepath || args.dir || args.directory || args.target;
    if (!target) return 0;
    const resolved = loadRouter().resolveInputPath(target);
    if (!fs.existsSync(resolved)) return 0;
    const st = fs.statSync(resolved);
    if (st.isFile()) return st.size;
    if (!st.isDirectory()) return 0;
    return _measureTreeBytes(resolved);
  } catch (_) {
    return 0;
  }
}

export { getBaselineBytesForTool };
