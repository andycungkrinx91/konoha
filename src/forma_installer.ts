'use strict';

/**
 * Automated `forma-3d` (wrong-nebula/forma) installation and refresh utility,
 * mirroring `src/rtk_installer.ts` for Konoha fresh installs and upgrades.
 * Installs into an isolated `~/.konoha/tools/forma` prefix so Konoha stays
 * MIT-clean while providing a local CLI/MCP binary with safe `npx` fallback.
 */

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { swallow } from '@konoha/kernel';
import {
  FIXED_INSTALLER_TIMEOUT_MS,
  FIXED_INSTALLER_TIMEOUT_SECONDS,
  formatOperationTimeoutHandling,
  isTimeoutError
} from '@konoha/primitives';

export interface FormaInstallResult {
  ok: boolean;
  reason: string;
  mode: 'installed' | 'already-installed' | 'refreshed' | 'npx_fallback' | 'skipped' | 'disabled' | 'failed';
  binaryPath: string | null;
  fallback?: string;
  error?: string;
}

export interface FormaInstallerOptions {
  prefixDir?: string;
  npmBin?: string;
  timeoutMs?: number;
}

const DEFAULT_INSTALL_TIMEOUT_MS = FIXED_INSTALLER_TIMEOUT_MS;

export function getFormaToolsPrefix(customPrefix?: string): string {
  if (customPrefix) return path.resolve(customPrefix);
  const envPrefix = (process.env.KONOHA_FORMA_TOOLS_DIR || '').trim();
  if (envPrefix) return path.resolve(envPrefix);
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  const konohaHome = process.env.KONOHA_HOME ? path.resolve(process.env.KONOHA_HOME) : path.join(home, '.konoha');
  return path.join(konohaHome, 'tools', 'forma');
}

function getManagedBinCandidates(prefixDir: string): string[] {
  const binDir = path.join(prefixDir, 'node_modules', '.bin');
  return process.platform === 'win32'
    ? [path.join(binDir, 'forma-3d.cmd'), path.join(binDir, 'forma.cmd'), path.join(binDir, 'forma-3d.exe')]
    : [path.join(binDir, 'forma-3d'), path.join(binDir, 'forma')];
}

export function findManagedFormaBinary(customPrefix?: string): string | null {
  const prefixDir = getFormaToolsPrefix(customPrefix);
  for (const candidate of getManagedBinCandidates(prefixDir)) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch (err) {
      swallow(err, 'forma_installer:findManagedFormaBinary');
    }
  }
  return null;
}

function resolveBinInDir(dir: string, name: string, exts: readonly string[]): string | null {
  for (const ext of exts) {
    const fileName = ext && !name.toLowerCase().endsWith(ext.toLowerCase()) ? `${name}${ext}` : name;
    const full = path.join(dir, fileName);
    try {
      if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
    } catch (err) {
      swallow(err, 'forma_installer:resolveBinInDir');
    }
  }
  return null;
}

function findBinaryOnPath(names: readonly string[]): string | null {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean)
    : [''];
  for (const name of names) {
    for (const dir of dirs) {
      const hit = resolveBinInDir(dir, name, exts);
      if (hit) return hit;
    }
  }
  return null;
}

export function resolveInstalledFormaBinary(customPrefix?: string): string | null {
  const envBin = (process.env.KONOHA_FORMA_BIN || '').trim();
  if (envBin && fs.existsSync(envBin)) return envBin;
  const managed = findManagedFormaBinary(customPrefix);
  if (managed) return managed;
  return findBinaryOnPath(['forma', 'forma-3d']);
}

export function isFormaInstalled(customPrefix?: string): boolean {
  return Boolean(resolveInstalledFormaBinary(customPrefix));
}

function appendManagedBinToPath(prefixDir: string): void {
  const binDir = path.join(prefixDir, 'node_modules', '.bin');
  const current = process.env.PATH || '';
  if (!current.split(path.delimiter).includes(binDir)) {
    process.env.PATH = current ? `${binDir}${path.delimiter}${current}` : binDir;
  }
}

function _buildFormaInstallFailure(rawErr: string, timedOut: boolean, timeoutMs: number): FormaInstallResult {
  const errMsg = timedOut
    ? formatOperationTimeoutHandling({
        operation: 'installer',
        timeoutSeconds: Math.round(timeoutMs / 1000) || FIXED_INSTALLER_TIMEOUT_SECONDS,
        detail: rawErr,
        resumeCommand: 'KONOHA_SKIP_FORMA_INSTALL=1 konoha init --yes'
      })
    : rawErr;
  const hasNpx = Boolean(findBinaryOnPath(['npx']));
  return {
    ok: false,
    reason: 'forma-install-failed',
    mode: hasNpx ? 'npx_fallback' : 'failed',
    binaryPath: null,
    fallback: hasNpx ? 'npx -y forma-3d' : undefined,
    error: errMsg
  };
}

