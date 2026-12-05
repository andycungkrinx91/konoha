'use strict';

/**
 * Cross-platform konoha-files MCP launcher.
 * Resolves Node via .node_exec_path (written by konoha init/doctor) when IDE PATH differs from nvm.
 *
 * Kept as a CommonJS program (not an ES module): it is executed directly by
 * deployed clients from `~/.konoha/file_tools_launcher.js`, and the in-process
 * `return` inside the module body is a deliberate top-level early exit that
 * only CommonJS supports.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { resolveMcpServerRepoRoot } from './host_loader.js';

function resolveRuntimeDir(): string {
  const repoRoot = resolveMcpServerRepoRoot(__dirname);
  const candidates = [
    require.main && require.main.filename ? path.dirname(require.main.filename) : null,
    path.join(repoRoot, 'dist', 'src'),
    path.join(repoRoot, 'src'),
    repoRoot,
    __dirname,
    path.resolve(__dirname, '..')
  ].filter((d): d is string => Boolean(d));
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'file_tools_mcp.js'))) return dir;
  }
  return __dirname;
}

const DIR = resolveRuntimeDir();
const MCP_SCRIPT = path.join(DIR, 'file_tools_mcp.js');
const NODE_PATH_FILE = [
  path.join(DIR, '.node_exec_path'),
  path.join(path.resolve(DIR, '..'), '.node_exec_path'),
  path.join(path.resolve(DIR, '..', '..'), '.node_exec_path')
].find((candidate) => fs.existsSync(candidate)) || path.join(path.resolve(DIR, '..', '..'), '.node_exec_path');

function resolveNode(): string {
  if (process.env.KONOHA_NODE) {
    return process.env.KONOHA_NODE;
  }
  if (fs.existsSync(NODE_PATH_FILE)) {
    const recorded = fs.readFileSync(NODE_PATH_FILE, 'utf8').trim();
    if (recorded) {
      return recorded;
    }
  }
  return process.execPath || 'node';
}

function isNodeCompatible(verStr: string | undefined): boolean {
  if (!verStr || typeof verStr !== 'string') return false;
  const m = verStr.trim().match(/^v?(\d+)\.(\d+)/);
  if (!m) return false;
  const major = parseInt(m[1], 10);
  const minor = parseInt(m[2], 10);
  return major > 24 || (major === 24 && minor >= 0);
}

function main(): void {
  if (!fs.existsSync(MCP_SCRIPT)) {
    process.stderr.write(`[konoha-files] missing ${MCP_SCRIPT} — run konoha init\n`);
    process.exit(1);
  }

  const node = resolveNode();

  if (isNodeCompatible(process.versions.node) && (node === process.execPath || path.basename(node).toLowerCase().startsWith('node'))) {
    try {
      const mod = require(MCP_SCRIPT) as { main?: () => unknown };
      if (typeof mod.main === 'function') {
        mod.main();
      }
      return;
    } catch (err) {
      process.stderr.write(`[konoha-files] in-process require failed: ${(err as Error).message}\n`);
    }
  }

  const child = spawn(node, [MCP_SCRIPT], {
    stdio: 'inherit',
    windowsHide: true,
    env: process.env
  });

  child.on('error', (err) => {
    process.stderr.write(`[konoha-files] failed to spawn node (${node}): ${err.message}\n`);
    process.exit(127);
  });

  child.on('exit', (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code === null ? 1 : code);
  });
}

// Run only when executed directly; a require (e.g. tests loading compiled output)
// must not spawn the MCP child process or exit the host.
if (require.main === module) {
  main();
}

export { main, resolveNode, isNodeCompatible };
