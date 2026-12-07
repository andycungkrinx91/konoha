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

/** Collect candidate PATH and package-manager bin directories containing or hosting konoha shims. */
export function getCandidateShimDirs(isWin: boolean, homeDir: string): Set<string> {
  const candidateDirs = new Set<string>();
  try {
    const npmCmd = isWin ? 'npm.cmd' : 'npm';
    const res = isWin
      ? spawnSync('npm.cmd config get prefix', { encoding: 'utf-8', timeout: 30000, shell: true, windowsHide: true })
      : spawnSync(npmCmd, ['config', 'get', 'prefix'], { encoding: 'utf-8', timeout: 30000 });
    const prefix = ((res.stdout || '') + '').trim().split(/\r?\n/).filter(Boolean).pop();
    if (prefix && fs.existsSync(prefix)) {
      candidateDirs.add(isWin ? prefix : path.join(prefix, 'bin'));
    }
  } catch (err) {
    swallow(err, 'runtime_shims#npmPrefix');
  }

  if (isWin) {
    const localAppData = process.env.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local');
    candidateDirs.add(path.join(localAppData, 'pnpm'));
  } else {
    candidateDirs.add(path.join(homeDir, '.local', 'share', 'pnpm'));
    candidateDirs.add(path.join(homeDir, 'Library', 'pnpm'));
    candidateDirs.add(path.join(homeDir, '.local', 'bin'));
  }

  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    try {
      const shimFile = path.join(dir, isWin ? 'konoha.cmd' : 'konoha');
      if (fs.existsSync(shimFile)) {
        candidateDirs.add(dir);
      } else {
        fs.lstatSync(shimFile);
        candidateDirs.add(dir);
      }
    } catch (err) {
      if ((err as { code?: unknown } | null)?.code !== 'ENOENT') swallow(err, 'runtime_shims#pathProbe');
    }
  }
  return candidateDirs;
}

/** Build POSIX shell, Windows CMD, and PowerShell wrapper contents for the konoha CLI. */
export function buildShimContents(sourceCli: string, packageCli: string, nodeCmd: string): Record<string, string> {
  const shSourceCli = sourceCli.replace(/\\/g, '/');
  const shPackageCli = packageCli.replace(/\\/g, '/');
  const shNodeCmd = nodeCmd.replace(/\\/g, '/');
  return {
    'konoha': `#!/bin/sh\nif [ -f "${shSourceCli}" ]; then\n  exec "${shNodeCmd}" "${shSourceCli}" "$@"\nelif [ -f "${shPackageCli}" ]; then\n  exec "${shNodeCmd}" "${shPackageCli}" "$@"\nelse\n  exec "${shNodeCmd}" "${shSourceCli}" "$@"\nfi\n`,
    'konoha.cmd': `@echo off\r\nif exist "${shSourceCli}" (\r\n  "${shNodeCmd}" "${shSourceCli}" %*\r\n) else if exist "${shPackageCli}" (\r\n  "${shNodeCmd}" "${shPackageCli}" %*\r\n) else (\r\n  "${shNodeCmd}" "${shSourceCli}" %*\r\n)\r\n`,
    'konoha.ps1': `if (Test-Path "${shSourceCli}") {\r\n  & "${shNodeCmd}" "${shSourceCli}" @args\r\n} elseif (Test-Path "${shPackageCli}") {\r\n  & "${shNodeCmd}" "${shPackageCli}" @args\r\n} else {\r\n  & "${shNodeCmd}" "${shSourceCli}" @args\r\n}\r\n`
  };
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
