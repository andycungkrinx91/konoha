/**
 * Cross-platform helpers shared by CLI, MCP managers, and file tools.
 */

import { execSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { loadPrimitives } from './primitives_bridge.js';
import { swallow } from './swallowed_error.js';

export interface SafeSymlinkResult {
  ok: boolean;
  mode?: 'symlink' | 'copy';
  error?: string;
}

export interface CommandSpecObject {
  executable: string;
  prefixArgs?: string[];
}

export interface NormalizedCommand<E = unknown> {
  executable: E;
  prefixArgs: string[];
}

const IS_WIN = process.platform === 'win32';
const _statCache = new Map<string, { exists: boolean; ts: number }>();

function fileExists(p: fs.PathLike | null | undefined): boolean {
  if (!p) return false;
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

function fileExistsCached(p: string | null | undefined, maxAgeMs = 5000): boolean {
  if (!p) return false;
  const now = Date.now();
  const cached = _statCache.get(p);
  if (cached && now - cached.ts < maxAgeMs) {
    return cached.exists;
  }
  const exists = fileExists(p);
  _statCache.set(p, { exists, ts: now });
  return exists;
}

function clearFileStatCache(): void {
  _statCache.clear();
}

function ensureDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function stripWinExtendedPrefix<T>(p: T): T | string {
  if (typeof p !== 'string' || !p) return p;
  return loadPrimitives().stripWinExtendedPrefix(p);
}

function normPath(p: string): string;
function normPath<T>(p: T): T;
function normPath(p: unknown): unknown {
  if (!p || typeof p !== 'string') return p;
  const stripped = String(stripWinExtendedPrefix(p));
  const normalized = path.normalize(stripped);
  const reStripped = String(stripWinExtendedPrefix(normalized));
  return IS_WIN ? reStripped.toLowerCase() : reStripped;
}

function normalizePath(p: string): string;
function normalizePath<T>(p: T): T;
function normalizePath(p: unknown): unknown {
  if (!p || typeof p !== 'string') return p;
  const stripped = String(stripWinExtendedPrefix(p));
  const normalized = path.normalize(stripped);
  return normalized.replace(/\\/g, '/');
}

function canonicalExistingPath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  const realpath = fs.realpathSync.native || fs.realpathSync;
  try {
    return normPath(realpath(resolved));
  } catch {
    const tail: string[] = [];
    let cur = resolved;
    while (cur && cur !== path.dirname(cur)) {
      try {
        return normPath(path.join(realpath(cur), ...tail));
      } catch {
        tail.unshift(path.basename(cur));
        cur = path.dirname(cur);
      }
    }
    return normPath(resolved);
  }
}

function isSamePath(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (normPath(path.resolve(a)) === normPath(path.resolve(b))) return true;
  return canonicalExistingPath(a) === canonicalExistingPath(b);
}

function _removeExistingLink(linkPath: string): void {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(linkPath);
  } catch {
    return;
  }
  try {
    if (stat.isSymbolicLink() || stat.isDirectory()) {
      fs.rmSync(linkPath, { recursive: true, force: true });
    } else {
      fs.unlinkSync(linkPath);
    }
  } catch { /* ignore */ }
}

function _fallbackDirectoryCopy(target: string, linkPath: string, origErr: unknown): SafeSymlinkResult {
  const origMsg = origErr instanceof Error ? origErr.message : String(origErr);
  try {
    if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
      fs.cpSync(target, linkPath, { recursive: true });
      return { ok: true, mode: 'copy' };
    }
  } catch (copyErr) {
    const copyMsg = copyErr instanceof Error ? copyErr.message : String(copyErr);
    return { ok: false, error: origMsg + ' / copy: ' + copyMsg };
  }
  return { ok: false, error: origMsg };
}

function safeSymlink(target: string, linkPath: string): SafeSymlinkResult {
  try {
    ensureDir(path.dirname(linkPath));
    _removeExistingLink(linkPath);
    const type = IS_WIN ? 'junction' : 'dir';
    fs.symlinkSync(target, linkPath, type);
    return { ok: true, mode: 'symlink' };
  } catch (err) {
    return _fallbackDirectoryCopy(target, linkPath, err);
  }
}

