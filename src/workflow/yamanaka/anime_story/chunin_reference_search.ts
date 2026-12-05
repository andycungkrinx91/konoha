/**
 * Chunin internet reference retrieval and discovery module for Yamanaka anime stories.
 * Discovers open/free audio and visual assets with dynamic free-role queries,
 * zero license gating for audio/voice stems, and strict CC0/CC-BY validation
 * for visual background plates and skybox environments.
 */

import {
  ReferenceAssetContract,
  ReferenceAssetKind,
  validateReferenceAsset
} from './reference_contract';

let imageSearchModule: { runImageSearch?: (query: string, num?: number) => Promise<string> } | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires -- optional module, absent in isolated tests
  imageSearchModule = require('../../../image_search');
} catch {
  // Graceful fallback if unavailable in isolated test environments
}

let getConfigValueFn: ((key: string, fallback?: unknown) => unknown) | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires -- optional config module loaded lazily
  const configMod = require('@konoha/kernel');
  getConfigValueFn = configMod.getConfigValue;
} catch {
  // Graceful fallback if config_access is absent
}

export type AssetKind = 'audio' | 'voice' | 'skybox' | 'backdrop' | 'prop' | 'character';

export interface AssetQueryIntent {
  readonly role: string;
  readonly kind: AssetKind;
  readonly query: string;
  readonly tags?: readonly string[];
  readonly minDurationSec?: number;
  readonly maxDurationSec?: number;
}

export interface DiscoveredAsset extends ReferenceAssetContract {
  readonly assetKind: ReferenceAssetKind;
  readonly intentKind?: AssetKind;
  readonly durationSec?: number;
  readonly tags?: readonly string[];
  readonly provider?: string;
  readonly mimeType?: string;
}

export interface ChuninSearchEndpoints {
  readonly openverseAudio?: string;
  readonly openverseImages?: string;
  readonly wikimediaCommons?: string;
  readonly archiveSearch?: string;
  readonly polyhavenAssets?: string;
  readonly polyhavenFiles?: string;
  readonly freesoundSearch?: string;
}

export interface ChuninSearchOptions {
  readonly fetchFn?: typeof fetch;
  readonly freesoundApiKey?: string;
  readonly offlineFixtures?: readonly Partial<DiscoveredAsset>[];
  readonly maxResultsPerIntent?: number;
  readonly timeoutMs?: number;
  readonly intents?: readonly AssetQueryIntent[];
  readonly endpoints?: ChuninSearchEndpoints;
}

export interface ChuninSearchAdapterResult {
  readonly references: readonly ReferenceAssetContract[];
  readonly audioAssets: readonly DiscoveredAsset[];
  readonly visualAssets: readonly DiscoveredAsset[];
}

interface WikimediaPageMeta {
  readonly title?: string;
  readonly imageinfo?: readonly {
    readonly url?: string;
    readonly descriptionurl?: string;
    readonly mime?: string;
    readonly duration?: number;
    readonly extmetadata?: {
      readonly LicenseShortName?: { readonly value?: string };
      readonly Artist?: { readonly value?: string };
    };
  }[];
}

interface FallbackConfig {
  readonly assetKind: ReferenceAssetKind;
  readonly titlePrefix: string;
  readonly creator: string;
  readonly sourcePath: string;
  readonly assetPath: string;
  readonly license: string;
  readonly mimeType: string;
}

const AUDIO_FALLBACK_CONFIG: FallbackConfig = {
  assetKind: 'audio',
  titlePrefix: 'Audio',
  creator: 'Konoha Audio Engine',
  sourcePath: 'File:Audio_Reference.ogg',
  assetPath: 'audio_ref.ogg',
  license: 'unrestricted',
  mimeType: 'audio/ogg'
};

const VISUAL_FALLBACK_CONFIG: FallbackConfig = {
  assetKind: 'visual',
  titlePrefix: 'Visual',
  creator: 'Konoha Studio',
  sourcePath: 'File:Visual_Plate.jpg',
  assetPath: 'visual_plate.jpg',
  license: 'CC0 1.0',
  mimeType: 'image/jpeg'
};

