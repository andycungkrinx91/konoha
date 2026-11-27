import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { promisify } from 'node:util';
import { execFile, type ExecFileOptions } from 'node:child_process';
import { log, type BridgeUiContext } from '../utils';

interface VscodeLike {
  workspace: {
    workspaceFolders?: Array<{ uri: { fsPath: string } }>;
  };
  extensions: {
    getExtension: (id: string) => { extensionPath: string } | undefined;
  };
}

let vscode: VscodeLike | undefined;
try {
  vscode = require('vscode') as VscodeLike;
} catch { /* intentional best-effort fallback: failure here must never crash the runtime */ }

const execFileAsync = promisify(execFile);

/**
 * Passive sidecar discovery (cross-platform: Windows, macOS, Linux).
 * Finds the running language_server process and extracts ports, CSRF tokens, and cert path
 * without storing or transmitting user OAuth credentials.
 */

export const SIDECAR_BINARY_NAMES: Record<'win32' | 'darwin' | 'linux', string[]> = {
  win32: ['language_server_windows_x64.exe', 'agy.exe'],
  darwin: ['language_server_macos_arm', 'language_server_macos', 'agy'],
  linux: ['language_server_linux', 'agy'],
};

export interface ProcessInfo {
  pid: string;
  commandLine: string;
  user: string;
}

export interface PlatformStrategy {
  findProcess: (currentWorkspaceId: string | null) => Promise<ProcessInfo | null>;
  findListeningPorts: (pid: string) => Promise<number[]>;
}

export interface PlatformStrategyResult {
  strategy: PlatformStrategy;
  binaryNames: string[];
  primaryBinaryName: string;
  platform: 'win32' | 'darwin' | 'linux';
}

export interface SidecarInfo {
  extensionServerPort: number;
  actualPorts: number[];
  csrfTokens: string[];
  certPath: string | null;
  pid: string;
}

export interface SidecarDiscoveryContext extends BridgeUiContext {
  sidecarInfo?: SidecarInfo | null;
  sidecarInfoTimestamp?: number;
  SIDECAR_CACHE_TTL?: number;
}

export interface LivenessResult {
  live: boolean;
  reason: string;
}

/**
 * Encode a VS Code workspace fsPath to the sidecar's --workspace_id format.
 * Example: 'x:/code/marcodiniz/ag-local-bridge' -> 'file_x_3A_code_marcodiniz_ag_local_bridge'.
 */
