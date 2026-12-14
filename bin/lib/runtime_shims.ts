/**
 * bin/lib/runtime_shims.ts — Global CLI shim directory discovery and atomic updates.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { swallow } = require('@konoha/kernel');
const { writeFileWithRetry, rmSyncWithRetry } = require('./prompt') as typeof import('./prompt.js');

export interface ShimContext {
  mode?: number;
  isWin?: boolean;
  sourceCli?: string;
  retryOpts?: import('./prompt.js').WinFsRetryOptions;
}

export interface ShimReport {
  updated: string[];
  created: string[];
  ok: string[];
  failed: Array<{ path: string; error: string }>;
  sourceCli?: string | null;
}

const WIN_SHIM_NAMES = ['konoha.cmd', 'konoha.ps1', 'konoha'] as const;
const WIN_UNSAFE_CMD_RE = /["\r\n%&|<>^]/;

function quoteWinCmdToken(value: string): string {
  const str = String(value);
  if (str.includes('\0') || WIN_UNSAFE_CMD_RE.test(str)) {
    throw new Error(`Unsafe Windows cmd.exe token rejected: ${JSON.stringify(str.slice(0, 64))}`);
  }
  return `"${str}"`;
}

/** Build a cmd.exe /d /s /c command string that preserves quotes across paths with spaces. */
export function buildWinCmdInvocation(cmd: string, args: readonly string[]): string {
  const tokens = [quoteWinCmdToken(cmd), ...args.map(quoteWinCmdToken)];
  return `"${tokens.join(' ')}"`;
}

function probeNpmGlobalBinDir(isWin: boolean): string | null {
  try {
    const res = isWin
      ? spawnSync(
          process.env.ComSpec || 'cmd.exe',
          ['/d', '/s', '/c', buildWinCmdInvocation('npm.cmd', ['config', 'get', 'prefix'])],
          { encoding: 'utf-8', timeout: 30000, windowsVerbatimArguments: true, windowsHide: true }
        )
      : spawnSync('npm', ['config', 'get', 'prefix'], { encoding: 'utf-8', timeout: 30000 });
    const prefix = ((res.stdout || '') + '').trim().split(/\r?\n/).filter(Boolean).pop();
    if (!prefix || !fs.existsSync(prefix)) return null;
    return isWin ? prefix : path.join(prefix, 'bin');
  } catch (err) {
    swallow(err, 'runtime_shims#npmPrefix');
    return null;
  }
}

function probeExistingShimInDir(dir: string, isWin: boolean): boolean {
  const candidates = isWin ? WIN_SHIM_NAMES : (['konoha'] as const);
  for (const name of candidates) {
    const shimFile = path.join(dir, name);
    try {
      if (fs.existsSync(shimFile)) return true;
      fs.lstatSync(shimFile);
      return true;
    } catch (err) {
      if ((err as { code?: unknown } | null)?.code !== 'ENOENT') {
        swallow(err, 'runtime_shims#pathProbe');
      }
    }
  }
  return false;
}

/** Collect candidate PATH and package-manager bin directories containing or hosting konoha shims. */
export function getCandidateShimDirs(isWin: boolean, homeDir: string): Set<string> {
  const useWinPath = isWin && (process.platform === 'win32' || /^[a-zA-Z]:[\\/]/.test(homeDir));
  const targetPath = useWinPath ? path.win32 : path.posix;
  const candidateDirs = new Set<string>();
  const npmBin = probeNpmGlobalBinDir(isWin);
  if (npmBin) candidateDirs.add(npmBin);

  const npmPrefix = (process.env.npm_config_prefix || process.env.NPM_CONFIG_PREFIX || '').trim();
  if (npmPrefix) {
    candidateDirs.add(isWin ? npmPrefix : targetPath.join(npmPrefix, 'bin'));
  }

  const pnpmHome = (process.env.PNPM_HOME || '').trim();
  if (pnpmHome) {
    candidateDirs.add(pnpmHome);
    if (!isWin) candidateDirs.add(targetPath.join(pnpmHome, 'bin'));
  }

  if (isWin) {
    const appData = process.env.APPDATA || targetPath.join(homeDir, 'AppData', 'Roaming');
    const localAppData = process.env.LOCALAPPDATA || targetPath.join(homeDir, 'AppData', 'Local');
    candidateDirs.add(targetPath.join(appData, 'npm'));
    candidateDirs.add(targetPath.join(localAppData, 'npm'));
    candidateDirs.add(targetPath.join(localAppData, 'pnpm'));
    candidateDirs.add(targetPath.dirname(process.execPath));
  } else {
    candidateDirs.add(targetPath.join(homeDir, '.local', 'share', 'pnpm', 'bin'));
    candidateDirs.add(targetPath.join(homeDir, '.local', 'share', 'pnpm'));
    candidateDirs.add(targetPath.join(homeDir, 'Library', 'pnpm', 'bin'));
    candidateDirs.add(targetPath.join(homeDir, 'Library', 'pnpm'));
    candidateDirs.add(targetPath.join(homeDir, '.local', 'bin'));
  }

  for (const rawDir of (process.env.PATH || '').split(path.delimiter)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, '$1');
    if (dir && probeExistingShimInDir(dir, isWin)) {
      candidateDirs.add(dir);
    }
  }
  return candidateDirs;
}