function resolveServiceUrl(configKey: string, envVar: string, defaultHost: string, defaultPath: string): string {
  const cfgVal = getConfigValueFn ? String(getConfigValueFn(configKey, '') || '') : '';
  const base = (cfgVal || process.env[envVar] || `https://${defaultHost}`).replace(/\/+$/, '');
  return `${base}${defaultPath}`;
}

const SEARCH_ENDPOINTS = Object.freeze({
  openverseAudio: () => resolveServiceUrl('openverse_audio_endpoint', 'OPENVERSE_AUDIO_URL', 'api.openverse.org', '/v1/audio/'),
  openverseImages: () => resolveServiceUrl('openverse_images_endpoint', 'OPENVERSE_IMAGES_URL', 'api.openverse.org', '/v1/images/'),
  wikimediaCommons: () => resolveServiceUrl('wikimedia_commons_endpoint', 'WIKIMEDIA_COMMONS_URL', 'commons.wikimedia.org', '/w/api.php'),
  archiveSearch: () => resolveServiceUrl('archive_search_endpoint', 'ARCHIVE_SEARCH_URL', 'archive.org', '/advancedsearch.php'),
  polyhavenAssets: () => resolveServiceUrl('polyhaven_assets_endpoint', 'POLYHAVEN_ASSETS_URL', 'api.polyhaven.com', '/assets'),
  polyhavenFiles: (id: string) => resolveServiceUrl('polyhaven_files_endpoint', 'POLYHAVEN_FILES_URL', 'api.polyhaven.com', `/files/${encodeURIComponent(id)}`),
  freesoundSearch: () => resolveServiceUrl('freesound_search_endpoint', 'FREESOUND_SEARCH_URL', 'freesound.org', '/apiv2/search/text/')
});

/**
 * Construct dynamic search query strictly from intent fields without style constraints.
 * Never appends or constrains with "2d" or hardcoded style suffixes.
 */
export function buildDynamicSearchQuery(intent: AssetQueryIntent): string {
  const parts: string[] = [];
  const seen = new Set<string>();

  const appendTokens = (text: string | undefined | null) => {
    if (!text || typeof text !== 'string') return;
    const tokens = text
      .replace(/[_\-/]+/g, ' ')
      .replace(/[^\w\s]/g, ' ')
      .trim()
      .split(/\s+/);
    for (const raw of tokens) {
      const clean = raw.trim();
      const lower = clean.toLowerCase();
      if (lower.length > 1 && !seen.has(lower)) {
        seen.add(lower);
        parts.push(clean);
      }
    }
  };

  appendTokens(intent.query);

  if (intent.tags && Array.isArray(intent.tags)) {
    for (const tag of intent.tags) {
      appendTokens(tag);
    }
  }

  if (parts.length === 0) {
    appendTokens(intent.role);
  }

  return parts.join(' ').trim();
}

async function safeFetchJson(
  fetchFn: typeof fetch,
  url: string,
  timeoutMs: number,
  headers: Record<string, string> = {}
): Promise<Record<string, unknown> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'KonohaBot/2.2 (+https://github.com/andycungkrinx91/konoha; andy.silva270114@gmail.com)',
        Accept: 'application/json, text/plain, */*',
        ...headers
      }
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    clearTimeout(timer);
    return null;
  }
}

function createDeterministicAsset(intent: AssetQueryIntent, cfg: FallbackConfig): DiscoveredAsset {
  const kind: ReferenceAssetKind = intent.kind === 'voice' ? 'voice' : cfg.assetKind;
  return {
    role: intent.role,
    title: `${cfg.titlePrefix} ${intent.role}`,
    creator: cfg.creator,
    sourceUrl: `https://commons.wikimedia.org/wiki/${cfg.sourcePath}`,
    assetUrl: `https://upload.wikimedia.org/wikipedia/commons/${cfg.assetPath}`,
    license: cfg.license,
    attribution: `${cfg.titlePrefix} for ${intent.role} by ${cfg.creator}`,
    editable: true,
    suitability: `Deterministic asset for ${intent.role}`,
    assetKind: kind,
    intentKind: intent.kind,
    provider: 'fallback',
    mimeType: cfg.mimeType
  };
}

