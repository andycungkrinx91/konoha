/**
 * Automated RTK installation and refresh utility shared across client managers and CLI bootstrap.
 */

import { spawnSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ensureUserBinInPath, getConfigValue, isRtkInstalled, swallow } from '@konoha/kernel';
import {
  FIXED_INSTALLER_TIMEOUT_MS,
  FIXED_INSTALLER_TIMEOUT_SECONDS,
  formatOperationTimeoutHandling,
  isTimeoutError
} from '@konoha/primitives';

export interface RtkInstallResult {
  ok: boolean;
  reason: string;
  error?: string;
}

const TRUSTED_INSTALLER_HASHES = new Set([
  '7ca3997314f631b8ad267e5add9af4b7a2f0351bdab0b1c5a9b7ed4008d0434a'
]);

function _downloadAndVerifyInstallerScript(url: string, silent: boolean): string | null {
  const tmpScriptPath = path.join(os.tmpdir(), `rtk_install_${crypto.randomBytes(8).toString('hex')}.sh`);
  try {
    const curlRes = spawnSync('curl', ['-fsSL', url, '-o', tmpScriptPath], {
      timeout: 30000,
      windowsHide: true,
      stdio: silent ? 'ignore' : 'inherit'
    });
    if (curlRes.status !== 0 || !fs.existsSync(tmpScriptPath)) return null;

    const hash = crypto.createHash('sha256').update(fs.readFileSync(tmpScriptPath)).digest('hex');
    if (!TRUSTED_INSTALLER_HASHES.has(hash)) {
      if (!silent) process.stderr.write(`[rtk] Install script integrity verification failed (SHA-256 mismatch): ${hash}\n`);
      try { fs.unlinkSync(tmpScriptPath); } catch (err) { swallow(err, 'rtk_installer:unlinkUnverifiedScript'); }
      return null;
    }
    return tmpScriptPath;
  } catch (err) {
    if (!silent) process.stderr.write(`[rtk] Failed to download or verify install script: ${err instanceof Error ? err.message : String(err)}\n`);
    try { if (fs.existsSync(tmpScriptPath)) fs.unlinkSync(tmpScriptPath); } catch (unlinkErr) { swallow(unlinkErr, 'rtk_installer:unlinkTmpScript'); }
    return null;
  }
}

function _appendUserCargoPath(): void {
  ensureUserBinInPath();
}

function _formatRtkTimeout(detail: string): string {
  return formatOperationTimeoutHandling({
    operation: 'installer',
    timeoutSeconds: FIXED_INSTALLER_TIMEOUT_SECONDS,
    detail,
    resumeCommand: 'KONOHA_SKIP_RTK_INSTALL=1 konoha init --yes'
  });
}

function _inspectSpawnFailure(
  res: { status?: number | null; signal?: string | null; error?: unknown; stderr?: unknown },
  label: string
): { timedOut: boolean; detail: string } {
  const detail = res.error instanceof Error
    ? res.error.message
    : String(res.stderr || (res.signal ? `${label} killed by ${res.signal}` : `${label} exited ${res.status}`)).trim();
  const timedOut = isTimeoutError(res.error) || res.signal === 'SIGTERM' || isTimeoutError(detail);
  return { timedOut, detail };
}

export function refreshRtk(silent = true): RtkInstallResult {
  if (isRtkInstalled()) return { ok: true, reason: 'already-installed' };
  const cargo = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  try {
    const available = spawnSync(cargo, ['--version'], { encoding: 'utf-8', timeout: 5000, windowsHide: true });
    if (available.status !== 0) return { ok: false, reason: 'cargo-not-installed' };
    const result = spawnSync(cargo, ['install', '--git', String(getConfigValue('rtk_install_url') || ''), '--locked'], {
      encoding: 'utf-8', timeout: FIXED_INSTALLER_TIMEOUT_MS, stdio: silent ? 'ignore' : 'inherit', windowsHide: true
    });
    if (result.status !== 0) {
      const fail = _inspectSpawnFailure(result, 'cargo install');
      return { ok: false, reason: 'rtk-refresh-failed', error: fail.timedOut ? _formatRtkTimeout(fail.detail) : fail.detail };
    }
    _appendUserCargoPath();
    return isRtkInstalled() ? { ok: true, reason: 'refreshed' } : { ok: false, reason: 'rtk-refresh-failed' };
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: 'rtk-refresh-failed', error: isTimeoutError(error) ? _formatRtkTimeout(raw) : raw };
  }
}

