const fs = require('fs');
const path = require('path');

const { SKILLS_DB_DIR } = require('./paths');
const { getConfigValue } = require('./config_defaults');
const { fileExists } = require('./prompt');
const { semverCompare } = require('./upgrade_verify');
const { swallow } = require('@konoha/kernel');
import { messageOf } from './cli_types.js';

const STRICT_SEMVER_TAG_RE = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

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

export async function fetchJsonUrl(url: string, userAgent = 'Konoha-CLI-Updater'): Promise<NpmRegistryDoc> {
  assertValidHttpUrl(url);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 30000);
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
  }
}

export function readCachedVersion(cachePath: string): string | null {
  if (!fileExists(cachePath)) return null;
  try {
    const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    if (
      cached &&
      typeof cached.version === 'string' &&
      STRICT_SEMVER_TAG_RE.test(cached.version.trim()) &&
      typeof cached.timestamp === 'number' &&
      (Date.now() - cached.timestamp < 3600000)
    ) {
      return cached.version.trim();
    }
  } catch (err) {
    swallow(err, 'upgrade_registry:read_cache');
  }
  return null;
}

export async function collectCandidateTags(): Promise<Set<string>> {
  const candidateTags = new Set<string>();
  const registryUrl = String(getConfigValue('npm_registry_url') || '').replace(/\/+$/, '');
  const githubApiUrl = String(getConfigValue('github_api_url') || '').replace(/\/+$/, '');
  try {
    const npmLatest = await fetchJsonUrl(`${registryUrl}/konoha-mcp/latest`);
    if (npmLatest?.version) candidateTags.add(String(npmLatest.version));
  } catch (err) { swallow(err, 'upgrade_registry:npm_latest'); }
  if (candidateTags.size > 0) return candidateTags;

  try {
    const npmPkg = await fetchJsonUrl(`${registryUrl}/konoha-mcp`);
    if (npmPkg?.['dist-tags']?.latest) candidateTags.add(String(npmPkg['dist-tags'].latest));
  } catch (err) { swallow(err, 'upgrade_registry:npm_pkg'); }
  if (candidateTags.size > 0) return candidateTags;

  try {
    const releases = await fetchJsonUrl(`${githubApiUrl}/repos/andycungkrinx91/konoha/releases`);
    const releaseList = Array.isArray(releases) ? releases : [];
    for (const r of releaseList) {
      if (r?.tag_name) candidateTags.add(String(r.tag_name));
    }
  } catch (err) { swallow(err, 'upgrade_registry:github_releases'); }

  return candidateTags;
}

export async function getLatestVersion(options: { bypassCache?: boolean } = {}): Promise<string | null> {
  const bypassCache = Boolean(options && options.bypassCache);
  const cachePath = path.join(SKILLS_DB_DIR, '.version_cache.json');
  if (bypassCache) {
    try {
      if (fileExists(cachePath)) fs.unlinkSync(cachePath);
    } catch (err) { swallow(err, 'upgrade_registry:unlink_cache'); }
  } else {
    const cachedVersion = readCachedVersion(cachePath);
    if (cachedVersion) return cachedVersion;
  }

  const candidateTags = await collectCandidateTags();
  const sorted = Array.from(candidateTags)
    .map(name => name.trim())
    .filter(name => STRICT_SEMVER_TAG_RE.test(name))
    .sort((a, b) => semverCompare(b, a));

  if (sorted.length > 0) {
    try {
      fs.writeFileSync(cachePath, JSON.stringify({ version: sorted[0], timestamp: Date.now() }), 'utf8');
    } catch (err) { swallow(err, 'upgrade_registry:write_cache'); }
    return sorted[0];
  }
  throw new Error('No release or version found on npm registry or GitHub');
}

export async function resolveTargetVersion(
  localVer: string | null,
  warnFn: (msg: string) => void
): Promise<{ targetVer: string | null; targetTag: string; latestKnown: boolean; latestVer: string | null }> {
  const safeLocal = localVer && STRICT_SEMVER_TAG_RE.test(String(localVer).trim())
    ? String(localVer).trim().replace(/^v/, '')
    : '0.0.0';
  let targetVer = localVer ? safeLocal : null;
  let targetTag = `v${safeLocal}`;
  let latestKnown = false;
  let latestVer: string | null = null;
  try {
    const latest = await getLatestVersion({ bypassCache: true });
    if (latest) {
      const cleanLatest = latest.replace(/^v/, '');
      latestKnown = true;
      latestVer = cleanLatest;
      if (semverCompare(cleanLatest, safeLocal) >= 0) {
        targetVer = cleanLatest;
        targetTag = latest.startsWith('v') ? latest : `v${latest}`;
      }
    }
  } catch (err) {
    warnFn(`Latest version lookup failed (${messageOf(err)}); using local version ${targetTag}`);
  }
  return { targetVer, targetTag, latestKnown, latestVer };
}