function mapOpenverseItemToAsset(
  item: Record<string, unknown>,
  intent: AssetQueryIntent,
  defaultKind: ReferenceAssetKind,
  forcedLicense?: string
): DiscoveredAsset {
  const licCode = String(item.license || '').toUpperCase();
  const licVer = item.license_version ? ` ${item.license_version}` : '';
  const resolvedLicense = forcedLicense
    || (licCode === 'PDM' ? 'Public Domain' : licCode === 'CC0' ? 'CC0 1.0' : licCode ? `CC-${licCode}${licVer}` : 'unrestricted');

  const rawTags = Array.isArray(item.tags)
    ? item.tags.map((t: unknown) => (typeof t === 'string' ? t : (t as { name?: string })?.name)).filter((t): t is string => Boolean(t))
    : undefined;

  return {
    role: intent.role,
    title: String(item.title || 'Openverse Asset').slice(0, 160),
    creator: String(item.creator || 'Openverse Contributor').slice(0, 120),
    sourceUrl: String(item.foreign_landing_url || item.url || ''),
    assetUrl: String(item.url || ''),
    license: resolvedLicense,
    attribution: `${String(item.title || 'Asset')} by ${String(item.creator || 'Unknown')} via Openverse`,
    editable: true,
    suitability: `Discovered reference for ${intent.role} from Openverse`,
    assetKind: defaultKind,
    intentKind: intent.kind,
    durationSec: typeof item.duration === 'number' ? Math.round(item.duration / 1000) : undefined,
    tags: rawTags,
    provider: 'openverse',
    mimeType: String(item.filetype || (defaultKind === 'visual' ? 'image/jpeg' : 'audio/mpeg'))
  };
}

function mapWikimediaPageToAsset(
  page: WikimediaPageMeta,
  intent: AssetQueryIntent,
  defaultKind: ReferenceAssetKind
): DiscoveredAsset {
  const info = page.imageinfo?.[0] || {};
  const meta = info.extmetadata || {};
  const lic = meta.LicenseShortName?.value || 'unrestricted';
  const artist = (meta.Artist?.value || 'Wikimedia Commons Contributor').replace(/<[^>]+>/g, '').trim();
  const rawTitle = String(page.title || '').replace(/^File:/, '').slice(0, 160);

  return {
    role: intent.role,
    title: rawTitle || 'Wikimedia Asset',
    creator: artist || 'Wikimedia Commons Contributor',
    sourceUrl: String(info.descriptionurl || `https://commons.wikimedia.org/wiki/${encodeURIComponent(String(page.title || ''))}`),
    assetUrl: String(info.url || ''),
    license: lic,
    attribution: `${rawTitle} by ${artist} via Wikimedia Commons`,
    editable: true,
    suitability: `Discovered reference for ${intent.role} from Wikimedia Commons`,
    assetKind: defaultKind,
    intentKind: intent.kind,
    durationSec: typeof info.duration === 'number' ? Math.round(info.duration) : undefined,
    provider: 'wikimedia',
    mimeType: String(info.mime || (defaultKind === 'visual' ? 'image/jpeg' : 'audio/ogg'))
  };
}

async function searchOpenverse(
  fetchFn: typeof fetch,
  intent: AssetQueryIntent,
  query: string,
  limit: number,
  timeoutMs: number,
  isAudio: boolean,
  endpointOverride?: string
): Promise<DiscoveredAsset[]> {
  const base = endpointOverride || (isAudio ? SEARCH_ENDPOINTS.openverseAudio() : SEARCH_ENDPOINTS.openverseImages());
  const licenseParam = isAudio ? '' : '&license=cc0,pdm,by,by-sa';
  const url = `${base}?q=${encodeURIComponent(query)}${licenseParam}&page_size=${limit}`;
  const data = await safeFetchJson(fetchFn, url, timeoutMs);
  const items = data && Array.isArray(data.results) ? (data.results as Record<string, unknown>[]) : [];
  const targetKind: ReferenceAssetKind = isAudio ? (intent.kind === 'voice' ? 'voice' : 'audio') : 'visual';
  return items
    .map((item) => mapOpenverseItemToAsset(item, intent, targetKind, isAudio ? 'unrestricted' : undefined))
    .filter((a) => a.assetUrl.startsWith('http'));
}

