/**
 * Single place that spawns Playwright. Shared by qa_codify (flow verification)
 * and qa_tools (suite runs) so both agree on working directory, Windows
 * invocation, and failure shape.
 */

import * as fs from 'fs';
import * as path from 'path';
import { spawnSync, spawn, type ChildProcess, type SpawnSyncReturns } from 'child_process';

const ANSI_RE = /\u001b\[[0-9;]*[a-zA-Z]/g;

export const PLAYWRIGHT_ARTIFACT_ARGS = ['--trace', 'retain-on-failure'];

export interface VerifyPlaywrightResult {
  ok: boolean;
  reason?: 'playwright-not-installed' | 'flow-failed';
  detail?: string;
}

export interface PlaywrightAsyncOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  onLog?: (stream: 'stdout' | 'stderr', text: string) => void;
  onSpawn?: (child: ChildProcess) => void;
}

export interface PlaywrightAsyncResult {
  status: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  cancelled: boolean;
}

export function resolveTargetProjectDir(projectPath: string): string {
  let resolved = path.resolve(projectPath);
  const hasRootConfig =
    fs.existsSync(path.join(resolved, 'playwright.config.js')) ||
    fs.existsSync(path.join(resolved, 'playwright.config.ts'));
  if (!hasRootConfig && fs.existsSync(path.join(resolved, 'apps/web/playwright.config.js'))) {
    resolved = path.join(resolved, 'apps/web');
  }
  return resolved;
}

export function localPlaywrightBin(resolvedProject: string): string | null {
  const bin = path.join(
    resolvedProject,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'playwright.cmd' : 'playwright'
  );
  return fs.existsSync(bin) ? bin : null;
}

export function buildPlaywrightEnv(
  localBin: string,
  extraEnv?: Record<string, string | undefined>,
  baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  if (extraEnv) {
    for (const [key, value] of Object.entries(extraEnv)) {
      if (key.toUpperCase() === 'PATH') {
        for (const existingKey of Object.keys(env)) {
          if (existingKey.toUpperCase() === 'PATH' && existingKey !== key) {
            delete env[existingKey];
          }
        }
      }
      env[key] = value;
    }
  }
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  const currentPath = pathKey ? env[pathKey] || '' : '';
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'PATH' && key !== 'PATH') {
      delete env[key];
    }
  }
  env.PATH = localBin + path.delimiter + currentPath;
  return env;
}

export function playwrightExec(
  resolvedProject: string,
  args: string[],
  extraEnv?: Record<string, string | undefined>
): SpawnSyncReturns<string> {
  const localBin = path.join(resolvedProject, 'node_modules', '.bin');
  const env = buildPlaywrightEnv(localBin, extraEnv);
  const isWin = process.platform === 'win32';
  return isWin
    ? spawnSync(`pnpm.cmd ${args.join(' ')}`, {
        cwd: resolvedProject,
        env,
        encoding: 'utf-8',
        shell: true,
        windowsHide: true
      })
    : spawnSync('pnpm', args, { cwd: resolvedProject, env, encoding: 'utf-8' });
}

export function verifyPlaywrightSpec(
  resolvedProject: string,
  specPath: string
): VerifyPlaywrightResult {
  if (!localPlaywrightBin(resolvedProject)) {
    return { ok: false, reason: 'playwright-not-installed' };
  }
  const probe = playwrightExec(resolvedProject, ['exec', 'playwright', '--version']);
  if (probe.status !== 0) return { ok: false, reason: 'playwright-not-installed' };

  const run = playwrightExec(resolvedProject, [
    'exec',
    'playwright',
    'test',
    specPath,
    '--reporter=line',
    ...PLAYWRIGHT_ARTIFACT_ARGS
  ]);
  if (run.status === 0) return { ok: true };

  const raw = `${run.stdout || ''}\n${run.stderr || ''}`.replace(ANSI_RE, '').trim();
  return {
    ok: false,
    reason: 'flow-failed',
    detail: raw.slice(0, 500) || 'Playwright exited with a non-zero status.'
  };
}

function wireAsyncProcess(
  child: ChildProcess,
  options: PlaywrightAsyncOptions,
  resolve: (result: PlaywrightAsyncResult) => void
): void {
  let stdout = '';
  let stderr = '';
  let timedOut = false;
  let cancelled = false;

  const timeoutMs = Number(options.timeoutMs) || 300000;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      child.kill('SIGTERM');
    } catch {
      /* ignore */
    }
  }, timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();

  const onAbort = (): void => {
    cancelled = true;
    try {
      child.kill('SIGTERM');
    } catch {
      /* ignore */
    }
  };
  if (options.signal) {
    if (options.signal.aborted) onAbort();
    else options.signal.addEventListener('abort', onAbort, { once: true });
  }

  child.stdout?.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf8');
    if (stdout.length < 1024 * 1024) stdout += text;
    if (typeof options.onLog === 'function') options.onLog('stdout', text);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf8');
    if (stderr.length < 512 * 1024) stderr += text;
    if (typeof options.onLog === 'function') options.onLog('stderr', text);
  });
  child.on('error', (err) => {
    clearTimeout(timer);
    resolve({
      status: 1,
      stdout,
      stderr: `${stderr}\n${err.message}`.trim(),
      timedOut,
      cancelled
    });
  });
  child.on('close', (code) => {
    clearTimeout(timer);
    resolve({ status: code ?? 1, stdout, stderr, timedOut, cancelled });
  });
}

export function playwrightExecAsync(
  resolvedProject: string,
  args: string[],
  extraEnv: Record<string, string | undefined> = {},
  options: PlaywrightAsyncOptions = {}
): Promise<PlaywrightAsyncResult> {
  return new Promise((resolve) => {
    const localBin = path.join(resolvedProject, 'node_modules', '.bin');
    const env = buildPlaywrightEnv(localBin, extraEnv);
    const isWin = process.platform === 'win32';
    const child = isWin
      ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'pnpm.cmd', ...args], {
          cwd: resolvedProject,
          env,
          windowsHide: true
        })
      : spawn('pnpm', args, { cwd: resolvedProject, env, windowsHide: true });

    if (typeof options.onSpawn === 'function') options.onSpawn(child);
    wireAsyncProcess(child, options, resolve);
  });
}