function expandUser(rawPath: string): string;
function expandUser<T>(rawPath: T): T;
function expandUser(rawPath: unknown): unknown {
  if (!rawPath || typeof rawPath !== 'string') {
    return rawPath;
  }
  if (!rawPath.startsWith('~')) {
    return rawPath;
  }
  if (rawPath === '~') {
    return os.homedir();
  }
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return rawPath;
}

function uriToPath(uri: unknown): string | null {
  if (!uri || typeof uri !== 'string') {
    return null;
  }
  let p = uri;
  if (uri.startsWith('file://')) {
    try {
      const url = new URL(uri);
      const decodedPath = decodeURIComponent(url.pathname);
      p = url.host ? `//${url.host}${decodedPath}` : decodedPath;
    } catch {
      p = uri.replace(/^file:\/\//, '');
    }
  } else if (uri.startsWith('file:/')) {
    try {
      p = decodeURIComponent(uri.slice(5));
    } catch {
      p = uri.slice(5);
    }
  }
  if (IS_WIN && /^\/[A-Za-z]:/.test(p)) {
    p = p.slice(1);
  }
  if (IS_WIN) {
    p = String(stripWinExtendedPrefix(p));
  }
  return path.normalize(p);
}

function detectPython(): string | null {
  const candidates = IS_WIN
    ? [{ command: 'py', args: ['-3'] }, { command: 'py', args: [] }, { command: 'python3', args: [] }, { command: 'python', args: [] }]
    : [{ command: 'python3', args: [] }, { command: 'python', args: [] }];
  for (const candidate of candidates) {
    try {
      const res = spawnSync(candidate.command, [...candidate.args, '--version'], {
        encoding: 'utf-8',
        shell: false,
        windowsHide: true
      });
      const version = `${res.stdout || ''}${res.stderr || ''}`;
      if (res.status === 0 && version.includes('Python 3')) {
        return candidate.args.length > 0 ? `${candidate.command} ${candidate.args.join(' ')}` : candidate.command;
      }
    } catch { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }
  }
  return null;
}

function detectPythonOrDefault(): string {
  return detectPython() || (IS_WIN ? 'python' : 'python3');
}

function normalizeCommand(command: string | readonly unknown[] | CommandSpecObject): NormalizedCommand<string>;
function normalizeCommand(command: unknown): NormalizedCommand<unknown>;
function normalizeCommand(command: unknown): NormalizedCommand<unknown> {
  if (Array.isArray(command)) {
    return {
      executable: typeof command[0] === 'string' ? command[0] : String(command[0] ?? ''),
      prefixArgs: command.slice(1).map((v) => String(v))
    };
  }
  if (command && typeof command === 'object' && 'executable' in command) {
    const spec = command as { executable?: unknown; prefixArgs?: unknown };
    if (spec.executable) {
      return {
        executable: String(spec.executable),
        prefixArgs: Array.isArray(spec.prefixArgs) ? spec.prefixArgs.map((v) => String(v)) : []
      };
    }
  }
  if (typeof command !== 'string') {
    return { executable: command, prefixArgs: [] };
  }
  const trimmed = command.trim();
  if (!trimmed) return { executable: '', prefixArgs: [] };
  if (trimmed.startsWith('[')) {
    try {
      return normalizeCommand(JSON.parse(trimmed));
    } catch { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }
  }
  if (fileExistsCached(trimmed)) {
    return { executable: trimmed, prefixArgs: [] };
  }
  if (trimmed.startsWith('"')) {
    const nextQuote = trimmed.indexOf('"', 1);
    if (nextQuote !== -1) {
      const exe = trimmed.slice(1, nextQuote);
      const rest = trimmed.slice(nextQuote + 1).trim();
      const prefixArgs = rest ? rest.split(/\s+/) : [];
      return { executable: exe, prefixArgs };
    }
  }
  const parts = trimmed.split(/\s+/);
  if (parts.length > 1) {
    return { executable: parts[0], prefixArgs: parts.slice(1) };
  }
  return { executable: trimmed, prefixArgs: [] };
}

function getUvCommand(): string {
  try {
    const result = spawnSync('uv', ['--version'], { stdio: 'ignore', windowsHide: true });
    if (result.status === 0) return 'uv';
  } catch { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }

  const home = os.homedir();
  const localPaths = IS_WIN
    ? [
        path.join(home, '.local', 'bin', 'uv.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'programs', 'uv', 'uv.exe')
      ]
    : [
        path.join(home, '.local', 'bin', 'uv'),
        path.join(home, '.cargo', 'bin', 'uv'),
        '/usr/local/bin/uv',
        '/usr/bin/uv'
      ];

  for (const p of localPaths) {
    if (p && fileExists(p)) {
      try {
        const result = spawnSync(p, ['--version'], { stdio: 'ignore', windowsHide: true });
        if (result.status !== 0) throw new Error('uv probe failed');
        return p;
      } catch { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }
    }
  }
  return 'uv';
}

const commandAvailabilityCache = new Map<string, boolean>();

function isCommandAvailable(cmd: string): boolean {
  const cacheKey = `${process.env.PATH || ''}::${cmd}`;
  const cached = commandAvailabilityCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const probe = IS_WIN ? 'where.exe' : 'which';
  let available = false;
  try {
    const run = spawnSync(probe, [cmd], {
      encoding: 'utf-8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    available = run.status === 0 && Boolean((run.stdout || '').trim());
  } catch {
    available = false;
  }
  if (commandAvailabilityCache.size > 256) {
    commandAvailabilityCache.clear();
  }
  commandAvailabilityCache.set(cacheKey, available);
  return available;
}

let _lastPreEnsurePath: string | null = null;
let _lastPostEnsurePath: string | null = null;

/**
 * Well-known per-user bin dirs that install CLI harnesses, in absolute form.
 *
 * Resolvers must consult these directly instead of trusting PATH order: PATH is
 * mutated by `ensureUserBinInPath()`, so a lookup that ran before that mutation
 * reported an installed binary as missing. One list, one home, so the harness
 * gate and the Yamanaka client-target resolver cannot drift apart.
 */
function userBinDirs(): string[] {
  const home = os.homedir();
  return IS_WIN
    ? [
        path.join(process.env.APPDATA || '', 'npm'),
        path.join(process.env.LOCALAPPDATA || '', 'pnpm'),
        path.join(home, '.cargo', 'bin'),
        path.join(home, '.bun', 'bin'),
        path.join(home, '.opencode', 'bin'),
        path.join(home, '.local', 'bin')
      ]
    : [
        path.join(home, '.local', 'bin'),
        path.join(home, '.local', 'share', 'pnpm'),
        path.join(home, '.opencode', 'bin'),
        path.join(home, '.bun', 'bin'),
        path.join(home, '.cargo', 'bin'),
        '/usr/local/bin',
        '/opt/homebrew/bin'
      ];
}

function ensureUserBinInPath(): void {
  const currentPath = process.env.PATH || process.env.Path || '';
  // Same shared list as the resolvers, plus rtk's own install dir, which only the
  // PATH bootstrap needs.
  const rtkDir = IS_WIN ? path.join(process.env.LOCALAPPDATA || '', 'programs', 'rtk') : '';
  const extraPaths = rtkDir ? [...userBinDirs(), rtkDir] : userBinDirs();

  const currentParts = currentPath.split(path.delimiter);
  const toAdd = extraPaths.filter((p) => fileExists(p) && !currentParts.includes(p));
  if (toAdd.length > 0) {
    const updatedPath = [...toAdd, currentPath].filter(Boolean).join(path.delimiter);
    _lastPreEnsurePath = currentPath;
    _lastPostEnsurePath = updatedPath;
    process.env.PATH = updatedPath;
  }
}

function getCallerPathEnv(): string {
  const currentPath = process.env.PATH || process.env.Path || '';
  if (_lastPostEnsurePath !== null && currentPath === _lastPostEnsurePath) {
    return _lastPreEnsurePath ?? '';
  }
  return currentPath;
}

// Automatically ensure user bin paths are in PATH upon importing platform_utils
ensureUserBinInPath();

function getRtkCommand(): string | null {
  ensureUserBinInPath();
  try {
    const result = spawnSync('rtk', ['--version'], {
      encoding: 'utf-8',
      timeout: 5000,
      windowsHide: true,
      ...(IS_WIN ? { shell: true } : {})
    });
    if (result.status === 0) return 'rtk';
  } catch { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }

  const home = os.homedir();
  const localPaths = IS_WIN
    ? [
        path.join(home, '.local', 'bin', 'rtk.exe'),
        path.join(home, '.cargo', 'bin', 'rtk.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'programs', 'rtk', 'rtk.exe')
      ]
    : [
        path.join(home, '.local', 'bin', 'rtk'),
        path.join(home, '.cargo', 'bin', 'rtk'),
        '/usr/local/bin/rtk',
        '/usr/bin/rtk',
        '/opt/homebrew/bin/rtk'
      ];

  for (const p of localPaths) {
    if (p && fileExists(p)) {
      try {
        const result = spawnSync(p, ['--version'], { encoding: 'utf-8', timeout: 5000, windowsHide: true });
        if (result.status === 0) return p;
      } catch { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }
    }
  }
  return null;
}

function isRtkInstalled(): boolean {
  return getRtkCommand() !== null;
}

function checkPortActive(port: number | string, host = '127.0.0.1'): Promise<boolean> {
  const targetPort = typeof port === 'number' ? Math.trunc(port) : parseInt(port, 10);
  if (Number.isNaN(targetPort) || targetPort < 1 || targetPort > 65535) {
    return Promise.resolve(false);
  }
  const targetHost = (host === 'localhost' || host === '127.0.0.1' || host === '::1') ? host : '127.0.0.1';
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(400);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
    socket.connect(targetPort, targetHost);
  });
}

function _getPidsOnPortWindows(port: number, pids: Set<number>): void {
  try {
    const out = execSync(`netstat -ano | findstr :${port}`, { encoding: 'utf8', windowsHide: true });
    for (const line of out.split('\n')) {
      const parts = line.trim().split(/\s+/);
      if (parts.length >= 5 && parts[1] && parts[1].includes(`:${port}`)) {
        const pid = parseInt(parts[parts.length - 1], 10);
        if (Number.isFinite(pid) && pid > 0) pids.add(pid);
      }
    }
  } catch { /* intentional best-effort fallback */ }
}

function _parseNumericPids(rawOutput: string, pids: Set<number>): void {
  for (const part of rawOutput.trim().split(/\s+/)) {
    const pid = parseInt(part.trim(), 10);
    if (Number.isFinite(pid) && pid > 0) pids.add(pid);
  }
}

function _getPidsOnPortUnix(port: number, pids: Set<number>): void {
  try {
    const out = execSync(`lsof -ti :${port}`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    _parseNumericPids(out, pids);
  } catch { /* intentional best-effort fallback */ }

  if (pids.size === 0) {
    try {
      const out = execSync(`fuser ${port}/tcp 2>/dev/null`, { encoding: 'utf8' });
      _parseNumericPids(out, pids);
    } catch { /* intentional best-effort fallback */ }
  }
}

function getPidsOnPort(port: number): number[] {
  const pids = new Set<number>();
  if (IS_WIN) {
    _getPidsOnPortWindows(port, pids);
  } else {
    _getPidsOnPortUnix(port, pids);
  }
  return Array.from(pids);
}

function _killSinglePid(pid: number, signal: NodeJS.Signals = 'SIGTERM'): void {
  try {
    if (IS_WIN) {
      execSync(`taskkill /F /PID ${pid}`, { stdio: 'ignore', windowsHide: true });
    } else {
      process.kill(pid, signal);
    }
  } catch { /* intentional best-effort fallback */ }
}

async function killProcessOnPort(port: number): Promise<boolean> {
  if (!port || typeof port !== 'number') return false;

  const pids = getPidsOnPort(port);
  for (const pid of pids) {
    _killSinglePid(pid, 'SIGTERM');
  }

  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if (!(await checkPortActive(port))) {
      return true;
    }
  }

  if (!IS_WIN) {
    const remainingPids = getPidsOnPort(port);
    for (const pid of remainingPids) {
      _killSinglePid(pid, 'SIGKILL');
    }

    await new Promise((r) => setTimeout(r, 200));
    return !(await checkPortActive(port));
  }

  return !(await checkPortActive(port));
}

/**
 * Resolve a repo file that lives outside the compiled tree (templates, rules).
 * Probes both `fromDir` and the repository/install root three levels above
 * `packages/kernel/dist`, covering source, root dist, and `~/.konoha` mirrors.
 */
function resolveRepoAsset(segments: string[], fromDir?: string): string | null {
  const envRoot = process.env.KONOHA_UPGRADE_SOURCE_ROOT || '';
  const baseDirs = fromDir
    ? [fromDir]
    : [__dirname, path.resolve(__dirname, '..', '..', '..'), ...(envRoot ? [envRoot] : [])];
  const candidates: string[] = [];
  for (const base of baseDirs) {
    candidates.push(
      path.join(base, ...segments),
      path.join(base, '..', ...segments),
      path.join(base, '..', 'src', ...segments),
      path.join(base, 'src', ...segments),
      path.join(base, 'dist', ...segments),
      path.join(base, 'dist', 'src', ...segments)
    );
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch { /* try the next root */ }
  }
  return null;
}

function _isRunnableCandidate(candidate: string): boolean {
  try {
    const st = fs.statSync(candidate);
    return st.isFile() && (IS_WIN || (st.mode & 0o111) !== 0);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') swallow(err, 'platform_utils#findExecutableOnPath');
    return false;
  }
}

function findExecutableOnPath(bin: string, pathEnv?: string): string | null {
  if (!bin) return null;
  if (path.isAbsolute(bin)) return fileExists(bin) ? bin : null;
  const dirs = (typeof pathEnv === 'string' ? pathEnv : (process.env.PATH || process.env.Path || '')).split(path.delimiter).filter(Boolean);
  for (const d of userBinDirs()) {
    if (d && !dirs.includes(d) && fileExists(d)) dirs.push(d);
  }
  const exts = IS_WIN ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, bin + ext);
      if (_isRunnableCandidate(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Quote a single argument for `cmd.exe /d /s /c "..."` targeting `.cmd`/`.bat` shims.
 * Splits `%` into `^%` outside quotes so `%VAR%` never expands in `cmd.exe`, keeps
 * `&|<>()^` inside quotes without injecting literal carets, doubles embedded `"`
 * cleanly so cmd.exe quote parity never breaks, and doubles trailing `\` before `"`.
 */
function quoteCmdArg(value: string): string {
  const flat = value.replace(/[\r\n]+/g, ' ').replace(/\0/g, '');
  const quoteSegment = (segment: string): string => {
    const escaped = segment
      .replace(/(\\*)"/g, '$1$1""')
      .replace(/(\\+)$/, '$1$1');
    return `"${escaped}"`;
  };
  return flat.split('%').map(quoteSegment).join('^%');
}

function spawnCommandSync(
  bin: string,
  args: string[] = [],
  options: import('node:child_process').SpawnSyncOptionsWithStringEncoding = { encoding: 'utf-8' }
): import('node:child_process').SpawnSyncReturns<string> {
  const resolved = findExecutableOnPath(bin) || bin;
  if (IS_WIN && /\.(cmd|bat)$/i.test(resolved)) {
    const cmdLine = `"${[resolved, ...args].map(quoteCmdArg).join(' ')}"`;
    return spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmdLine], {
      ...options,
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: true
    });
  }
  return spawnSync(resolved, args, { ...options, shell: false, windowsHide: true });
}

export {
  IS_WIN,
  fileExists,
  fileExistsCached,
  clearFileStatCache,
  ensureDir,
  checkPortActive,
  killProcessOnPort,
  stripWinExtendedPrefix,
  normPath,
  normalizePath,
  canonicalExistingPath,
  isSamePath,
  safeSymlink,
  expandUser,
  uriToPath,
  detectPython,
  getUvCommand,
  getRtkCommand,
  isRtkInstalled,
  resolveRepoAsset,
  ensureUserBinInPath,
  userBinDirs,
  getCallerPathEnv,
  isCommandAvailable,
  detectPythonOrDefault,
  normalizeCommand,
  findExecutableOnPath,
  quoteCmdArg,
  spawnCommandSync
};