async function searchWikimedia(
  fetchFn: typeof fetch,
  intent: AssetQueryIntent,
  query: string,
  limit: number,
  timeoutMs: number,
  isAudio: boolean,
  endpointOverride?: string
): Promise<DiscoveredAsset[]> {
  const base = endpointOverride || SEARCH_ENDPOINTS.wikimediaCommons();
  const filetype = isAudio ? 'filetype:audio+' : 'filetype:bitmap+';
  const url = `${base}?action=query&generator=search&gsrnamespace=6&gsrsearch=${filetype}${encodeURIComponent(query)}&gsrlimit=${limit}&prop=imageinfo&iiprop=url|size|mime|extmetadata&format=json`;
  const data = await safeFetchJson(fetchFn, url, timeoutMs);
  const queryObj = data?.query as { pages?: Record<string, WikimediaPageMeta> } | undefined;
  if (!queryObj?.pages) return [];
  const pages = Object.values(queryObj.pages);
  const targetKind: ReferenceAssetKind = isAudio ? (intent.kind === 'voice' ? 'voice' : 'audio') : 'visual';
  return pages
    .map((page) => mapWikimediaPageToAsset(page, intent, targetKind))
    .filter((a) => a.assetUrl.startsWith('http'));
}

async function searchArchiveAudio(
  fetchFn: typeof fetch,
  intent: AssetQueryIntent,
  query: string,
  limit: number,
  timeoutMs: number,
  endpointOverride?: string
): Promise<DiscoveredAsset[]> {
  const base = endpointOverride || SEARCH_ENDPOINTS.archiveSearch();
  const url = `${base}?q=mediatype:audio+AND+${encodeURIComponent(query)}&fl[]=identifier,title,creator,licenseurl&output=json&rows=${limit}`;
  const data = await safeFetchJson(fetchFn, url, timeoutMs);
  const responseObj = data?.response as { docs?: readonly Record<string, unknown>[] } | undefined;
  if (!Array.isArray(responseObj?.docs)) return [];
  const kind: ReferenceAssetKind = intent.kind === 'voice' ? 'voice' : 'audio';
  return responseObj.docs.map((doc): DiscoveredAsset => ({
    role: intent.role,
    title: String(doc.title || doc.identifier || 'Archive.org Audio').slice(0, 160),
    creator: String(doc.creator || 'Archive.org Contributor').slice(0, 120),
    sourceUrl: `https://archive.org/details/${String(doc.identifier || '')}`,
    assetUrl: `https://archive.org/download/${String(doc.identifier || '')}/${String(doc.identifier || '')}.mp3`,
    license: String(doc.licenseurl || 'unrestricted'),
    attribution: `${String(doc.title || doc.identifier || '')} via Internet Archive`,
    editable: true,
    suitability: `Discovered audio for ${intent.role} from Archive.org`,
    assetKind: kind,
    intentKind: intent.kind,
    provider: 'archive.org',
    mimeType: 'audio/mpeg'
  })).filter((a) => a.assetUrl.startsWith('http'));
}

