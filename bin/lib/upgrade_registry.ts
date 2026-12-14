const fs = require('fs');
const os = require('os');
const path = require('path');

const { PROJECT_ROOT, SKILLS_DB_DIR } = require('./paths');
const { getConfigValue } = require('./config_defaults');
const { fileExists } = require('./prompt');
const { semverCompare } = require('./upgrade_verify');
const { swallow } = require('@konoha/kernel');
import { messageOf } from './cli_types.js';

const STRICT_SEMVER_TAG_RE = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
export const VERSION_CACHE_TTL_MS = 3600000;
export const DEFAULT_NPM_REGISTRY_URL = 'https://registry.npmjs.org';
const DEFAULT_GITHUB_API_URL = 'https://api.github.com';

function resolveKonohaHomeDir(): string {
  const explicit = process.env.KONOHA_HOME || process.env.KONOHA_SKILLS_DB_DIR;
  if (explicit && explicit.trim()) return path.resolve(explicit.trim());
  if (process.env.HOME && process.env.HOME.trim()) {
    return path.join(path.resolve(process.env.HOME.trim()), '.konoha');
  }
  return SKILLS_DB_DIR;
}

function readOverrideFromKonohaConfig(key: string): string {
  try {
    const cfgPath = path.join(resolveKonohaHomeDir(), 'config.json');
    if (!fs.existsSync(cfgPath)) return '';
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Record<string, unknown>;
    return typeof parsed?.[key] === 'string' ? String(parsed[key]).trim() : '';
  } catch (err) {
    swallow(err, `upgrade_registry:read_config_${key}`);
    return '';
  }
}

export function resolveEffectiveNpmRegistryUrl(): string {
  const raw = process.env.KONOHA_NPM_REGISTRY_URL
    || readOverrideFromKonohaConfig('npm_registry_url')
    || String(getConfigValue('npm_registry_url') || '')
    || DEFAULT_NPM_REGISTRY_URL;
  return String(raw).trim().replace(/\/+$/, '') || DEFAULT_NPM_REGISTRY_URL;
}

function resolveEffectiveGithubApiUrl(): string {
  const raw = process.env.KONOHA_GITHUB_API_URL
    || readOverrideFromKonohaConfig('github_api_url')
    || String(getConfigValue('github_api_url') || '')
    || DEFAULT_GITHUB_API_URL;
  return String(raw).trim().replace(/\/+$/, '') || DEFAULT_GITHUB_API_URL;
}

function assertValidHttpUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname) {
    throw new Error(`Invalid registry or API URL protocol: ${rawUrl}`);
  }
  return parsed;
}

/** The npm registry document the upgrade reads for candidate tags. */
export interface NpmRegistryDoc {
  version?: string;
  'dist-tags'?: { latest?: string; [tag: string]: string | undefined };
  [key: string]: unknown;
}

export interface CachedVersionEntry {
  version: string;
  timestamp: number;
}

export interface CollectTagsOptions {
  deadlineMs?: number;
  signal?: AbortSignal;
  skipDefaultGithubOnCustomRegistry?: boolean;
}

export type VersionCheckSource = 'cache' | 'remote' | 'offline' | 'skipped' | 'none';

export interface CheckVersionUpdateOptions {
  currentVersion?: string;
  allowNetwork?: boolean;
  forceRemote?: boolean;
  bypassCache?: boolean;
  timeoutMs?: number;
  cacheDir?: string;
  signal?: AbortSignal;
}

export interface VersionCheckResult {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  checkedAt: string | null;
  source: VersionCheckSource;
  upgradeCommand: string;
}

export async function fetchJsonUrl(
  url: string,
  userAgent = 'Konoha-CLI-Updater',
  timeoutMs = 30000,
  externalSignal?: AbortSignal
): Promise<NpmRegistryDoc> {
  assertValidHttpUrl(url);
  if (externalSignal?.aborted) {
    const aborted = new Error('Request aborted');
    aborted.name = 'AbortError';
    throw aborted;
  }
  const controller = new AbortController();
  const onExternalAbort = controller.abort.bind(controller);
  if (externalSignal) externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  const timeoutId = setTimeout(() => controller.abort(), Math.max(50, timeoutMs || 30000));
  if (typeof timeoutId.unref === 'function') timeoutId.unref();
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': userAgent,
        'Accept': 'application/json'
      },
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as NpmRegistryDoc;
  } finally {
    clearTimeout(timeoutId);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
}