/** Build POSIX shell, Windows CMD, and PowerShell wrapper contents for the konoha CLI. */
export function buildShimContents(sourceCli: string, packageCli: string, nodeCmd: string): Record<string, string> {
  const toPosix = (p: string): string => p.replace(/\\/g, '/');
  const shSourceCli = toPosix(sourceCli);
  const shPackageCli = toPosix(packageCli);
  const shNodeCmd = toPosix(nodeCmd);

  const isWinTarget =
    /^[a-zA-Z]:[\\/]/.test(sourceCli) ||
    /^[a-zA-Z]:[\\/]/.test(packageCli) ||
    sourceCli.startsWith('\\\\') ||
    process.platform === 'win32';
  const toWin = (p: string): string => (isWinTarget ? p.replace(/\//g, '\\') : toPosix(p));
  const winSourceCli = toWin(sourceCli);
  const winPackageCli = toWin(packageCli);
  const winNodeCmd = toWin(nodeCmd);

  return {
    'konoha':
      `#!/bin/sh\nif [ -f "${shSourceCli}" ]; then\n  exec "${shNodeCmd}" "${shSourceCli}" "$@"\nelif [ -f "${shPackageCli}" ]; then\n  exec "${shNodeCmd}" "${shPackageCli}" "$@"\nelse\n  echo "Konoha CLI entrypoint missing (${shSourceCli}). Run: npm install -g konoha-mcp@latest" >&2\n  exit 1\nfi\n`,
    'konoha.cmd':
      `@echo off\r\nif exist "${winSourceCli}" (\r\n  "${winNodeCmd}" "${winSourceCli}" %*\r\n) else if exist "${winPackageCli}" (\r\n  "${winNodeCmd}" "${winPackageCli}" %*\r\n) else (\r\n  echo Konoha CLI entrypoint missing. Run: npm install -g konoha-mcp@latest 1>&2\r\n  exit /b 1\r\n)\r\n`,
    'konoha.ps1':
      `if (Test-Path "${winSourceCli}") {\r\n  & "${winNodeCmd}" "${winSourceCli}" @args\r\n} elseif (Test-Path "${winPackageCli}") {\r\n  & "${winNodeCmd}" "${winPackageCli}" @args\r\n} else {\r\n  Write-Error "Konoha CLI entrypoint missing (${winSourceCli}). Run: npm install -g konoha-mcp@latest"\r\n  exit 1\r\n}\r\n`
  };
}

/** Detect an interrupted or partially migrated legacy ~/.konoha runtime tree even without markers. */
export function hasTornLegacyRuntime(konohaHome: string): boolean {
  if (!konohaHome || !fs.existsSync(konohaHome)) return false;
  if (fs.existsSync(path.join(konohaHome, 'bin', 'cli.js')) || fs.existsSync(path.join(konohaHome, 'src'))) {
    return true;
  }
  if (fs.existsSync(path.join(konohaHome, 'dist', 'bin', 'cli.js'))) {
    return false;
  }
  return ['package.json', 'konoha.db', 'dist', 'templates'].some((entry) =>
    fs.existsSync(path.join(konohaHome, entry))
  );
}

/** Best-effort wrapper around reconcileGlobalCommand that surfaces any shim errors cleanly. */
export function repairGlobalShimsSafely(
  warnFn?: (msg: string) => void,
  preferredPkgRoot?: string | null
): ShimReport | null {
  const reportWarn = typeof warnFn === 'function' ? warnFn : (msg: string) => process.stderr.write(`${msg}\n`);
  try {
    const { reconcileGlobalCommand } = require('./runtime_install') as {
      reconcileGlobalCommand: (pkgRoot?: string) => ShimReport;
    };
    const report = reconcileGlobalCommand(preferredPkgRoot || undefined);
    if (Array.isArray(report?.failed) && report.failed.length > 0) {
      const detail = report.failed.map((f) => `${f.path} (${f.error})`).join('; ');
      reportWarn(`Could not repair ${report.failed.length} shim(s): ${detail}`);
    }
    return report;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    reportWarn(`Global command shim repair failed: ${msg}`);
    return null;
  }
}

function _chmodExecutableIfPosix(shimPath: string, isWin?: boolean): void {
  if (isWin) return;
  try {
    fs.chmodSync(shimPath, 0o755);
  } catch (err) {
    swallow(err, 'runtime_shims#chmod');
  }
}

/** Create or refresh one shim file when missing, dangling, or out of date. */
export function updateExistingShim(shimPath: string, content: string, ctx: ShimContext, report: ShimReport): void {
  const { mode, isWin, sourceCli, retryOpts } = ctx;
  const fsRetry: import('./prompt.js').WinFsRetryOptions = {
    platform: isWin ? 'win32' : process.platform,
    ...retryOpts
  };
  let st: { isSymbolicLink: () => boolean; isFile?: () => boolean } | null = null;
  try {
    st = fs.lstatSync(shimPath);
  } catch (err) {
    swallow(err, 'runtime_shims#lstat');
  }
  if (!st) {
    writeFileWithRetry(shimPath, content, { mode: mode || 0o666 }, fsRetry);
    _chmodExecutableIfPosix(shimPath, isWin);
    report.created.push(shimPath);
    return;
  }

  if (st.isSymbolicLink()) {
    let resolved = null;
    try {
      const target = fs.readlinkSync(shimPath);
      resolved = path.resolve(path.dirname(shimPath), target);
    } catch (err) {
      swallow(err, 'runtime_shims#readlink');
    }
    if (resolved === sourceCli) {
      report.ok.push(shimPath);
      return;
    }
    rmSyncWithRetry(shimPath, { force: true }, fsRetry);
  } else if ((!st.isFile || st.isFile()) && fs.readFileSync(shimPath, 'utf8') === content) {
    report.ok.push(shimPath);
    return;
  }

  writeFileWithRetry(shimPath, content, undefined, fsRetry);
  _chmodExecutableIfPosix(shimPath, isWin);
  report.updated.push(shimPath);
}