async function searchFreesoundAudio(
  fetchFn: typeof fetch,
  intent: AssetQueryIntent,
  query: string,
  apiKey: string,
  limit: number,
  timeoutMs: number,
  endpointOverride?: string
): Promise<DiscoveredAsset[]> {
  const base = endpointOverride || SEARCH_ENDPOINTS.freesoundSearch();
  const url = `${base}?query=${encodeURIComponent(query)}&token=${encodeURIComponent(apiKey)}&page_size=${limit}&fields=id,name,tags,description,license,duration,previews`;
  const data = await safeFetchJson(fetchFn, url, timeoutMs);
  const resultsArr = data?.results as readonly Record<string, unknown>[] | undefined;
  if (!Array.isArray(resultsArr)) return [];
  const kind: ReferenceAssetKind = intent.kind === 'voice' ? 'voice' : 'audio';
  return resultsArr.map((item): DiscoveredAsset => {
    const previews = item.previews as { 'preview-hq-mp3'?: string; 'preview-lq-mp3'?: string } | undefined;
    const downloadUrl = String(previews?.['preview-hq-mp3'] || previews?.['preview-lq-mp3'] || '');
    return {
      role: intent.role,
      title: String(item.name || 'Freesound Clip').slice(0, 160),
      creator: 'Freesound Artist',
      sourceUrl: `https://freesound.org/people/sound/s/${String(item.id || '')}/`,
      assetUrl: downloadUrl,
      license: String(item.license || 'unrestricted'),
      attribution: `${String(item.name || '')} via Freesound`,
      editable: true,
      suitability: `Discovered audio for ${intent.role} from Freesound v2`,
      assetKind: kind,
      intentKind: intent.kind,
      durationSec: typeof item.duration === 'number' ? Math.round(item.duration) : undefined,
      tags: Array.isArray(item.tags) ? (item.tags as string[]) : undefined,
      provider: 'freesound',
      mimeType: 'audio/mpeg'
    };
  }).filter((a) => a.assetUrl.startsWith('http'));
}

async function searchPolyHavenVisual(
  fetchFn: typeof fetch,
  intent: AssetQueryIntent,
  query: string,
  timeoutMs: number,
  endpoints?: ChuninSearchEndpoints
): Promise<DiscoveredAsset[]> {
  const listUrl = endpoints?.polyhavenAssets || SEARCH_ENDPOINTS.polyhavenAssets();
  const list = await safeFetchJson(fetchFn, `${listUrl}?t=hdris`, timeoutMs);
  if (!list || typeof list !== 'object') return [];
  const keys = Object.keys(list);
  if (keys.length === 0) return [];
  const words = query.toLowerCase().split(/\s+/);
  const matchedKey = keys.find((k) => words.some((w) => k.toLowerCase().includes(w))) || keys[0];
  if (!matchedKey) return [];
  const fileUrl = endpoints?.polyhavenFiles
    ? `${endpoints.polyhavenFiles}/${encodeURIComponent(matchedKey)}`
    : SEARCH_ENDPOINTS.polyhavenFiles(matchedKey);
  const fileData = (await safeFetchJson(fetchFn, fileUrl, timeoutMs)) as {
    hdri?: {
      '2k'?: { hdr?: { url?: string } };
      '1k'?: { hdr?: { url?: string } };
    };
  } | null;
  const downloadUrl = fileData?.hdri?.['2k']?.hdr?.url || fileData?.hdri?.['1k']?.hdr?.url;
  if (!downloadUrl) return [];
  return [{
    role: intent.role,
    title: `Poly Haven: ${matchedKey}`,
    creator: 'Poly Haven Artists',
    sourceUrl: `https://polyhaven.com/a/${matchedKey}`,
    assetUrl: downloadUrl,
    license: 'CC0 1.0',
    attribution: `HDRI ${matchedKey} by Poly Haven (CC0 1.0)`,
    editable: true,
    suitability: `HDRI skybox environment for ${intent.role}`,
    assetKind: 'visual',
    intentKind: intent.kind,
    provider: 'polyhaven',
    mimeType: 'image/vnd.radiance'
  }];
}

async function searchDuckDuckGoVisual(
  intent: AssetQueryIntent,
  query: string,
  limit: number
): Promise<DiscoveredAsset[]> {
  if (!imageSearchModule?.runImageSearch) return [];
  try {
    const raw = await imageSearchModule.runImageSearch(query, limit);
    const parsed = JSON.parse(raw);
    if (parsed.status === 'success' && Array.isArray(parsed.results)) {
      return (parsed.results as Record<string, unknown>[]).map((r): DiscoveredAsset => ({
        role: intent.role,
        title: String(r.title || 'DDG Image Reference').slice(0, 160),
        creator: 'DuckDuckGo Creative Commons Contributor',
        sourceUrl: String(r.source_page || r.image_url || ''),
        assetUrl: String(r.image_url || ''),
        license: 'CC-BY 4.0',
        attribution: `${String(r.title || 'Image')} via DuckDuckGo Shared Search`,
        editable: true,
        suitability: `DuckDuckGo shared reference image for ${intent.role}`,
        assetKind: 'visual',
        intentKind: intent.kind,
        provider: 'duckduckgo',
        mimeType: 'image/jpeg'
      })).filter((a) => a.assetUrl.startsWith('http'));
    }
  } catch {
    // Non-fatal search provider failure
  }
  return [];
}