function encodeWorkspaceId(fsPath: string): string {
  const p = fsPath.replace(/\\/g, '/').replace(/^\//, '');
  return (
    'file_' +
    p
      .replace(/:\//, '_3A_')
      .replace(/:/g, '_3A_')
      .replace(/\//g, '_')
      .replace(/-/g, '_')
  );
}

function getCurrentWorkspaceId(): string | null {
  try {
    const folders = vscode?.workspace.workspaceFolders;
    if (!folders || folders.length === 0) return null;
    return encodeWorkspaceId(folders[0].uri.fsPath);
  } catch {
    return null;
  }
}

function rankProcessCandidate(proc: ProcessInfo, currentWorkspaceId: string | null): number {
  const user = (() => {
    try {
      return os.userInfo().username;
    } catch {
      return null;
    }
  })();

  let score = 0;
  if (proc.commandLine.includes('/resources/app/extensions/antigravity/bin/')) score += 100;
  if (proc.commandLine.includes('--extension_server_csrf_token')) score += 50;
  if (proc.commandLine.includes('--random_port')) score += 20;
  if (proc.commandLine.includes('--server_port')) score += 10;
  if (user && proc.user === user) score += 30;
  if (proc.commandLine.startsWith('/usr/local/bin/')) score -= 40;
  if (proc.commandLine.includes('--enable_lsp')) score += 30;

  // Case-insensitive match guards against Windows drive-letter casing differences (C: vs c:).
  if (currentWorkspaceId) {
    const wsMatch = proc.commandLine.match(/--workspace_id\s+(\S+)/);
    if (wsMatch && wsMatch[1].toLowerCase() === currentWorkspaceId.toLowerCase()) {
      score += 200;
    }
  }

  return score;
}

function chooseBestProcess(candidates: ProcessInfo[], currentWorkspaceId: string | null): ProcessInfo | null {
  if (!candidates || candidates.length === 0) return null;
  return [...candidates].sort(
    (a, b) => rankProcessCandidate(b, currentWorkspaceId) - rankProcessCandidate(a, currentWorkspaceId)
  )[0];
}

async function execWithFallback(
  cmdBase: string,
  cmdAbsolute: string,
  args: string[],
  options: ExecFileOptions & { encoding: 'utf8' }
): Promise<{ stdout: string; stderr: string }> {
  try {
    return await execFileAsync(cmdBase, args, options);
  } catch (err) {
    const errObj = err as { code?: string };
    if (errObj.code === 'ENOENT' && cmdAbsolute) {
      return await execFileAsync(cmdAbsolute, args, options);
    }
    throw err;
  }
}

async function _getSingleProcessCommandLine(pid: string, wmicExe: string): Promise<ProcessInfo | null> {
  try {
    const { stdout: cmdOut } = await execWithFallback(
      'wmic',
      wmicExe,
      ['process', 'where', `ProcessId=${pid}`, 'get', 'CommandLine', '/FORMAT:LIST'],
      { encoding: 'utf8', timeout: 3000 }
    );
    const cmdMatch = cmdOut && cmdOut.match(/CommandLine=(.+)/);
    return cmdMatch ? { pid, commandLine: cmdMatch[1].trim(), user: '' } : null;
  } catch {
    return null;
  }
}

async function _findViaTasklistAndWmic(
  binaryName: string,
  tasklistExe: string,
  wmicExe: string,
  currentWorkspaceId: string | null
): Promise<ProcessInfo | null> {
  try {
    const { stdout: taskOut } = await execWithFallback(
      'tasklist',
      tasklistExe,
      ['/FI', `IMAGENAME eq ${binaryName}`, '/FO', 'CSV', '/NH'],
      { encoding: 'utf8', timeout: 3000 }
    );
    if (!taskOut || !taskOut.trim() || taskOut.includes('No tasks')) return null;

    const pids = taskOut
      .trim()
      .split('\n')
      .map((line) => {
        const m = line.match(/"[^"]+","(\d+)"/);
        return m ? m[1] : null;
      })
      .filter((pid): pid is string => Boolean(pid));

    const candidates: ProcessInfo[] = [];
    for (const pid of pids) {
      const candidate = await _getSingleProcessCommandLine(pid, wmicExe);
      if (candidate) candidates.push(candidate);
    }
    return chooseBestProcess(candidates, currentWorkspaceId);
  } catch {
    return null;
  }
}

async function _findViaWmicFullScan(
  binaryName: string,
  wmicExe: string,
  currentWorkspaceId: string | null
): Promise<ProcessInfo | null> {
  try {
    const { stdout } = await execWithFallback(
      'wmic',
      wmicExe,
      ['process', 'where', `Name='${binaryName}'`, 'get', 'ProcessId,CommandLine', '/FORMAT:CSV'],
      { encoding: 'utf8', timeout: 5000 }
    );
    if (!stdout || !stdout.trim()) return null;

    const lines = stdout
      .trim()
      .split('\n')
      .filter((l) => l.trim() && !l.startsWith('Node'));
    const candidates = lines
      .map((line): ProcessInfo | null => {
        const parts = line.trim().split(',');
        if (parts.length < 3) return null;
        const pid = parts[parts.length - 1].trim();
        const commandLine = parts.slice(1, -1).join(',').trim();
        return pid && commandLine ? { pid, commandLine, user: '' } : null;
      })
      .filter((proc): proc is ProcessInfo => proc !== null);

    return chooseBestProcess(candidates, currentWorkspaceId);
  } catch {
    return null;
  }
}

async function _findViaPowerShell(
  binaryName: string,
  powershellExe: string,
  currentWorkspaceId: string | null
): Promise<ProcessInfo | null> {
  try {
    const psCmd = `Get-CimInstance Win32_Process -Filter "Name='${binaryName}'" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress`;
    const { stdout } = await execWithFallback(
      'powershell.exe',
      powershellExe,
      ['-NoProfile', '-NonInteractive', '-Command', psCmd],
      { encoding: 'utf8', timeout: 10000 }
    );
    if (!stdout || !stdout.trim()) return null;

    const rawParsed = JSON.parse(stdout.trim()) as unknown;
    const list = (Array.isArray(rawParsed) ? rawParsed : [rawParsed]) as Array<{
      ProcessId?: number | string;
      CommandLine?: string;
    }>;

    const candidates: ProcessInfo[] = list
      .filter((p) => Boolean(p && p.ProcessId && p.CommandLine))
      .map((p) => ({
        pid: String(p.ProcessId),
        commandLine: String(p.CommandLine),
        user: '',
      }));

    return chooseBestProcess(candidates, currentWorkspaceId);
  } catch {
    return null;
  }
}

function windowsStrategy(binaryNames: string[]): PlatformStrategy {
  return {
    async findProcess(currentWorkspaceId) {
      const sysRoot = process.env.SystemRoot || 'C:\\Windows';
      const tasklistExe = `${sysRoot}\\System32\\tasklist.exe`;
      const wmicExe = `${sysRoot}\\System32\\wbem\\wmic.exe`;
      const powershellExe = `${sysRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;

      for (const binaryName of binaryNames) {
        const found =
          (await _findViaTasklistAndWmic(binaryName, tasklistExe, wmicExe, currentWorkspaceId)) ||
          (await _findViaWmicFullScan(binaryName, wmicExe, currentWorkspaceId)) ||
          (await _findViaPowerShell(binaryName, powershellExe, currentWorkspaceId));
        if (found) return found;
      }

      return null;
    },

    async findListeningPorts(pid) {
      const sysRoot = process.env.SystemRoot || 'C:\\Windows';
      const netstatExe = `${sysRoot}\\System32\\netstat.exe`;
      try {
        const { stdout } = await execWithFallback('netstat', netstatExe, ['-ano'], {
          encoding: 'utf8',
          timeout: 5000,
        });
        return stdout
          .split('\n')
          .filter((l) => l.includes(pid) && l.includes('LISTENING'))
          .map((l) => {
            const m = l.match(/127\.0\.0\.1:(\d+)/);
            return m ? parseInt(m[1], 10) : null;
          })
          .filter((port): port is number => port !== null && !Number.isNaN(port));
      } catch {
        return [];
      }
    },
  };
}

async function _findProcessViaPsAux(
  binaryNames: string[],
  currentWorkspaceId: string | null
): Promise<ProcessInfo | null> {
  const { stdout } = await execFileAsync('/bin/ps', ['aux'], { encoding: 'utf8', timeout: 5000 });
  const candidates = stdout
    .split('\n')
    .filter((l) => binaryNames.some((binaryName) => l.includes(binaryName)) && !l.includes('grep'))
    .map((line): ProcessInfo => {
      const parts = line.trim().split(/\s+/);
      return {
        user: parts[0] || '',
        pid: parts[1] || '',
        commandLine: parts.slice(10).join(' '),
      };
    })
    .filter((proc) => Boolean(proc.pid && proc.commandLine));

  return chooseBestProcess(candidates, currentWorkspaceId);
}

function darwinStrategy(binaryNames: string[]): PlatformStrategy {
  return {
    findProcess: (currentWorkspaceId) => _findProcessViaPsAux(binaryNames, currentWorkspaceId),

    async findListeningPorts(pid) {
      try {
        const { stdout } = await execFileAsync('lsof', ['-iTCP', '-sTCP:LISTEN', '-nP', '-a', '-p', pid], {
          encoding: 'utf8',
          timeout: 5000,
        });
        return stdout
          .split('\n')
          .map((l) => {
            const m = l.match(/(?:127\.0\.0\.1|\*|localhost):(\d+)/);
            return m ? parseInt(m[1], 10) : null;
          })
          .filter((port): port is number => port !== null && !Number.isNaN(port));
      } catch {
        return [];
      }
    },
  };
}

function linuxStrategy(binaryNames: string[]): PlatformStrategy {
  return {
    findProcess: (currentWorkspaceId) => _findProcessViaPsAux(binaryNames, currentWorkspaceId),

    async findListeningPorts(pid) {
      try {
        const { stdout } = await execFileAsync('ss', ['-tlnp'], { encoding: 'utf8', timeout: 5000 });
        return stdout
          .split('\n')
          .filter((l) => l.includes(`pid=${pid}`))
          .map((l) => {
            const m = l.match(/(?:127\.0\.0\.1|\*|0\.0\.0\.0):(\d+)/);
            return m ? parseInt(m[1], 10) : null;
          })
          .filter((port): port is number => port !== null && !Number.isNaN(port));
      } catch {
        return [];
      }
    },
  };
}

function getPlatformStrategy(platformOverride?: string): PlatformStrategyResult {
  const platformRaw = platformOverride || os.platform();
  if (platformRaw !== 'win32' && platformRaw !== 'darwin' && platformRaw !== 'linux') {
    throw new Error(`Unsupported platform for sidecar discovery: ${platformRaw}`);
  }
  const binaryNames = SIDECAR_BINARY_NAMES[platformRaw];

  const factories: Record<'win32' | 'darwin' | 'linux', (names: string[]) => PlatformStrategy> = {
    win32: windowsStrategy,
    darwin: darwinStrategy,
    linux: linuxStrategy,
  };

  return {
    strategy: factories[platformRaw](binaryNames),
    binaryNames,
    primaryBinaryName: binaryNames[0],
    platform: platformRaw,
  };
}

let _discoveryInFlight: Promise<SidecarInfo | null> | null = null;

async function discoverSidecar(ctx: SidecarDiscoveryContext): Promise<SidecarInfo | null> {
  if (
    ctx.sidecarInfo &&
    typeof ctx.sidecarInfoTimestamp === 'number' &&
    typeof ctx.SIDECAR_CACHE_TTL === 'number' &&
    Date.now() - ctx.sidecarInfoTimestamp < ctx.SIDECAR_CACHE_TTL
  ) {
    return ctx.sidecarInfo;
  }

  // Serialize concurrent discovery calls so at most one PowerShell/wmic/ps scan runs at once.
  if (_discoveryInFlight) return _discoveryInFlight;

  _discoveryInFlight = _discoverSidecarOnce(ctx).finally(() => {
    _discoveryInFlight = null;
  });
  return _discoveryInFlight;
}

async function _discoverSidecarOnce(ctx: SidecarDiscoveryContext): Promise<SidecarInfo | null> {
  try {
    const { strategy, binaryNames } = getPlatformStrategy();
    const currentWorkspaceId = getCurrentWorkspaceId();

    const proc = await strategy.findProcess(currentWorkspaceId);
    if (!proc) {
      log(ctx, `⚠️ Sidecar process not found (looking for ${binaryNames.join(', ')} on ${os.platform()})`);
      return null;
    }

    const { pid, commandLine } = proc;
    const extPortMatch = commandLine.match(/--extension_server_port\s+(\d+)/);
    const extCsrfMatch = commandLine.match(/--extension_server_csrf_token\s+([a-f0-9-]+)/);
    const mainCsrfMatch = commandLine.match(/--csrf_token\s+([a-f0-9-]+)/);
    const serverPortMatch = commandLine.match(/--server_port\s+(\d+)/);
    const lspPortMatch = commandLine.match(/--lsp_port[= ](\d+)/);

    const actualPorts = await strategy.findListeningPorts(pid);
    const extPortVal = extPortMatch ? parseInt(extPortMatch[1], 10) : null;
    if (!extPortVal && actualPorts.length === 0) {
      log(ctx, `⚠️ Could not find sidecar listening port (PID=${pid}, cmdLine=${commandLine.length} chars)`);
      const redactedCmd = commandLine
        .replace(/(--(?:extension_server_)?csrf_token[=\s]+)\S+/gi, '$1[REDACTED]')
        .replace(/(--(?:api[-_]?key|token|secret)[=\s]+)\S+/gi, '$1[REDACTED]');
      log(ctx, `⚠️ CommandLine: ${redactedCmd.substring(0, 300)}`);
      return null;
    }

    const agExt = vscode?.extensions.getExtension('google.antigravity');
    let certPath: string | null = null;
    if (agExt) {
      const candidate = path.join(agExt.extensionPath, 'dist', 'languageServer', 'cert.pem');
      if (fs.existsSync(candidate)) certPath = candidate;
    }
    if (!certPath) {
      const binMatch = commandLine.match(/(\/opt\/antigravity-ide\/.+?\/extensions\/\w+\/bin\/)/);
      if (binMatch) {
        const resolved = path.resolve(binMatch[1], '..', 'dist', 'languageServer', 'cert.pem');
        if (fs.existsSync(resolved)) certPath = resolved;
      }
    }

    const csrfTokens: string[] = [];
    if (mainCsrfMatch) csrfTokens.push(mainCsrfMatch[1]);
    if (extCsrfMatch) csrfTokens.push(extCsrfMatch[1]);
    if (csrfTokens.length === 0) csrfTokens.push('');

    const portsToTry = [
      ...new Set(
        [
          extPortVal,
          serverPortMatch ? parseInt(serverPortMatch[1], 10) : null,
          lspPortMatch ? parseInt(lspPortMatch[1], 10) : null,
          ...actualPorts,
        ].filter((p): p is number => typeof p === 'number' && !Number.isNaN(p) && p > 0)
      ),
    ];

    ctx.sidecarInfo = {
      extensionServerPort: extPortVal || portsToTry[0],
      actualPorts: portsToTry,
      csrfTokens,
      certPath,
      pid,
    };
    ctx.sidecarInfoTimestamp = Date.now();

    const wsMatchNote = currentWorkspaceId
      ? proc.commandLine.match(/--workspace_id\s+(\S+)/)?.[1] === currentWorkspaceId
        ? ' (workspace match ✅)'
        : ' (workspace mismatch ⚠️)'
      : '';
    log(
      ctx,
      `✅ Sidecar discovered on ${os.platform()}: PID=${pid} ports=[${portsToTry.join(',')}] tokens=${csrfTokens.length} cert=${certPath ? 'yes' : 'no'}${wsMatchNote}`
    );
    return ctx.sidecarInfo;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log(ctx, `❌ Sidecar discovery failed: ${msg}`, true);
    return null;
  }
}

const _livenessCache: { ts: number; result: LivenessResult | null } = { ts: 0, result: null };
const _livenessCacheMs = 3000;

async function _livenessWindows(binaryNames: string[]): Promise<LivenessResult> {
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const tasklistExe = `${sysRoot}\\System32\\tasklist.exe`;
  for (const bin of binaryNames) {
    try {
      const { stdout } = await execWithFallback(
        'tasklist',
        tasklistExe,
        ['/FI', `IMAGENAME eq ${bin}`, '/FO', 'CSV', '/NH'],
        { encoding: 'utf8', timeout: 1500 }
      );
      const out = (stdout || '').trim();
      if (out && !/No tasks/i.test(out)) {
        const firstPidMatch = out.split(/\r?\n/)[0].match(/"[^"]+","(\d+)"/);
        return { live: true, reason: `${bin} running (pid=${firstPidMatch ? firstPidMatch[1] : '?'})` };
      }
    } catch {
      // tasklist failure for one binary — try the next
    }
  }
  return { live: false, reason: `none of ${binaryNames.join(', ')} running` };
}

async function _livenessUnix(
  binaryNames: string[],
  psArgs: string[],
  grepPattern: RegExp
): Promise<LivenessResult> {
  try {
    const { stdout } = await execFileAsync('/bin/ps', psArgs, { encoding: 'utf8', timeout: 1500 });
    const lines = (stdout || '').split('\n');
    for (const line of lines) {
      const fields = line.trim().split(/\s+/);
      if (fields.length < 2) continue;
      const comm = fields[1];
      if (comm === 'PID' || comm === 'COMMAND') continue;
      const m = comm.match(grepPattern);
      if (m) {
        return { live: true, reason: `${m[0]} running (pid=${fields[0]})` };
      }
    }
  } catch {
    // ps failed — assume not live rather than crashing the bridge
  }
  return { live: false, reason: `none of ${binaryNames.join(', ')} running` };
}

/**
 * Returns whether ANY Antigravity binary (agy CLI or Antigravity IDE's
 * embedded language_server) is currently executing on this machine.
 * Result is cached for 3 seconds to absorb repeated `syncBridges()` ticks.
 */
async function isAntigravitySessionLive(): Promise<LivenessResult> {
  const now = Date.now();
  if (_livenessCache.result && now - _livenessCache.ts < _livenessCacheMs) {
    return _livenessCache.result;
  }

  const { binaryNames } = getPlatformStrategy();
  let result: LivenessResult;
  if (process.platform === 'win32') {
    result = await _livenessWindows(binaryNames);
  } else if (process.platform === 'darwin') {
    result = await _livenessUnix(binaryNames, ['-ax', '-o', 'pid,comm'], /^(agy|language_server_mac(os|os_arm)?)$/);
  } else {
    // Linux comm field is truncated to TASK_COMM_LEN = 15 chars by the kernel.
    result = await _livenessUnix(
      binaryNames,
      ['-A', '-o', 'pid,comm'],
      /^(agy|language_server(_linux|_linux_x64|_linux_arm64)?)$/
    );
  }

  _livenessCache.ts = now;
  _livenessCache.result = result;
  return result;
}

export {
  discoverSidecar,
  isAntigravitySessionLive,
  getPlatformStrategy,
  encodeWorkspaceId
};
