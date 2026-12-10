/**
 * Helpers for `konoha dev` / `konoha run dev` live dev-server orchestration
 * and unified browser auto-open suppression guards.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFile, spawn, type ChildProcess } from 'node:child_process';

export type DevPackageManager = 'pnpm' | 'npm' | 'yarn' | 'bun';

export interface BrowserOpenGuardOptions {
  autoOpen?: boolean;
  headless?: boolean;
}

export interface BrowserOpenGuardResult {
  blocked: boolean;
  reason?: 'autoOpen_disabled' | 'ci_or_headless_mode';
}

export interface DevProjectManifest {
  projectDir: string;
  devScript: string;
  packageManagerField?: string;
}

const ANSI_ESCAPE_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, 'g');
const LOCAL_DEV_URL_RE =
  /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|::1)(?::(\d{1,5}))?(?:\/[^\s"'<>)]*)?/i;

function isTruthyEnvFlag(value: string | undefined): boolean {
  const normalized = String(value || '').trim().toLowerCase();
  return normalized.length > 0 && normalized !== '0' && normalized !== 'false';
}

/**
 * Shared guard enforced across `openSystemBrowser`, `startDevServerWithLiveBrowser`,
 * `openUrlInBrowser`, and `cmdWebForeground` so CI, Docker, headless QA runs, and
 * explicit `NO_BROWSER` / `--no-open` never spawn a desktop browser window.
 */
export function isBrowserAutoOpenBlocked(options: BrowserOpenGuardOptions = {}): BrowserOpenGuardResult {
  if (options.autoOpen === false) {
    return { blocked: true, reason: 'autoOpen_disabled' };
  }
  const suppressed = Boolean(
    isTruthyEnvFlag(process.env.CI) ||
    process.env.KONOHA_DOCKER === '1' ||
    process.env.KONOHA_HEADLESS_TEST === '1' ||
    process.env.NO_BROWSER === '1' ||
    options.headless === true
  );
  if (suppressed) {
    return { blocked: true, reason: 'ci_or_headless_mode' };
  }
  return { blocked: false };
}

function isRunnableFile(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (process.platform !== 'win32') {
      fs.accessSync(filePath, fs.constants.X_OK);
    }
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT' || code === 'EACCES' || code === 'ENOTDIR') {
      return false;
    }
    throw err;
  }
}

function candidateExecutablePaths(dir: string, command: string): string[] {
  if (process.platform !== 'win32') {
    return [path.join(dir, command)];
  }
  const exts = (process.env.PATHEXT || '.CMD;.EXE;.BAT').split(';').filter(Boolean);
  const candidates = [path.join(dir, command)];
  for (const ext of exts) {
    candidates.push(path.join(dir, `${command}${ext.toLowerCase()}`));
    candidates.push(path.join(dir, `${command}${ext.toUpperCase()}`));
  }
  return candidates;
}

function isExecutableOnPath(command: string): boolean {
  const pathEnv = process.env.PATH || '';
  if (!pathEnv) return false;
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const filePath of candidateExecutablePaths(dir, command)) {
      if (isRunnableFile(filePath)) return true;
    }
  }
  return false;
}

/** Validate target project directory and read its package.json `"dev"` script. */
export function readDevProjectManifest(rawProjectDir: string): DevProjectManifest {
  const projectDir = path.resolve(rawProjectDir);
  if (!fs.existsSync(projectDir) || !fs.statSync(projectDir).isDirectory()) {
    throw new Error(`Project directory not found: ${projectDir}`);
  }
  const pkgPath = path.join(projectDir, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    throw new Error(`No package.json found in ${projectDir}`);
  }
  let parsed: { scripts?: Record<string, unknown>; packageManager?: unknown };
  try {
    parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      scripts?: Record<string, unknown>;
      packageManager?: unknown;
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid package.json at ${pkgPath}: ${msg}`);
  }
  const rawDev = parsed.scripts && typeof parsed.scripts.dev === 'string' ? parsed.scripts.dev.trim() : '';
  if (!rawDev) {
    throw new Error(`No "dev" script defined in ${pkgPath}`);
  }
  const packageManagerField = typeof parsed.packageManager === 'string' ? parsed.packageManager.trim() : undefined;
  return { projectDir, devScript: rawDev, packageManagerField };
}

/** Detect preferred package manager from project lockfiles, packageManager field, and PATH. */
export function resolveDevPackageManager(
  projectDir: string,
  packageManagerField?: string
): DevPackageManager {
  const lockfileMap: Array<[string, DevPackageManager]> = [
    ['pnpm-lock.yaml', 'pnpm'],
    ['package-lock.json', 'npm'],
    ['npm-shrinkwrap.json', 'npm'],
    ['yarn.lock', 'yarn'],
    ['bun.lock', 'bun'],
    ['bun.lockb', 'bun']
  ];
  for (const [lockfile, pm] of lockfileMap) {
    if (fs.existsSync(path.join(projectDir, lockfile)) && isExecutableOnPath(pm)) {
      return pm;
    }
  }
  if (packageManagerField) {
    const m = packageManagerField.match(/^(pnpm|npm|yarn|bun)@/i);
    if (m) {
      const candidate = m[1].toLowerCase() as DevPackageManager;
      if (isExecutableOnPath(candidate)) return candidate;
    }
  }
  for (const fallback of ['pnpm', 'npm', 'yarn', 'bun'] as const) {
    if (isExecutableOnPath(fallback)) return fallback;
  }
  return 'npm';
}

/** Build a `shell: false` spawn specification for running the project's `dev` script. */
export function buildDevSpawnSpec(
  pm: DevPackageManager,
  port?: number,
  platform: NodeJS.Platform | string = process.platform
): { command: string; args: string[] } {
  const pmArgs: string[] = ['run', 'dev'];
  if (port !== undefined) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Invalid port "${String(port)}": expected an integer between 1 and 65535.`);
    }
    if (pm === 'npm') pmArgs.push('--', '--port', String(port));
    else pmArgs.push('--port', String(port));
  }
  if (platform === 'win32') {
    const pmBin = pm === 'bun' ? 'bun' : `${pm}.cmd`;
    return {
      command: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', pmBin, ...pmArgs]
    };
  }
  return { command: pm, args: pmArgs };
}