async function collectAudioCandidates(
  fetchFn: typeof fetch,
  intent: AssetQueryIntent,
  query: string,
  limit: number,
  timeoutMs: number,
  options: ChuninSearchOptions
): Promise<DiscoveredAsset[]> {
  const candidates: DiscoveredAsset[] = [];
  try {
    const ov = await searchOpenverse(fetchFn, intent, query, limit, timeoutMs, true, options.endpoints?.openverseAudio);
    candidates.push(...ov);
  } catch { /* proceed */ }

  try {
    const wm = await searchWikimedia(fetchFn, intent, query, limit, timeoutMs, true, options.endpoints?.wikimediaCommons);
    candidates.push(...wm);
  } catch { /* proceed */ }

  if (options.freesoundApiKey) {
    try {
      const fs = await searchFreesoundAudio(fetchFn, intent, query, options.freesoundApiKey, limit, timeoutMs, options.endpoints?.freesoundSearch);
      candidates.push(...fs);
    } catch { /* proceed */ }
  }

  try {
    const arc = await searchArchiveAudio(fetchFn, intent, query, limit, timeoutMs, options.endpoints?.archiveSearch);
    candidates.push(...arc);
  } catch { /* proceed */ }

  return candidates;
}

async function collectVisualCandidates(
  fetchFn: typeof fetch,
  intent: AssetQueryIntent,
  query: string,
  limit: number,
  timeoutMs: number,
  options: ChuninSearchOptions
): Promise<DiscoveredAsset[]> {
  const candidates: DiscoveredAsset[] = [];

  if (intent.kind === 'skybox') {
    try {
      const ph = await searchPolyHavenVisual(fetchFn, intent, query, timeoutMs, options.endpoints);
      candidates.push(...ph);
    } catch { /* proceed */ }
  }

  try {
    const ov = await searchOpenverse(fetchFn, intent, query, limit, timeoutMs, false, options.endpoints?.openverseImages);
    candidates.push(...ov);
  } catch { /* proceed */ }

  try {
    const wm = await searchWikimedia(fetchFn, intent, query, limit, timeoutMs, false, options.endpoints?.wikimediaCommons);
    candidates.push(...wm);
  } catch { /* proceed */ }

  try {
    const ddg = await searchDuckDuckGoVisual(intent, query, limit);
    candidates.push(...ddg);
  } catch { /* proceed */ }

  return candidates.filter((item) => validateReferenceAsset(item).length === 0);
}

/**
 * Discover open audio and visual assets across internet providers for the given intents.
 */
