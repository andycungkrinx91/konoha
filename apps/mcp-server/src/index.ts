/**
 * @konoha/mcp-server — ADR-0001 MCP stdio and HTTP/SSE composition root.
 *
 * Layer: apps — composes the MCP stdio JSON-RPC runner (file_tools_mcp.js),
 * launcher, bridge daemon manager, legacy server barrel, and HTTP/SSE web server.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { resolveMcpServerRepoRoot } from './host_loader.js';

const fileToolsLauncher = require('./file_tools_launcher.js') as typeof import('./file_tools_launcher.js');
const fileToolsMcpBridges = require('./file_tools_mcp_bridges.js') as typeof import('./file_tools_mcp_bridges.js');
const fileToolsMcp = require('./file_tools_mcp.js') as typeof import('./file_tools_mcp.js');
const server = require('./server.js') as typeof import('./server.js');

export {
  fileToolsLauncher,
  fileToolsMcpBridges,
  fileToolsMcp,
  server
};
export { resolveMcpServerRepoRoot as resolveMcpRepoRoot } from './host_loader.js';

export type {
  BridgeRecord,
  McpBridgeOutputChannel,
  McpBridgeContext,
  McpActiveBridgeEntry,
  DaemonHandles
} from './file_tools_mcp_bridges.js';

export const MCP_SERVER_APP_LAYER = 'apps' as const;
export const MCP_SERVER_APP_NAME = '@konoha/mcp-server' as const;

export type McpTransportMode = 'stdio' | 'sse' | 'daemon';

export interface StartMcpServerOptions {
  readonly mode?: McpTransportMode;
  readonly repoRoot?: string;
  readonly port?: number;
  readonly host?: string;
  readonly token?: string;
  readonly inProcess?: boolean;
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly stdio?: 'inherit' | 'pipe';
  readonly nodeExecPath?: string;
}

export interface StartedMcpServer {
  readonly mode: McpTransportMode;
  readonly entrypoint: string;
  readonly pid?: number;
  readonly url?: string;
  readonly port?: number;
  readonly host?: string;
  readonly process?: ChildProcess;
  stop(): Promise<void>;
}

interface WebServerInstanceLike {
  port: number;
  host: string;
  start(): Promise<{ url: string; port: number; host: string; token: string }>;
  stop(): Promise<void>;
}

interface WebServerModuleLike {
  createWebServer(options?: { port?: number; host?: string; token?: string }): WebServerInstanceLike;
}

interface StdioMcpModuleLike {
  main(): void;
}

const ENTRYPOINT_BY_MODE: Readonly<Record<McpTransportMode, string>> = Object.freeze({
  stdio: path.join('dist', 'src', 'file_tools_mcp.js'),
  daemon: path.join('dist', 'src', 'file_tools_mcp.js'),
  sse: path.join('dist', 'src', 'web_server.js')
});

export function resolveMcpEntrypoint(
  mode: McpTransportMode = 'stdio',
  repoRoot?: string
): string {
  const relPath = ENTRYPOINT_BY_MODE[mode];
  if (!relPath) {
    throw new Error(`Unsupported MCP transport mode: ${String(mode)}`);
  }
  const root = repoRoot ? path.resolve(repoRoot) : resolveMcpServerRepoRoot();
  const entrypoint = path.join(root, relPath);
  if (!fs.existsSync(entrypoint)) {
    throw new Error(`MCP entrypoint for mode "${mode}" not found at ${entrypoint}`);
  }
  return entrypoint;
}

function stopChildProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const forceTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
      }
    }, 2000);
    if (typeof forceTimer.unref === 'function') forceTimer.unref();

    child.once('close', () => {
      clearTimeout(forceTimer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

export async function startMcpServer(options: StartMcpServerOptions = {}): Promise<StartedMcpServer> {
  const mode: McpTransportMode = options.mode ?? 'stdio';
  const entrypoint = resolveMcpEntrypoint(mode, options.repoRoot);

  if (mode === 'sse') {
    if (options.inProcess !== false) {
      const webMod = require(entrypoint) as WebServerModuleLike;
      const instance = webMod.createWebServer({
        port: options.port,
        host: options.host,
        token: options.token
      });
      const started = await instance.start();
      return {
        mode,
        entrypoint,
        pid: process.pid,
        url: started.url,
        port: started.port,
        host: started.host,
        stop: () => instance.stop()
      };
    }
  }

  if (mode !== 'sse' && options.inProcess === true) {
    if (mode === 'daemon') {
      process.env.KONOHA_DAEMON = 'true';
    }
    const defaultRoot = resolveMcpServerRepoRoot();
    if (!options.repoRoot || path.resolve(options.repoRoot) === defaultRoot) {
      fileToolsMcp.main();
    } else {
      const stdioMod = require(entrypoint) as StdioMcpModuleLike;
      stdioMod.main();
    }
    return {
      mode,
      entrypoint,
      pid: process.pid,
      stop: async () => undefined
    };
  }

  const root = options.repoRoot ? path.resolve(options.repoRoot) : resolveMcpServerRepoRoot();
  const env: NodeJS.ProcessEnv = {
    ...(options.env || process.env),
    ...(mode === 'daemon' ? { KONOHA_DAEMON: 'true' } : {}),
    ...(mode === 'sse' && options.port !== undefined ? { PORT: String(options.port) } : {}),
    ...(mode === 'sse' && options.host ? { HOST: options.host } : {})
  };

  const child = spawn(options.nodeExecPath || process.execPath, [entrypoint], {
    cwd: options.cwd || root,
    env,
    stdio: options.stdio || 'pipe',
    windowsHide: true
  });

  return {
    mode,
    entrypoint,
    pid: child.pid,
    process: child,
    stop: () => stopChildProcess(child)
  };
}

if (require.main === module) {
  const requestedMode: McpTransportMode = process.argv.includes('--sse')
    ? 'sse'
    : (process.argv.includes('--daemon') ? 'daemon' : 'stdio');
  startMcpServer({
    mode: requestedMode,
    inProcess: true,
    stdio: 'inherit'
  }).catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[@konoha/mcp-server] ${msg}\n`);
    process.exitCode = 1;
  });
}
