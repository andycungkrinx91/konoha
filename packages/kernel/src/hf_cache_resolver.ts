'use strict';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolveHostNodePackageOptional, resolvePackageRoot } from './host_module_loader.js';

const SEMANTIC_SEARCH_ENV = 'KONOHA_SEMANTIC_SEARCH';

/**
 * Returns true unless KONOHA_SEMANTIC_SEARCH is explicitly disabled via env.
 * @returns {boolean}
 */
function isSemanticSearchEnabled(): boolean {
  const val = process.env[SEMANTIC_SEARCH_ENV];
  if (typeof val !== 'string') return true;
  const normalized = val.trim().toLowerCase();
  return !['0', 'false', 'off', 'no'].includes(normalized);
}

/**
 * Resolves explicit HuggingFace cache directory overrides from env vars.
 * @returns {string|null}
 */
function resolveHfCacheOverride(): string | null {
  const hubCache = process.env.HF_HUB_CACHE || process.env.HUGGINGFACE_HUB_CACHE;
  if (typeof hubCache === 'string' && hubCache.trim()) {
    return path.resolve(hubCache.trim());
  }
  const hfHome = process.env.HF_HOME;
  if (typeof hfHome === 'string' && hfHome.trim()) {
    return path.join(path.resolve(hfHome.trim()), 'hub');
  }
  return null;
}

/**
 * Returns true when HuggingFace offline mode is enabled in env.
 * @returns {boolean}
 */