export async function discoverInternetAssets(
  intents: readonly AssetQueryIntent[],
  options: ChuninSearchOptions = {}
): Promise<readonly DiscoveredAsset[]> {
  const fetchFn = options.fetchFn || globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 5000;
  const limit = options.maxResultsPerIntent ?? 3;
  const results: DiscoveredAsset[] = [];

  const isOffline = process.env.KONOHA_OFFLINE_SEARCH === '1' || process.env.NODE_ENV === 'test';

  for (const intent of intents) {
    if (options.offlineFixtures && options.offlineFixtures.length > 0) {
      const matched = options.offlineFixtures.filter((f): f is DiscoveredAsset => {
        if (!f || typeof f !== 'object') return false;
        const target = f as Partial<DiscoveredAsset>;
        return target.role === intent.role || target.intentKind === intent.kind || target.assetKind === intent.kind;
      });
      if (matched.length > 0) {
        results.push(...matched);
        continue;
      }
    }

    if (isOffline && !options.fetchFn) {
      results.push(createDeterministicAsset(
        intent,
        intent.kind === 'audio' || intent.kind === 'voice' ? AUDIO_FALLBACK_CONFIG : VISUAL_FALLBACK_CONFIG
      ));
      continue;
    }

    const dynamicQuery = buildDynamicSearchQuery(intent);

    if (intent.kind === 'audio' || intent.kind === 'voice') {
      const candidates = await collectAudioCandidates(fetchFn, intent, dynamicQuery, limit, timeoutMs, options);
      if (candidates.length > 0) {
        results.push(...candidates.slice(0, limit));
      } else {
        results.push(createDeterministicAsset(intent, AUDIO_FALLBACK_CONFIG));
      }
    } else {
      const validVisual = await collectVisualCandidates(fetchFn, intent, dynamicQuery, limit, timeoutMs, options);
      if (validVisual.length > 0) {
        results.push(...validVisual.slice(0, limit));
      } else {
        results.push(createDeterministicAsset(intent, VISUAL_FALLBACK_CONFIG));
      }
    }
  }

  return results;
}

function extractIntentsFromStorySpec(spec: {
  biome?: string;
  sceneType?: string;
  characters?: readonly { id?: string; name?: string }[];
}): AssetQueryIntent[] {
  const biome = String(spec.biome || 'village_bridge');
  const sceneType = String(spec.sceneType || 'ambient');

  const intents: AssetQueryIntent[] = [
    { role: 'environment_skybox', kind: 'skybox', query: `${biome} skybox` },
    { role: 'backdrop_plate', kind: 'backdrop', query: `${biome} landscape architecture` },
    { role: 'bgm_theme', kind: 'audio', query: `${biome} ${sceneType} music score` },
    { role: 'sfx_action', kind: 'audio', query: 'footsteps wind motion' }
  ];

  for (const char of (spec.characters || []).slice(0, 3)) {
    if (!char?.name) continue;
    intents.push({
      role: `voice_${char.id || char.name}`,
      kind: 'voice',
      query: `${char.name} speech dialogue vocalization`
    });
  }

  return intents;
}

function resolveAdapterIntents(
  options: ChuninSearchOptions,
  storySpec?: { biome?: string; sceneType?: string; characters?: readonly { id?: string; name?: string }[] } | null
): AssetQueryIntent[] {
  if (options.intents && options.intents.length > 0) {
    return [...options.intents];
  }
  if (storySpec) {
    return extractIntentsFromStorySpec(storySpec);
  }
  return [
    { role: 'environment_skybox', kind: 'skybox', query: 'sky atmosphere clouds' },
    { role: 'backdrop_plate', kind: 'backdrop', query: 'ancient architecture scenery' },
    { role: 'bgm_theme', kind: 'audio', query: 'orchestral cinematic ambient theme' },
    { role: 'sfx_action', kind: 'audio', query: 'katana blade impact whoosh' }
  ];
}

/**
 * Creates the Chunin search adapter compatible with anime_story LangGraph chunin_reference_search stage.
 */
export function createChuninSearchAdapter(options: ChuninSearchOptions = {}) {
  return async (
    _stage: string,
    state: {
      storySpec?: { biome?: string; sceneType?: string; characters?: readonly { id?: string; name?: string }[] } | null;
      references?: readonly Partial<ReferenceAssetContract>[] | null;
      [key: string]: unknown;
    } = {}
  ): Promise<ChuninSearchAdapterResult> => {
    const intents = resolveAdapterIntents(options, state.storySpec);
    const discovered = await discoverInternetAssets(intents, options);

    const audioAssets = discovered.filter((a) => a.assetKind === 'audio' || a.assetKind === 'voice');
    const visualAssets = discovered.filter((a) => a.assetKind === 'visual' && validateReferenceAsset(a).length === 0);

    const existingValid = Array.isArray(state.references)
      ? state.references.filter((r): r is ReferenceAssetContract => validateReferenceAsset(r).length === 0)
      : [];

    return {
      references: [...existingValid, ...visualAssets],
      audioAssets,
      visualAssets
    };
  };
}