const ALLOWED_LOCAL_DEV_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const UNSAFE_BROWSER_URL_METACHARS_RE = /[&|<>^()%!`"'\r\n\s]/;

/** Normalize hostnames like `0.0.0.0` or `[::]` to `127.0.0.1` and reject non-loopback or shell-metacharacter URLs. */
export function normalizeLocalDevUrl(rawUrl: string): string | null {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed || UNSAFE_BROWSER_URL_METACHARS_RE.test(trimmed)) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  const bareHost = parsed.hostname.toLowerCase();
  if (bareHost === '0.0.0.0' || bareHost === '::' || bareHost === '[::]') {
    parsed.hostname = '127.0.0.1';
  }
  if (!ALLOWED_LOCAL_DEV_HOSTS.has(parsed.hostname.toLowerCase())) {
    return null;
  }
  const serialized = parsed.toString();
  if (UNSAFE_BROWSER_URL_METACHARS_RE.test(serialized)) {
    return null;
  }
  return serialized;
}

/** Extract and normalize the first local HTTP(S) URL emitted by dev-server logs. */
export function detectDevServerUrlFromOutput(outputChunk: string): string | null {
  const clean = String(outputChunk || '').replace(ANSI_ESCAPE_RE, '');
  const match = clean.match(LOCAL_DEV_URL_RE);
  if (!match) return null;
  return normalizeLocalDevUrl(match[0]);
}

function waitForChildExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.removeListener('close', onDone);
      resolve(false);
    }, timeoutMs);
    timer.unref();
    function onDone(): void {
      clearTimeout(timer);
      resolve(true);
    }
    child.once('close', onDone);
  });
}

function killSignalIgnoringEsrch(pid: number, child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (groupErr) {
    const groupCode = (groupErr as NodeJS.ErrnoException | null)?.code;
    if (groupCode && groupCode !== 'ESRCH') {
      try {
        child.kill(signal);
      } catch (childErr) {
        const childCode = (childErr as NodeJS.ErrnoException | null)?.code;
        if (childCode !== 'ESRCH') throw childErr;
      }
      return;
    }
    try {
      child.kill(signal);
    } catch (childErr) {
      const childCode = (childErr as NodeJS.ErrnoException | null)?.code;
      if (childCode !== 'ESRCH') throw childErr;
    }
  }
}

function isProcessGroupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException | null)?.code !== 'ESRCH';
  }
}

async function waitForProcessGroupExit(pgid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessGroupAlive(pgid)) return true;
    await new Promise((r) => setTimeout(r, 40));
  }
  return !isProcessGroupAlive(pgid);
}

/** Terminate the spawned dev server and any descendants cleanly across POSIX and Windows. */
export async function terminateDevServerTree(
  child: ChildProcess,
  platform: NodeJS.Platform | string = process.platform
): Promise<void> {
  if (!child.pid) {
    return;
  }
  const pgid = child.pid;
  if (child.exitCode !== null || child.signalCode !== null) {
    if (platform !== 'win32' && isProcessGroupAlive(pgid)) {
      killSignalIgnoringEsrch(pgid, child, 'SIGKILL');
      await waitForProcessGroupExit(pgid, 500);
    }
    return;
  }
  if (platform === 'win32') {
    await new Promise<void>((resolve) => {
      execFile(
        'taskkill',
        ['/F', '/T', '/PID', String(pgid)],
        { windowsHide: true, timeout: 4000 },
        () => resolve()
      );
    });
    await waitForChildExit(child, 500);
    return;
  }
  killSignalIgnoringEsrch(pgid, child, 'SIGTERM');
  const exitedGracefully = await waitForChildExit(child, 1200);
  if (!exitedGracefully) {
    killSignalIgnoringEsrch(pgid, child, 'SIGKILL');
    await waitForChildExit(child, 500);
  }
  // A package-manager wrapper (`npm`/`pnpm`) can exit immediately on SIGTERM while a
  // detached grandchild HTTP server (`node server.js`) stays alive draining keep-alive sockets.
  if (!(await waitForProcessGroupExit(pgid, 400))) {
    killSignalIgnoringEsrch(pgid, child, 'SIGKILL');
    await waitForProcessGroupExit(pgid, 500);
  }
}

export function spawnDevServerChild(
  spec: { command: string; args: string[] },
  cwd: string,
  env: NodeJS.ProcessEnv
): ChildProcess {
  return spawn(spec.command, spec.args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    windowsHide: true,
    shell: false
  });
}