function _tryBrewInstallRtk(silent: boolean, errors: string[]): boolean {
  try {
    const brewAvail = spawnSync('brew', ['--version'], { encoding: 'utf-8', timeout: 5000 });
    if (brewAvail.status !== 0) return false;
    let result = spawnSync('brew', ['install', 'rtk'], {
      encoding: 'utf-8', timeout: FIXED_INSTALLER_TIMEOUT_MS, stdio: silent ? 'ignore' : 'inherit'
    });
    if (result.status !== 0) {
      const f1 = _inspectSpawnFailure(result, 'brew install rtk');
      if (f1.timedOut) errors.push(_formatRtkTimeout(f1.detail));
      result = spawnSync('brew', ['install', 'rtk-ai/tap/rtk'], {
        encoding: 'utf-8', timeout: FIXED_INSTALLER_TIMEOUT_MS, stdio: silent ? 'ignore' : 'inherit'
      });
      if (result.status !== 0) {
        const f2 = _inspectSpawnFailure(result, 'brew install rtk-ai/tap/rtk');
        if (f2.timedOut) errors.push(_formatRtkTimeout(f2.detail));
      }
    }
    return result.status === 0;
  } catch (error) {
    if (isTimeoutError(error)) errors.push(_formatRtkTimeout(error instanceof Error ? error.message : String(error)));
    else if (!silent) process.stderr.write(`[rtk] brew install unavailable: ${error instanceof Error ? error.message : String(error)}\n`);
    return false;
  }
}

function _tryCargoInstallRtk(silent: boolean, cargo: string, errors: string[]): boolean {
  try {
    const available = spawnSync(cargo, ['--version'], { encoding: 'utf-8', timeout: 5000, windowsHide: true });
    if (available.status !== 0) return false;
    const result = spawnSync(cargo, ['install', '--git', String(getConfigValue('rtk_install_url') || ''), '--locked'], {
      encoding: 'utf-8', timeout: FIXED_INSTALLER_TIMEOUT_MS, stdio: silent ? 'ignore' : 'inherit', windowsHide: true
    });
    if (result.status !== 0) {
      const fail = _inspectSpawnFailure(result, 'cargo install');
      if (fail.timedOut) errors.push(_formatRtkTimeout(fail.detail));
    }
    return result.status === 0;
  } catch (error) {
    if (isTimeoutError(error)) errors.push(_formatRtkTimeout(error instanceof Error ? error.message : String(error)));
    else if (!silent) process.stderr.write(`[rtk] cargo install unavailable: ${error instanceof Error ? error.message : String(error)}\n`);
    return false;
  }
}

function _executeVerifiedInstallScript(verifiedScript: string, silent: boolean, errors: string[]): boolean {
  try {
    const scriptRes = spawnSync('sh', [verifiedScript], {
      encoding: 'utf-8', timeout: FIXED_INSTALLER_TIMEOUT_MS, stdio: silent ? 'ignore' : 'inherit', windowsHide: true
    });
    if (scriptRes.status !== 0) {
      const fail = _inspectSpawnFailure(scriptRes, 'rtk install.sh');
      if (fail.timedOut) errors.push(_formatRtkTimeout(fail.detail));
    }
    return scriptRes.status === 0;
  } catch (error) {
    if (isTimeoutError(error)) errors.push(_formatRtkTimeout(error instanceof Error ? error.message : String(error)));
    else if (!silent) process.stderr.write(`[rtk] install script error: ${error instanceof Error ? error.message : String(error)}\n`);
    return false;
  } finally {
    try { fs.unlinkSync(verifiedScript); } catch (err) { swallow(err, 'rtk_installer:unlinkVerifiedScript'); }
  }
}

export function ensureRtkInstalled(silent = true): RtkInstallResult {
  if (process.env.KONOHA_SKIP_RTK_INSTALL === '1') return { ok: false, reason: 'skipped' };
  if (isRtkInstalled()) return { ok: true, reason: 'already-installed' };

  _appendUserCargoPath();
  if (isRtkInstalled()) return { ok: true, reason: 'already-installed' };

  const errors: string[] = [];
  if (process.platform !== 'win32') {
    const verifiedScript = _downloadAndVerifyInstallerScript(String(getConfigValue('rtk_install_script_url') || ''), silent);
    if (verifiedScript && _executeVerifiedInstallScript(verifiedScript, silent, errors)) {
      _appendUserCargoPath();
      if (isRtkInstalled()) return { ok: true, reason: 'installed' };
    }
    if (_tryBrewInstallRtk(silent, errors)) {
      _appendUserCargoPath();
      if (isRtkInstalled()) return { ok: true, reason: 'installed' };
    }
  }

  const cargo = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  if (_tryCargoInstallRtk(silent, cargo, errors)) {
    _appendUserCargoPath();
    if (isRtkInstalled()) return { ok: true, reason: 'installed' };
  }

  return errors.length > 0
    ? { ok: false, reason: 'rtk-install-failed', error: errors.join('; ') }
    : { ok: false, reason: 'rtk-install-failed' };
}

export { isRtkInstalled };
