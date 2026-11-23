/**
 * Automated RTK installation and refresh utility shared across client managers and CLI bootstrap.
 */

import { spawnSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { getConfigValue } from './config_access';
import { isRtkInstalled } from './platform_utils';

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
      try { fs.unlinkSync(tmpScriptPath); } catch { /* non-fatal cleanup */ }
      return null;
    }
    return tmpScriptPath;
  } catch (err) {
    if (!silent) process.stderr.write(`[rtk] Failed to download or verify install script: ${err instanceof Error ? err.message : String(err)}\n`);
    try { if (fs.existsSync(tmpScriptPath)) fs.unlinkSync(tmpScriptPath); } catch { /* non-fatal cleanup */ }
    return null;
  }
}

function _appendUserCargoPath(): void {
  const home = os.homedir();
  const cargoBin = path.join(home, '.cargo', 'bin');
  const localBin = path.join(home, '.local', 'bin');
  process.env.PATH = [cargoBin, localBin, process.env.PATH || ''].filter(Boolean).join(path.delimiter);
}

export function refreshRtk(silent = true): RtkInstallResult {
  if (isRtkInstalled()) return { ok: true, reason: 'already-installed' };
  const cargo = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  try {
    const available = spawnSync(cargo, ['--version'], { encoding: 'utf-8', timeout: 5000, windowsHide: true });
    if (available.status !== 0) return { ok: false, reason: 'cargo-not-installed' };
    const result = spawnSync(cargo, ['install', '--git', String(getConfigValue('rtk_install_url') || ''), '--locked'], {
      encoding: 'utf-8', timeout: 900000, stdio: silent ? 'ignore' : 'inherit', windowsHide: true
    });
    if (result.status !== 0) return { ok: false, reason: 'rtk-refresh-failed' };
    _appendUserCargoPath();
    return isRtkInstalled() ? { ok: true, reason: 'refreshed' } : { ok: false, reason: 'rtk-refresh-failed' };
  } catch (error) {
    return { ok: false, reason: 'rtk-refresh-failed', error: error instanceof Error ? error.message : String(error) };
  }
}

function _tryBrewInstallRtk(silent: boolean): boolean {
  try {
    const brewAvail = spawnSync('brew', ['--version'], { encoding: 'utf-8', timeout: 5000 });
    if (brewAvail.status !== 0) return false;
    let result = spawnSync('brew', ['install', 'rtk'], {
      encoding: 'utf-8', timeout: 900000, stdio: silent ? 'ignore' : 'inherit'
    });
    if (result.status !== 0) {
      result = spawnSync('brew', ['install', 'rtk-ai/tap/rtk'], {
        encoding: 'utf-8', timeout: 900000, stdio: silent ? 'ignore' : 'inherit'
      });
    }
    return result.status === 0;
  } catch {
    return false;
  }
}

function _tryCargoInstallRtk(silent: boolean, cargo: string): boolean {
  try {
    const available = spawnSync(cargo, ['--version'], { encoding: 'utf-8', timeout: 5000, windowsHide: true });
    if (available.status !== 0) return false;
    const result = spawnSync(cargo, ['install', '--git', String(getConfigValue('rtk_install_url') || ''), '--locked'], {
      encoding: 'utf-8', timeout: 900000, stdio: silent ? 'ignore' : 'inherit', windowsHide: true
    });
    return result.status === 0;
  } catch (error) {
    if (!silent) process.stderr.write(`[rtk] cargo install unavailable: ${error instanceof Error ? error.message : String(error)}\n`);
    return false;
  }
}

function _executeVerifiedInstallScript(verifiedScript: string, silent: boolean): boolean {
  try {
    const scriptRes = spawnSync('sh', [verifiedScript], {
      encoding: 'utf-8', timeout: 900000, stdio: silent ? 'ignore' : 'inherit', windowsHide: true
    });
    return scriptRes.status === 0;
  } catch {
    return false;
  } finally {
    try { fs.unlinkSync(verifiedScript); } catch { /* non-fatal cleanup */ }
  }
}

export function ensureRtkInstalled(silent = true): RtkInstallResult {
  if (process.env.KONOHA_SKIP_RTK_INSTALL === '1') return { ok: false, reason: 'skipped' };
  if (isRtkInstalled()) return { ok: true, reason: 'already-installed' };

  _appendUserCargoPath();
  if (isRtkInstalled()) return { ok: true, reason: 'already-installed' };

  if (process.platform !== 'win32') {
    const verifiedScript = _downloadAndVerifyInstallerScript(String(getConfigValue('rtk_install_script_url') || ''), silent);
    if (verifiedScript && _executeVerifiedInstallScript(verifiedScript, silent)) {
      _appendUserCargoPath();
      if (isRtkInstalled()) return { ok: true, reason: 'installed' };
    }
    if (_tryBrewInstallRtk(silent)) {
      _appendUserCargoPath();
      if (isRtkInstalled()) return { ok: true, reason: 'installed' };
    }
  }

  const cargo = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  if (_tryCargoInstallRtk(silent, cargo)) {
    _appendUserCargoPath();
    if (isRtkInstalled()) return { ok: true, reason: 'installed' };
  }

  return { ok: false, reason: 'rtk-install-failed' };
}

export { isRtkInstalled };