function runNpmInstallForma(pkgSpec: string, silent: boolean, options: FormaInstallerOptions = {}): FormaInstallResult {
  const prefixDir = getFormaToolsPrefix(options.prefixDir);
  const npmCmd = options.npmBin || (process.platform === 'win32' ? 'npm.cmd' : 'npm');
  const timeoutMs = options.timeoutMs || DEFAULT_INSTALL_TIMEOUT_MS;

  try {
    fs.mkdirSync(prefixDir, { recursive: true });
    const res = spawnSync(
      npmCmd,
      [
        'install', '--prefix', prefixDir, '--no-audit', '--no-fund',
        `--fetch-timeout=${FIXED_INSTALLER_TIMEOUT_MS}`, '--fetch-retries=5', '--maxsockets=1',
        pkgSpec
      ],
      {
        encoding: 'utf-8',
        timeout: timeoutMs,
        windowsHide: true,
        env: {
          ...process.env,
          npm_config_fetch_timeout: String(FIXED_INSTALLER_TIMEOUT_MS),
          npm_config_fetch_retries: '5',
          npm_config_maxsockets: '1',
          npm_config_network_concurrency: '1'
        },
        stdio: silent ? 'pipe' : 'inherit'
      }
    );

    if (res.status === 0) {
      appendManagedBinToPath(prefixDir);
      const bin = resolveInstalledFormaBinary(prefixDir);
      if (bin) {
        return {
          ok: true,
          reason: pkgSpec.endsWith('@latest') ? 'refreshed' : 'installed',
          mode: pkgSpec.endsWith('@latest') ? 'refreshed' : 'installed',
          binaryPath: bin
        };
      }
    }

    const rawErr = res.error
      ? res.error.message
      : String(res.stderr || res.stdout || (res.signal ? `killed by ${res.signal}` : `npm exited ${res.status}`)).trim().slice(0, 300);
    const timedOut = isTimeoutError(res.error) || res.signal === 'SIGTERM' || isTimeoutError(rawErr);
    return _buildFormaInstallFailure(rawErr, timedOut, timeoutMs);
  } catch (err) {
    const rawErr = err instanceof Error ? err.message : String(err);
    return _buildFormaInstallFailure(rawErr, isTimeoutError(err), timeoutMs);
  }
}

export function ensureFormaInstalled(silent = true, options: FormaInstallerOptions = {}): FormaInstallResult {
  if (process.env.KONOHA_FORMA_DISABLE === '1' || process.env.KONOHA_FORMA_DISABLE === 'true') {
    return { ok: false, reason: 'disabled', mode: 'disabled', binaryPath: null };
  }
  if (process.env.KONOHA_SKIP_FORMA_INSTALL === '1') {
    const hasNpx = Boolean(findBinaryOnPath(['npx']));
    return {
      ok: false,
      reason: 'skipped',
      mode: 'skipped',
      binaryPath: null,
      fallback: hasNpx ? 'npx -y forma-3d' : undefined
    };
  }

  const existing = resolveInstalledFormaBinary(options.prefixDir);
  if (existing) {
    return { ok: true, reason: 'already-installed', mode: 'already-installed', binaryPath: existing };
  }

  return runNpmInstallForma('forma-3d', silent, options);
}

export function refreshForma(silent = true, options: FormaInstallerOptions = {}): FormaInstallResult {
  if (process.env.KONOHA_FORMA_DISABLE === '1' || process.env.KONOHA_FORMA_DISABLE === 'true') {
    return { ok: false, reason: 'disabled', mode: 'disabled', binaryPath: null };
  }
  if (process.env.KONOHA_SKIP_FORMA_INSTALL === '1') {
    const existing = resolveInstalledFormaBinary(options.prefixDir);
    return {
      ok: Boolean(existing),
      reason: existing ? 'already-installed' : 'skipped',
      mode: existing ? 'already-installed' : 'skipped',
      binaryPath: existing
    };
  }

  const res = runNpmInstallForma('forma-3d@latest', silent, options);
  if (res.ok) return res;
  const existing = resolveInstalledFormaBinary(options.prefixDir);
  if (existing) {
    return { ok: true, reason: 'already-installed', mode: 'already-installed', binaryPath: existing, error: res.error };
  }
  return res;
}