export function resolveInstalledVersion(): string {
  const candidatePkgPaths = [
    path.join(PROJECT_ROOT, 'package.json'),
    path.resolve(__dirname, '..', '..', '..', 'package.json'),
    path.join(resolveKonohaHomeDir(), 'package.json'),
    path.join(os.homedir(), '.konoha', 'package.json'),
    path.resolve(__dirname, '..', '..', 'package.json')
  ];
  for (const pkgPath of candidatePkgPaths) {
    if (path.basename(path.dirname(pkgPath)) === 'dist') continue;
    if (!fileExists(pkgPath)) continue;
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { name?: string; version?: string };
      if (pkg?.version && (pkg.name === 'konoha-mcp' || !String(pkg.name || '').startsWith('@konoha/'))) {
        return String(pkg.version).trim();
      }
    } catch (err) {
      swallow(err, 'upgrade_registry:resolve_installed_version');
    }
  }
  return String(require('./format').getCliVersion()).trim();
}

export function getVersionCachePath(cacheDir?: string): string {
  return path.join(cacheDir || resolveKonohaHomeDir(), '.version_cache.json');
}

export function readCachedVersionEntry(
  cachePath: string,
  options: { allowExpired?: boolean } = {}
): CachedVersionEntry | null {
  if (!fileExists(cachePath)) return null;
  try {
    const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as { version?: unknown; timestamp?: unknown };
    const rawVersion = typeof cached?.version === 'string' ? cached.version.trim() : '';
    const timestamp = Number(cached?.timestamp);
    if (!STRICT_SEMVER_TAG_RE.test(rawVersion) || !Number.isFinite(timestamp)) return null;
    const isFresh = (Date.now() - timestamp) < VERSION_CACHE_TTL_MS;
    if (!isFresh && !options.allowExpired) return null;
    return { version: rawVersion, timestamp };
  } catch (err) {
    swallow(err, 'upgrade_registry:read_cache');
  }
  return null;
}

export function readCachedVersion(cachePath: string): string | null {
  return readCachedVersionEntry(cachePath)?.version ?? null;
}

export function writeCachedVersion(cachePath: string, version: string, timestamp = Date.now()): void {
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify({ version, timestamp }), 'utf8');
  } catch (err) {
    swallow(err, 'upgrade_registry:write_cache');
  }
}

function remainingBudgetMs(deadlineMs: number | undefined): number {
  if (typeof deadlineMs !== 'number') return 30000;
  return Math.max(50, deadlineMs - Date.now());
}

function hasBudgetLeft(deadlineMs: number | undefined, minMs = 75): boolean {
  return typeof deadlineMs !== 'number' || (deadlineMs - Date.now()) > minMs;
}

export async function collectCandidateTags(options: CollectTagsOptions = {}): Promise<Set<string>> {
  const candidateTags = new Set<string>();
  if (options.signal?.aborted) return candidateTags;
  const registryUrl = resolveEffectiveNpmRegistryUrl();
  const githubApiUrl = resolveEffectiveGithubApiUrl();

  try {
    const npmLatest = await fetchJsonUrl(`${registryUrl}/konoha-mcp/latest`, 'Konoha-CLI-Updater', remainingBudgetMs(options.deadlineMs), options.signal);
    if (npmLatest?.version) candidateTags.add(String(npmLatest.version));
  } catch (err) { swallow(err, 'upgrade_registry:npm_latest'); }
  if (candidateTags.size > 0 || options.signal?.aborted || !hasBudgetLeft(options.deadlineMs)) return candidateTags;

  try {
    const npmPkg = await fetchJsonUrl(`${registryUrl}/konoha-mcp`, 'Konoha-CLI-Updater', remainingBudgetMs(options.deadlineMs), options.signal);
    if (npmPkg?.['dist-tags']?.latest) candidateTags.add(String(npmPkg['dist-tags'].latest));
  } catch (err) { swallow(err, 'upgrade_registry:npm_pkg'); }
  if (candidateTags.size > 0 || options.signal?.aborted || !hasBudgetLeft(options.deadlineMs, 150)) return candidateTags;

  if (options.skipDefaultGithubOnCustomRegistry && registryUrl !== DEFAULT_NPM_REGISTRY_URL && githubApiUrl === DEFAULT_GITHUB_API_URL) {
    return candidateTags;
  }

  try {
    const releases = await fetchJsonUrl(`${githubApiUrl}/repos/andycungkrinx91/konoha/releases`, 'Konoha-CLI-Updater', remainingBudgetMs(options.deadlineMs), options.signal);
    const releaseList = Array.isArray(releases) ? releases : [];
    for (const r of releaseList) {
      if (r?.tag_name) candidateTags.add(String(r.tag_name));
    }
  } catch (err) { swallow(err, 'upgrade_registry:github_releases'); }

  return candidateTags;
}

function sortValidSemverTagsDescending(candidateTags: Set<string>): string[] {
  return Array.from(candidateTags)
    .map(name => name.trim())
    .filter(name => STRICT_SEMVER_TAG_RE.test(name))
    .sort((a, b) => semverCompare(b, a));
}

