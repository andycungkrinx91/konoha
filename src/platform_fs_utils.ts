/**
 * Cross-platform filesystem, path, and file-URI helpers split from platform_utils.ts.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface SafeSymlinkResult {
  ok: boolean;
  mode?: 'symlink' | 'copy';
  error?: string;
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
  if (p.startsWith('\\\\?\\UNC\\') || p.startsWith('\\\\?\\unc\\')) {
    return '\\\\' + p.slice(8);
  }
  if (p.startsWith('\\\\?\\')) {
    return p.slice(4);
  }
  if (p.startsWith('//?/UNC/') || p.startsWith('//?/unc/')) {
    return '//' + p.slice(8);
  }
  if (p.startsWith('//?/')) {
    return p.slice(4);
  }
  if (p.startsWith('\\??\\UNC\\') || p.startsWith('\\??\\unc\\')) {
    return '\\\\' + p.slice(8);
  }
  if (p.startsWith('\\??\\')) {
    return p.slice(4);
  }
  return p;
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

function _removeExistingLink(linkPath: string): void {
  if (!fs.existsSync(linkPath)) return;
  try {
    const stat = fs.lstatSync(linkPath);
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
    p = decodeURIComponent(uri.slice(5));
  }
  if (IS_WIN && /^\/[A-Za-z]:/.test(p)) {
    p = p.slice(1);
  }
  if (IS_WIN) {
    p = String(stripWinExtendedPrefix(p));
  }
  return path.normalize(p);
}

export {
  IS_WIN,
  fileExists,
  fileExistsCached,
  clearFileStatCache,
  ensureDir,
  stripWinExtendedPrefix,
  normPath,
  normalizePath,
  safeSymlink,
  expandUser,
  uriToPath
};
