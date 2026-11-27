/**
 * Cross-platform SQLite vector extension discovery and safe loader.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { getConfigValue } from './config_access.js';
import { resolveKernelRepoRoot } from './host_module_loader.js';

export const SQLITE_VECTOR_VERSION = '1.1.0';
export const VECTOR_DIMENSION = 384;

export interface VectorConnectionLike {
  loadExtension?: (extPath: string) => void;
  enable_load_extension?: (enabled: boolean) => void;
  prepare: (sql: string) => { get: (...params: unknown[]) => unknown };
}

let _extensionFailedOnce = false;
const _loadedConnections = new WeakSet<object>();

function _normalizeArch(mArch: string): string {
  const a = (mArch || '').toLowerCase();
  if (['x86_64', 'amd64', 'x64'].includes(a)) return 'x64';
  if (['aarch64', 'arm64'].includes(a)) return 'arm64';
  return a;
}

function _normalizeOs(sys: string, winLabel: 'win32' | 'windows'): string {
  const s = (sys || '').toLowerCase();
  if (s === 'win32' || s === 'windows') return winLabel;
  if (s === 'darwin' || s === 'macos') return 'darwin';
  if (s === 'linux') return 'linux';
  return s;
}

export function getPlatformTag(sys: string = process.platform, mArch: string = process.arch): string {
  return `${_normalizeOs(sys, 'windows')}-${_normalizeArch(mArch)}`;
}

export function getPlatformAssetInfo(
  sys: string = process.platform,
  mArch: string = process.arch
): [string | null, string | null] {
  const s = _normalizeOs(sys, 'win32');
  const a = _normalizeArch(mArch);

  if (s === 'linux' && (a === 'x64' || a === 'arm64')) {
    const cpu = a === 'x64' ? 'x86_64' : 'arm64';
    return [`vector-linux-${cpu}-${SQLITE_VECTOR_VERSION}.tar.gz`, 'vector.so'];
  }
  if (s === 'darwin' && (a === 'arm64' || a === 'x64')) {
    const cpu = a === 'x64' ? 'x86_64' : 'arm64';
    return [`vector-macos-${cpu}-${SQLITE_VECTOR_VERSION}.tar.gz`, 'vector.dylib'];
  }
  if (s === 'win32' && a === 'x64') {
    return [`vector-windows-x86_64-${SQLITE_VECTOR_VERSION}.zip`, 'vector.dll'];
  }
  return [null, null];
}

export function getVendorDir(): string {
  const configured = getConfigValue('sqlite_vec_dir');
  const custom = process.env.KONOHA_SQLITE_VEC_DIR || (typeof configured === 'string' ? configured : '');
  if (custom && fs.existsSync(custom)) {
    return path.resolve(custom);
  }
  return path.join(os.homedir(), '.konoha', 'vendor');
}

function findExtensionFile(candidateDirs: string[], libName: string): string | null {
  for (const cDir of candidateDirs) {
    const targetFile = path.join(cDir, libName);
    if (fs.existsSync(targetFile) && fs.statSync(targetFile).isFile()) {
      return targetFile;
    }
  }
  return null;
}

export function ensureVectorExtension(): string | null {
  if (_extensionFailedOnce) return null;
  const [assetName, libName] = getPlatformAssetInfo();
  if (!assetName || !libName) return null;

  const tag = getPlatformTag();
  const repoRoot = resolveKernelRepoRoot(__dirname);
  const vendorDir = getVendorDir();

  const candidateDirs = [
    path.join(repoRoot, 'vendor', 'sqlite-vector', tag),
    path.join(repoRoot, 'vendor', 'sqlite-vector', process.platform),
    path.join(repoRoot, 'vendor', 'sqlite-vector'),
    path.join(vendorDir, tag),
    path.join(vendorDir, process.platform),
    vendorDir
  ];

  return findExtensionFile(candidateDirs, libName);
}

export function loadVectorExtension(conn: VectorConnectionLike): boolean {
  if (_loadedConnections.has(conn)) return true;

  const extPath = ensureVectorExtension();
  if (!extPath || !fs.existsSync(extPath) || typeof conn.loadExtension !== 'function') return false;

  try {
    conn.loadExtension(extPath);
    _loadedConnections.add(conn);
    return true;
  } catch {
    _extensionFailedOnce = true;
    return false;
  }
}

export function initVectorTableIfSupported(conn: VectorConnectionLike): boolean {
  if (!loadVectorExtension(conn)) return false;
  try {
    conn.prepare(
      `SELECT vector_init('skill_chunks', 'embedding', 'type=FLOAT32,dimension=${VECTOR_DIMENSION},distance=COSINE,normalized=1');`
    ).get();
    return true;
  } catch {
    return false;
  }
}

export function enableLoadExtensionSafe(conn: VectorConnectionLike | null | undefined): boolean {
  try {
    if (conn && typeof conn.loadExtension === 'function') {
      conn.loadExtension('');
      return true;
    }
    if (conn && typeof conn.enable_load_extension === 'function') {
      conn.enable_load_extension(true);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