export async function getLatestVersion(options: { bypassCache?: boolean } = {}): Promise<string | null> {
  const bypassCache = Boolean(options && options.bypassCache);
  const cachePath = getVersionCachePath();
  if (bypassCache) {
    try {
      if (fileExists(cachePath)) fs.unlinkSync(cachePath);
    } catch (err) { swallow(err, 'upgrade_registry:unlink_cache'); }
  } else {
    const cachedVersion = readCachedVersion(cachePath);
    if (cachedVersion) return cachedVersion;
  }

  const candidateTags = await collectCandidateTags();
  const sorted = sortValidSemverTagsDescending(candidateTags);

  if (sorted.length > 0) {
    writeCachedVersion(cachePath, sorted[0]);
    return sorted[0];
  }
  throw new Error('No release or version found on npm registry or GitHub');
}

export async function checkVersionUpdateStatus(options: CheckVersionUpdateOptions = {}): Promise<VersionCheckResult> {
  const cleanCurrent = String(options.currentVersion || resolveInstalledVersion()).trim().replace(/^v+/, '');
  const cachePath = getVersionCachePath(options.cacheDir);
  if (!options.bypassCache) {
    const cached = readCachedVersionEntry(cachePath);
    if (cached) {
      const cleanLatest = cached.version.replace(/^v+/, '');
      return {
        currentVersion: cleanCurrent,
        latestVersion: cleanLatest,
        updateAvailable: Boolean(cleanLatest && semverCompare(cleanLatest, cleanCurrent) > 0),
        checkedAt: new Date(cached.timestamp).toISOString(),
        source: 'cache',
        upgradeCommand: 'konoha upgrade'
      };
    }
  }

  const registryUrl = resolveEffectiveNpmRegistryUrl();
  const isCustomRegistry = registryUrl !== DEFAULT_NPM_REGISTRY_URL;
  const noUpdateEnv = process.env.KONOHA_NO_UPDATE_CHECK === '1' || process.env.KONOHA_DISABLE_UPDATE_CHECK === '1';
  const inCiOrSandbox = process.env.CI === 'true' || process.env.KONOHA_TEST_SANDBOX === '1';
  const shouldSkipNetwork = options.allowNetwork === false || noUpdateEnv || (inCiOrSandbox && !isCustomRegistry && !options.forceRemote);
  if (shouldSkipNetwork) {
    return {
      currentVersion: cleanCurrent,
      latestVersion: null,
      updateAvailable: false,
      checkedAt: null,
      source: 'skipped',
      upgradeCommand: 'konoha upgrade'
    };
  }

  const timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : 1500;
  try {
    const tags = await collectCandidateTags({
      deadlineMs: Date.now() + timeoutMs,
      signal: options.signal,
      skipDefaultGithubOnCustomRegistry: isCustomRegistry
    });
    const sorted = sortValidSemverTagsDescending(tags);
    if (sorted.length > 0) {
      const cleanLatest = sorted[0].replace(/^v+/, '');
      const nowMs = Date.now();
      writeCachedVersion(cachePath, cleanLatest, nowMs);
      return {
        currentVersion: cleanCurrent,
        latestVersion: cleanLatest,
        updateAvailable: Boolean(cleanLatest && semverCompare(cleanLatest, cleanCurrent) > 0),
        checkedAt: new Date(nowMs).toISOString(),
        source: 'remote',
        upgradeCommand: 'konoha upgrade'
      };
    }
    swallow(new Error('No valid release tag returned by registry'), 'upgrade_registry:check_update');
  } catch (err) {
    swallow(err, 'upgrade_registry:check_update');
  }
  return {
    currentVersion: cleanCurrent,
    latestVersion: null,
    updateAvailable: false,
    checkedAt: null,
    source: 'offline',
    upgradeCommand: 'konoha upgrade'
  };
}

export async function resolveTargetVersion(
  localVer: string | null,
  warnFn: (msg: string) => void
): Promise<{ targetVer: string | null; targetTag: string; latestKnown: boolean; latestVer: string | null }> {
  const safeLocal = localVer && STRICT_SEMVER_TAG_RE.test(String(localVer).trim())
    ? String(localVer).trim().replace(/^v/, '')
    : String(localVer || '').trim().replace(/^v/, '');
  let targetVer = localVer ? safeLocal : null;
  let targetTag = safeLocal ? `v${safeLocal}` : '';
  let latestKnown = false;
  let latestVer: string | null = null;
  try {
    const latest = await getLatestVersion({ bypassCache: true });
    if (latest) {
      const cleanLatest = latest.replace(/^v/, '');
      latestKnown = true;
      latestVer = cleanLatest;
      if (!safeLocal || semverCompare(cleanLatest, safeLocal) >= 0) {
        targetVer = cleanLatest;
        targetTag = latest.startsWith('v') ? latest : `v${latest}`;
      }
    }
  } catch (err) {
    warnFn(`Latest version lookup failed (${messageOf(err)}); using local version ${targetTag}`);
  }
  return { targetVer, targetTag, latestKnown, latestVer };
}
