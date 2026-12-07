/**
 * Self-exit watchdog for the Konoha MCP server in stdio and detached daemon modes.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { getConfigValue } from './config_access.js';

export interface StdioGuardOptions {
  pollMs?: number;
  idleMs?: number;
  onExit?: (reason: string) => void;
  platform?: NodeJS.Platform;
  initialPpid?: number;
  pidAliveFn?: (pid: number) => boolean;
}

export interface DaemonGuardOptions {
  pollMs?: number;
  pidFile?: string;
  onExit?: (reason: string) => void;
}

function envInt(name: string): number | null {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return null;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function pidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException | null)?.code === 'EPERM';
  }
}

export function readPidFile(pidFile: string): number | null {
  try {
    const pid = parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10);
    return Number.isFinite(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function writePidFile(pidFile: string, pid: number): boolean {
  try {
    fs.writeFileSync(pidFile, String(pid));
    return true;
  } catch {
    return false;
  }
}

function defaultPidFile(): string {
  return path.join(os.homedir(), '.konoha', 'bridge.pid');
}

function defaultOnExit(reason: string): void {
  process.stderr.write(`[mcp konoha] orphan guard: exiting (${reason})\n`);
  process.exit(0);
}

/**
 * Start the stdio-mode watchdog. Exits on parent disappearance or idle timeout expiry.
 */
export function startStdioOrphanGuard(options: StdioGuardOptions = {}): { noteActivity: () => void; stop: () => void } {
  const pollMs = options.pollMs || envInt('KONOHA_MCP_ORPHAN_POLL_MS')
    || (Number(getConfigValue('mcp_orphan_parent_poll_ms', 30000)) || 30000);
  const idleMs = options.idleMs || envInt('KONOHA_MCP_STDIO_IDLE_MS')
    || (Number(getConfigValue('mcp_stdio_idle_timeout_ms', 14400000)) || 14400000);
  const onExit = options.onExit || defaultOnExit;
  const platform = options.platform || process.platform;
  const initialPpid = typeof options.initialPpid === 'number' ? options.initialPpid : process.ppid;
  const checkPidAlive = options.pidAliveFn || pidAlive;
  let lastActivity = Date.now();
  let stopped = false;

  const stop = (): void => {
    stopped = true;
    clearInterval(timer);
  };

  const timer = setInterval(() => {
    if (stopped) return;
    // Detect parent exit on init reparenting (PPID 1), POSIX subreaper adoption,
    // or Windows where PPID remains unchanged after the parent exits.
    const parentDeadWin = platform === 'win32' && initialPpid > 1 && !checkPidAlive(initialPpid);
    const reparented = process.ppid === 1
      || (platform !== 'win32' && initialPpid > 1 && process.ppid !== initialPpid);
    if (parentDeadWin || reparented) {
      stop();
      onExit(parentDeadWin
        ? `parent process ${initialPpid} exited on win32`
        : `parent process is gone (ppid ${initialPpid} -> ${process.ppid})`);
      return;
    }
    if (Date.now() - lastActivity > idleMs) {
      stop();
      onExit(`no client activity for ${idleMs} ms`);
    }
  }, pollMs);
  if (typeof timer.unref === 'function') timer.unref();

  return {
    noteActivity(): void { lastActivity = Date.now(); },
    stop
  };
}

/**
 * Start the daemon-mode watchdog enforcing single-owner `bridge.pid` lifecycle.
 */
export function startDaemonOrphanGuard(options: DaemonGuardOptions = {}): { stop: () => void } {
  const pollMs = options.pollMs || envInt('KONOHA_MCP_DAEMON_POLL_MS')
    || (Number(getConfigValue('mcp_daemon_superseded_poll_ms', 30000)) || 30000);
  const pidFile = options.pidFile || process.env.KONOHA_MCP_BRIDGE_PID_FILE || defaultPidFile();
  const onExit = options.onExit || defaultOnExit;
  const myPid = process.pid;
  const owner = readPidFile(pidFile);
  if (owner !== null && owner !== myPid && pidAlive(owner)) {
    onExit(`another gateway daemon (pid ${owner}) already owns ${pidFile}`);
    return { stop(): void {} };
  }
  writePidFile(pidFile, myPid);
  let stopped = false;

  const stop = (): void => {
    stopped = true;
    clearInterval(timer);
  };

  const timer = setInterval(() => {
    if (stopped) return;
    const current = readPidFile(pidFile);
    if (current === null || current === myPid) return;
    if (!pidAlive(current)) {
      writePidFile(pidFile, myPid);
      return;
    }
    stop();
    onExit(`superseded by gateway daemon pid ${current}`);
  }, pollMs);
  if (typeof timer.unref === 'function') timer.unref();

  return { stop };
}
