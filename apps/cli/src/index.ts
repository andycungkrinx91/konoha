/**
 * @konoha/cli — ADR-0001 CLI app composition root.
 *
 * Layer: apps — composes the splash banner, main CLI command dispatcher,
 * host loaders, and child-process CLI runner.
 */

import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { resolveCliHostRepoRoot } from './host_loader.js';

const splash = require('./splash.js') as typeof import('./splash.js');
const cli = require('./cli.js') as typeof import('./cli.js');

export { splash, cli };
export { resolveCliHostRepoRoot as resolveCliRepoRoot } from './host_loader.js';

export const { runSplashScreen } = splash;
export const {
  syncTemplateSkills,
  installCliRuntime,
  reconcileGlobalCommand,
  cmdHelp,
  main,
  runCliEntrypoint
} = cli;

export const CLI_APP_LAYER = 'apps' as const;
export const CLI_APP_NAME = '@konoha/cli' as const;

export interface CliModuleExports {
  syncTemplateSkills(options?: Record<string, unknown>): unknown;
  installCliRuntime(options?: Record<string, unknown>): unknown;
  reconcileGlobalCommand(options?: Record<string, unknown>): unknown;
  cmdHelp(): Promise<void> | void;
}

export interface RunCliOptions {
  readonly repoRoot?: string;
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly stdio?: 'pipe' | 'inherit';
  readonly timeoutMs?: number;
  readonly nodeExecPath?: string;
}

export interface CliRunResult {
  readonly entrypoint: string;
  readonly args: readonly string[];
  readonly status: number;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

export function resolveCliEntrypoint(repoRoot?: string): string {
  const root = repoRoot ? path.resolve(repoRoot) : resolveCliHostRepoRoot();
  const entrypoint = path.join(root, 'dist', 'bin', 'cli.js');
  if (!fs.existsSync(entrypoint)) {
    throw new Error(`CLI entrypoint not found at ${entrypoint}`);
  }
  return entrypoint;
}

export function loadCliModule(repoRoot?: string): CliModuleExports {
  return require(resolveCliEntrypoint(repoRoot)) as CliModuleExports;
}

export function runCli(
  args: readonly string[] = process.argv.slice(2),
  options: RunCliOptions = {}
): Promise<CliRunResult> {
  if (!Array.isArray(args)) {
    return Promise.reject(new TypeError('CLI arguments must be an array of strings.'));
  }
  const argStrings = args.map((arg) => String(arg));
  const entrypoint = resolveCliEntrypoint(options.repoRoot);
  const nodeBin = options.nodeExecPath || process.execPath;
  const stdioMode = options.stdio || 'pipe';

  return new Promise<CliRunResult>((resolve, reject) => {
    const child = spawn(nodeBin, [entrypoint, ...argStrings], {
      cwd: options.cwd || path.dirname(path.dirname(entrypoint)),
      env: options.env || process.env,
      stdio: stdioMode,
      windowsHide: true
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    if (stdioMode === 'pipe') {
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
    }

    if (typeof options.timeoutMs === 'number' && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
      }, options.timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
    }

    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`CLI execution timed out after ${options.timeoutMs}ms`));
        return;
      }
      resolve({
        entrypoint,
        args: argStrings,
        status: typeof code === 'number' ? code : 1,
        signal,
        stdout,
        stderr
      });
    });
  });
}

if (require.main === module) {
  runCli(process.argv.slice(2), { stdio: 'inherit' })
    .then((result) => {
      process.exitCode = result.status;
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[@konoha/cli] ${msg}\n`);
      process.exitCode = 1;
    });
}
