'use strict';

/**
 * Byte-baseline measurement for tool-call savings accounting, kept separate
 * from the MCP server entrypoint so the transport file stays focused.
 */

import fs = require('fs');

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
    return st.isFile() ? st.size : 0;
  } catch (_) {
    return 0;
  }
}

export { getBaselineBytesForTool };