function isHfOffline(): boolean {
  for (const key of ['HF_HUB_OFFLINE', 'TRANSFORMERS_OFFLINE']) {
    const raw = process.env[key];
    if (typeof raw === 'string' && ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase())) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves the default Python/standard HuggingFace hub cache directory.
 * @returns {string|null}
 */
function resolveStandardHfHubCacheDir(): string | null {
  const xdgCache = process.env.XDG_CACHE_HOME;
  if (typeof xdgCache === 'string' && xdgCache.trim()) {
    return path.join(path.resolve(xdgCache.trim()), 'huggingface', 'hub');
  }
  const homeDir = process.env.HOME || process.env.USERPROFILE || os.homedir();
  return homeDir ? path.join(path.resolve(homeDir), '.cache', 'huggingface', 'hub') : null;
}

/**
 * Resolves the @huggingface/transformers package-local cache directory.
 * @param {string|null} [defaultCacheDir=null]
 * @returns {string|null}
 */
function resolveDefaultPackageCacheDir(defaultCacheDir: string | null = null): string | null {
  if (defaultCacheDir) return defaultCacheDir;
  const resolvedPkg = resolveHostNodePackageOptional('@huggingface/transformers/package.json');
  return resolvedPkg ? path.join(path.dirname(resolvedPkg), '.cache') : null;
}

/**
 * Resolves the bundled local ONNX models directory shipped with Konoha.
 * @returns {string|null}
 */
function resolveBundledModelsDir(): string | null {
  const override = process.env.KONOHA_BUNDLED_MODELS_DIR;
  if (typeof override === 'string' && override.trim()) {
    return path.resolve(override.trim());
  }
  const pkgModels = path.join(resolvePackageRoot(__dirname), 'assets', 'models');
  if (fs.existsSync(pkgModels)) return pkgModels;
  const homeDir = process.env.HOME || process.env.USERPROFILE || os.homedir();
  if (homeDir) {
    const installedModels = path.join(path.resolve(homeDir), '.konoha', 'assets', 'models');
    if (fs.existsSync(installedModels)) return installedModels;
  }
  return pkgModels;
}

/**
 * Returns ordered candidate cache directories to inspect for offline models.
 * @param {string|null} [defaultCacheDir=null]
 * @returns {string[]}
 */
function resolveCacheSearchDirs(defaultCacheDir: string | null = null): string[] {
  const override = resolveHfCacheOverride();
  if (override) return [override];
  const bundledOverride = process.env.KONOHA_BUNDLED_MODELS_DIR;
  const bundledDir = resolveBundledModelsDir();
  if (typeof bundledOverride === 'string' && bundledOverride.trim()) {
    return bundledDir ? [bundledDir] : [];
  }
  const dirs: string[] = [];
  if (bundledDir) dirs.push(bundledDir);
  const pkgCache = resolveDefaultPackageCacheDir(defaultCacheDir);
  if (pkgCache && !dirs.includes(pkgCache)) dirs.push(pkgCache);
  const stdCache = resolveStandardHfHubCacheDir();
  if (stdCache && !dirs.includes(stdCache)) dirs.push(stdCache);
  return dirs;
}

/**
 * Applies current env cache/offline settings onto @huggingface/transformers env.
 * Remote Hugging Face downloads are disabled so runtime uses local bundled assets only.
 * @param {object} hfEnv
 * @param {string|null} [defaultCacheDir=null]
 * @returns {{ offline: boolean, cacheDir: string|null }}
 */
function configureHfEnv(
  hfEnv: Record<string, string | boolean>,
  defaultCacheDir: string | null = null,
  _defaultAllowRemote: boolean = false
): { offline: boolean; cacheDir: string | null | undefined } {
  const cacheOverride = resolveHfCacheOverride();
  const bundledDir = resolveBundledModelsDir();
  hfEnv.cacheDir = (cacheOverride !== null ? cacheOverride : (bundledDir || defaultCacheDir)) as string;
  hfEnv.allowLocalModels = true;
  hfEnv.allowRemoteModels = false;
  return { offline: true, cacheDir: hfEnv.cacheDir as string | null | undefined };
}

/**
 * Returns true if a model directory contains config, tokenizer, and ONNX weight artifacts.
 * @param {string} dir
 * @returns {boolean}
 */
function dirHasModelArtifacts(dir: string): boolean {
  try {
    if (!fs.existsSync(dir)) return false;
    const hasConfig = fs.existsSync(path.join(dir, 'config.json'));
    const hasTokenizer = fs.existsSync(path.join(dir, 'tokenizer.json')) && fs.existsSync(path.join(dir, 'tokenizer_config.json'));
    const hasOnnx = fs.existsSync(path.join(dir, 'onnx', 'model_quantized.onnx'))
      || fs.existsSync(path.join(dir, 'onnx', 'model.onnx'));
    return hasConfig && hasTokenizer && hasOnnx;
  } catch (_) {
    /* uncached or unreadable */
  }
  return false;
}

/**
 * Resolves a valid HuggingFace Hub snapshot directory inside a models--<org>--<repo> folder.
 * Honors refs/main first, then falls back to scanning snapshots/.
 * @param {string} hubRepoDir
 * @returns {string|null}
 */
function resolveHubSnapshotDir(hubRepoDir: string): string | null {
  const snapshotsDir = path.join(hubRepoDir, 'snapshots');
  if (!fs.existsSync(snapshotsDir)) return null;
  const candidates = [];
  const mainRefPath = path.join(hubRepoDir, 'refs', 'main');
  try {
    if (fs.existsSync(mainRefPath)) {
      const rev = fs.readFileSync(mainRefPath, 'utf8').trim();
      if (rev && !rev.includes('/') && !rev.includes('\\') && rev !== '..' && rev !== '.') {
        candidates.push(path.join(snapshotsDir, rev));
      }
    }
  } catch (_) {
    /* refs/main optional */
  }
  try {
    for (const entry of fs.readdirSync(snapshotsDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const snapPath = path.join(snapshotsDir, entry.name);
        if (!candidates.includes(snapPath)) candidates.push(snapPath);
      }
    }
  } catch (_) {
    /* unreadable snapshots */
  }
  for (const snapPath of candidates) {
    if (dirHasModelArtifacts(snapPath)) return snapPath;
  }
  return null;
}

/**
 * Locates a cached model repository across FileCache and HuggingFace Hub snapshot layouts.
 * @param {string|string[]} cacheDirs
 * @param {string} repo
 * @returns {{ layout: string, cacheDir: string, modelRef: string }|null}
 */
interface CachedRepoLocation {
  layout: string;
  cacheDir: string;
  modelRef: string;
}

function resolveCachedRepoLocation(
  cacheDirs: readonly string[],
  repo: string
): CachedRepoLocation | null {
  if (!cacheDirs || !repo) return null;
  const dirs = Array.isArray(cacheDirs) ? cacheDirs : [cacheDirs];
  for (const cacheDir of dirs) {
    if (!cacheDir) continue;
    const directDir = path.join(cacheDir, ...repo.split('/'));
    if (dirHasModelArtifacts(directDir)) {
      return { layout: 'filecache', cacheDir, modelRef: repo };
    }
    const hubRepoDir = path.join(cacheDir, `models--${repo.replace('/', '--')}`);
    const snapDir = resolveHubSnapshotDir(hubRepoDir);
    if (snapDir) {
      return { layout: 'hf_hub_snapshot', cacheDir, modelRef: snapDir };
    }
  }
  return null;
}

/**
 * Returns true when a cached model exists in any supported layout under cacheDirs.
 * @param {string|string[]} cacheDirs
 * @param {string} repo
 * @returns {boolean}
 */
function hasCachedRepoFiles(cacheDirs: readonly string[], repo: string): boolean {
  return Boolean(resolveCachedRepoLocation(cacheDirs, repo));
}

export {
  SEMANTIC_SEARCH_ENV,
  isSemanticSearchEnabled,
  resolveHfCacheOverride,
  isHfOffline,
  resolveStandardHfHubCacheDir,
  resolveBundledModelsDir,
  resolveDefaultPackageCacheDir,
  resolveCacheSearchDirs,
  configureHfEnv,
  dirHasModelArtifacts,
  resolveHubSnapshotDir,
  resolveCachedRepoLocation,
  hasCachedRepoFiles
};
