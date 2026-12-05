/**
 * Safe https://mp3.pm/ audio search, download validation, and local disk caching
 * for Yamanaka scene BGM and realistic Foley/SFX stems.
 */

import * as fs from 'fs';
import * as path from 'path';
import { swallow } from '@konoha/kernel';
import { cacheAndNormalizeAudio, resolveAssetCacheRoot, type FetchLike } from './yamanaka_asset_cache';

const DEFAULT_MP3PM_ORIGIN = 'https://mp3.pm';
const DEFAULT_TIMEOUT_MS = 7500;
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * mp3.pm publishes no per-track licence feed, so the licence state of every fetched
 * stem is recorded as unverified. The owner accepted this risk explicitly and chose to
 * keep mp3.pm stem sourcing on by default; each stem still carries this value plus its
 * attribution into `.mp3pm-attribution.json` so a release review can audit it.
 */
export const MP3PM_LICENCE_STATUS = 'unverified:mp3.pm-terms';

export type Mp3PmAudioRole = 'bgm' | 'sfx';

export interface Mp3PmTrackCandidate {
  readonly soundId: string;
  readonly artist: string;
  readonly title: string;
  readonly durationSec: number;
  readonly streamUrl: string;
  readonly downloadUrl: string;
  readonly score: number;
}

export interface Mp3PmFetchedAudio {
  readonly wavPath: string;
  readonly title: string;
  readonly artist: string;
  readonly soundId: string;
  readonly sourceUrl: string;
  readonly durationSec: number;
  readonly queryUsed: string;
  readonly cached: boolean;
  /** Licence state of this stem; unverified unless a licence-aware source replaces mp3.pm. */
  readonly licence: string;
  /** Human-readable attribution line for the stem. */
  readonly attribution: string;
}

export interface Mp3PmSearchOptions {
  readonly query: string;
  readonly role?: Mp3PmAudioRole;
  readonly baseUrl?: string;
  readonly cacheDir?: string;
  readonly timeoutMs?: number;
  readonly totalBudgetMs?: number;
  readonly offline?: boolean;
  readonly fetchFn?: FetchLike;
  readonly ffmpegBin?: string;
  readonly ffmpegRunner?: (args: readonly string[]) => Promise<void>;
  readonly maxCandidatesToTry?: number;
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isSafeMp3PmUrl(rawUrl: string, allowCustomOrigin?: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (allowCustomOrigin) {
      const custom = new URL(allowCustomOrigin);
      if (parsed.origin === custom.origin) return true;
    }
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'mp3.pm' || host.endsWith('.mp3.pm');
  } catch {
    return false;
  }
}

export function buildMp3PmSearchUrl(query: string, baseUrl = DEFAULT_MP3PM_ORIGIN): string {
  const cleanOrigin = baseUrl.replace(/\/+$/, '');
  const tokens = String(query || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2)
    .slice(0, 3);
  if (tokens.length === 0) return `${cleanOrigin}/top/instrumental/`;
  const slug = tokens.map((t) => encodeURIComponent(t)).join('+');
  return `${cleanOrigin}/s/f/${slug}/`;
}

function parseDurationSec(timeText: string): number {
  const match = /^(\d{1,3}):(\d{2})$/.exec(timeText.trim());
  if (!match) return 0;
  return Number(match[1]) * 60 + Number(match[2]);
}

function scoreTrackCandidate(
  artist: string,
  title: string,
  durationSec: number,
  queryTokens: readonly string[],
  role: Mp3PmAudioRole
): number {
  const text = `${artist} ${title}`.toLowerCase();
  let score = 0;
  for (const tok of queryTokens) {
    if (tok.length >= 3 && text.includes(tok)) score += 3;
  }
  if (role === 'sfx') {
    if (/\b(sfx|sound effect|sound effects|foley|hollywood edge|nature|stream|splash|river|water|footstep|rain|wind|ambient)\b/i.test(text)) {
      score += 8;
    }
    if (durationSec > 0 && durationSec <= 90) score += 4;
    if (durationSec > 240) score -= 4;
    if (/\b(remix|karaoke|feat\.|live|album)\b/i.test(text)) score -= 5;
  } else {
    if (/\b(instrumental|ambient|acoustic|piano|orchestral|soundtrack|score|ost|calm|relax|cinematic|anime)\b/i.test(text)) {
      score += 7;
    }
    if (durationSec >= 25 && durationSec <= 480) score += 3;
    if (/\b(karaoke|acapella|ringtone|sfx|sound effect)\b/i.test(text)) score -= 6;
  }
  return score;
}

export function parseMp3PmSearchHtml(
  html: string,
  query = '',
  role: Mp3PmAudioRole = 'bgm',
  allowCustomOrigin?: string
): Mp3PmTrackCandidate[] {
  const queryTokens = query.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
  const out: Mp3PmTrackCandidate[] = [];
  const itemRe = /<li\b[^>]*class\s*=\s*["'][^"']*cplayer-sound-item[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(html)) !== null) {
    const fullTag = m[0];
    const body = m[1] || '';
    const soundId = (/data-sound-id\s*=\s*["']([^"']+)["']/i.exec(fullTag)?.[1] || '').trim();
    const rawStream = decodeHtmlEntities(/data-sound-url\s*=\s*["']([^"']+)["']/i.exec(fullTag)?.[1] || '');
    const rawDl = decodeHtmlEntities(/data-download-url\s*=\s*["']([^"']+)["']/i.exec(fullTag)?.[1] || '');
    const streamUrl = rawStream && isSafeMp3PmUrl(rawStream, allowCustomOrigin) ? rawStream : '';
    const downloadUrl = rawDl && isSafeMp3PmUrl(rawDl, allowCustomOrigin) ? rawDl : streamUrl;
    if (!streamUrl && !downloadUrl) continue;

    const artist = decodeHtmlEntities(/class\s*=\s*["'][^"']*cplayer-data-sound-author[^"']*["'][^>]*>([\s\S]*?)<\//i.exec(body)?.[1] || '');
    const title = decodeHtmlEntities(/class\s*=\s*["'][^"']*cplayer-data-sound-title[^"']*["'][^>]*>([\s\S]*?)<\//i.exec(body)?.[1] || '');
    const timeText = decodeHtmlEntities(/class\s*=\s*["'][^"']*cplayer-data-sound-time[^"']*["'][^>]*>([\s\S]*?)<\//i.exec(body)?.[1] || '');
    const durationSec = parseDurationSec(timeText);
    const score = scoreTrackCandidate(artist, title, durationSec, queryTokens, role);
    out.push({ soundId: soundId || `track_${out.length}`, artist, title, durationSec, streamUrl: streamUrl || downloadUrl, downloadUrl, score });
  }
  return out.sort((a, b) => b.score - a.score);
}

function isLikelyAudioPayload(bytes: Buffer, contentType: string | null): boolean {
  if (!bytes || bytes.length < 44) return false;
  const headText = bytes.subarray(0, 64).toString('utf8').trimStart().toLowerCase();
  if (headText.startsWith('<!doctype') || headText.startsWith('<html') || headText.startsWith('{')) return false;
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WAVE') return true;
  if (bytes.length >= 256) {
    if (bytes.subarray(0, 3).toString('ascii') === 'ID3') return true;
    if (bytes.subarray(0, 4).toString('ascii') === 'OggS' || bytes.subarray(0, 4).toString('ascii') === 'fLaC') return true;
    if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return true;
    if (contentType && /^audio\//i.test(contentType.trim())) return true;
  }
  return false;
}

function buildQueryFallbacks(query: string, role: Mp3PmAudioRole): string[] {
  const words = query.toLowerCase().replace(/[^a-z0-9\s]+/g, ' ').trim().split(/\s+/).filter((w) => w.length >= 3);
  const queries: string[] = [];
  if (words.length >= 2) queries.push(`${words[0]} ${words[1]}`);
  if (words.length >= 1) queries.push(words[0]);
  if (role === 'bgm') {
    queries.push('calm instrumental', 'acoustic ambient', 'anime piano');
  } else {
    if (/\b(river|water|splash|duck|swim|stream|rain)\b/i.test(query)) queries.push('water splash', 'river');
    if (/\b(walk|step|foot|run|path)\b/i.test(query)) queries.push('footsteps', 'walking');
    queries.push('nature ambient');
  }
  return [...new Set(queries)].slice(0, 4);
}

interface CacheIndexEntry {
  readonly wavPath: string;
  readonly title: string;
  readonly artist: string;
  readonly soundId: string;
  readonly sourceUrl: string;
  readonly durationSec: number;
  readonly queryUsed: string;
  readonly savedAt: number;
}

/** Attach the recorded licence state and attribution to a stem on every return path. */
function withLicenceMetadata(entry: CacheIndexEntry, cached: boolean): Mp3PmFetchedAudio {
  return {
    ...entry,
    cached,
    licence: MP3PM_LICENCE_STATUS,
    attribution: `${entry.title} by ${entry.artist} via ${entry.sourceUrl}`
  };
}

function readCacheIndex(indexPath: string): Record<string, CacheIndexEntry> {
  try {
    if (!fs.existsSync(indexPath)) return {};
    return JSON.parse(fs.readFileSync(indexPath, 'utf8')) as Record<string, CacheIndexEntry>;
  } catch {
    return {};
  }
}

async function fetchMp3PmResponse(
  fetchFn: FetchLike,
  url: string,
  baseUrl: string,
  timeoutMs: number,
  allowOrigin?: string
): Promise<Awaited<ReturnType<FetchLike>> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const callFetch = fetchFn as (input: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => ReturnType<FetchLike>;
    const res = await callFetch(url, {
      signal: controller.signal,
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; KonohaYamanaka/2.2)', referer: `${baseUrl}/` }
    });
    if (!res || !res.ok) return null;
    const finalUrl = (res as { url?: unknown }).url;
    if (typeof finalUrl === 'string' && finalUrl && !isSafeMp3PmUrl(finalUrl, allowOrigin)) return null;
    return res;
  } finally {
    clearTimeout(timer);
  }
}

async function tryCacheMp3PmCandidate(
  cand: Mp3PmTrackCandidate,
  query: string,
  allowOrigin: string | undefined,
  baseUrl: string,
  indexDir: string,
  options: Mp3PmSearchOptions,
  timeoutMs: number,
  deadlineAt: number,
  fetchFn: FetchLike
): Promise<CacheIndexEntry & { cached: boolean } | null> {
  const remDlMs = deadlineAt - Date.now();
  const mediaUrl = cand.streamUrl || cand.downloadUrl;
  if (remDlMs < 250 || !mediaUrl || !isSafeMp3PmUrl(mediaUrl, allowOrigin)) return null;
  const dlRes = await fetchMp3PmResponse(fetchFn, mediaUrl, baseUrl, Math.min(timeoutMs, remDlMs), allowOrigin);
  if (!dlRes) return null;
  const payloadBytes = Buffer.from(await dlRes.arrayBuffer());
  const ct = dlRes.headers?.get?.('content-type') ?? null;
  if (!isLikelyAudioPayload(payloadBytes, ct)) return null;

  fs.mkdirSync(indexDir, { recursive: true });
  const rawMediaPath = path.join(indexDir, `${cand.soundId.replace(/[^a-zA-Z0-9_-]/g, '_')}.bin`);
  fs.writeFileSync(rawMediaPath, payloadBytes);
  try {
    const cachedWav = await cacheAndNormalizeAudio(rawMediaPath, {
      cacheDir: options.cacheDir,
      ffmpegBin: options.ffmpegBin,
      ffmpegRunner: options.ffmpegRunner
    });
    const entry: CacheIndexEntry = {
      wavPath: cachedWav.filePath,
      title: cand.title || query,
      artist: cand.artist || 'mp3.pm',
      soundId: cand.soundId,
      sourceUrl: mediaUrl,
      durationSec: cand.durationSec,
      queryUsed: query,
      savedAt: Date.now()
    };
    return { ...entry, cached: cachedWav.cached };
  } finally {
    try { if (fs.existsSync(rawMediaPath)) fs.unlinkSync(rawMediaPath); } catch { /* cleanup */ }
  }
}

async function tryQueryForMp3Pm(params: {
  q: string;
  role: Mp3PmAudioRole;
  allowOrigin?: string;
  baseUrl: string;
  indexDir: string;
  indexPath: string;
  index: Record<string, CacheIndexEntry>;
  cacheKey: string;
  options: Mp3PmSearchOptions;
  timeoutMs: number;
  deadlineAt: number;
  maxTry: number;
  fetchFn: FetchLike;
}): Promise<Mp3PmFetchedAudio | null> {
  const remSearchMs = params.deadlineAt - Date.now();
  const searchUrl = buildMp3PmSearchUrl(params.q, params.baseUrl);
  if (remSearchMs < 250 || !isSafeMp3PmUrl(searchUrl, params.allowOrigin)) return null;

  const searchRes = await fetchMp3PmResponse(
    params.fetchFn,
    searchUrl,
    params.baseUrl,
    Math.min(params.timeoutMs, remSearchMs),
    params.allowOrigin
  );
  if (!searchRes) return null;

  const html = Buffer.from(await searchRes.arrayBuffer()).toString('utf8');
  const candidates = parseMp3PmSearchHtml(html, params.q, params.role, params.allowOrigin).slice(0, params.maxTry);
  for (const cand of candidates) {
    try {
      const cachedResult = await tryCacheMp3PmCandidate(
        cand,
        params.q,
        params.allowOrigin,
        params.baseUrl,
        params.indexDir,
        params.options,
        params.timeoutMs,
        params.deadlineAt,
        params.fetchFn
      );
      if (!cachedResult) continue;
      const { cached, ...entry } = cachedResult;
      params.index[params.cacheKey] = entry;
      fs.writeFileSync(params.indexPath, JSON.stringify(params.index, null, 2), 'utf8');
      return withLicenceMetadata(entry, cached);
    } catch (dlErr) {
      swallow(dlErr, 'mp3pm_audio_fetcher#downloadCandidate');
    }
  }
  return null;
}

export async function fetchAndCacheMp3PmAudio(options: Mp3PmSearchOptions): Promise<Mp3PmFetchedAudio | null> {
  const role: Mp3PmAudioRole = options.role === 'sfx' ? 'sfx' : 'bgm';
  const indexDir = path.join(resolveAssetCacheRoot(options.cacheDir), 'mp3pm');
  const indexPath = path.join(indexDir, 'index.json');
  const cleanQuery = String(options.query || '').trim().toLowerCase() || (role === 'bgm' ? 'calm ambient' : 'water splash');
  const cacheKey = `${role}:${cleanQuery}`;
  const index = readCacheIndex(indexPath);
  const existing = index[cacheKey];
  if (existing && Date.now() - existing.savedAt < CACHE_TTL_MS && fs.existsSync(existing.wavPath)) {
    return withLicenceMetadata(existing, true);
  }
  if (options.offline || process.env.KONOHA_OFFLINE === '1') return null;

  const fetchFn = options.fetchFn || (globalThis.fetch as FetchLike | undefined);
  if (typeof fetchFn !== 'function') return null;
  const baseUrl = (options.baseUrl || DEFAULT_MP3PM_ORIGIN).replace(/\/+$/, '');
  const allowOrigin = options.baseUrl ? baseUrl : undefined;
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const totalBudgetMs = Number(options.totalBudgetMs) > 0 ? Number(options.totalBudgetMs) : Math.min(12000, Math.max(timeoutMs * 2, 6000));
  const deadlineAt = Date.now() + totalBudgetMs;
  const maxTry = Math.max(1, Math.min(6, options.maxCandidatesToTry || 3));

  for (const q of buildQueryFallbacks(cleanQuery, role)) {
    try {
      const hit = await tryQueryForMp3Pm({
        q, role, allowOrigin, baseUrl, indexDir, indexPath, index, cacheKey, options, timeoutMs, deadlineAt, maxTry, fetchFn
      });
      if (hit) return hit;
    } catch (searchErr) {
      swallow(searchErr, 'mp3pm_audio_fetcher#searchQuery');
    }
  }
  return null;
}

export async function resolveEpisodeMp3PmStems(params: {
  prompt?: string;
  biome?: string;
  sceneType?: string;
  shots?: ReadonlyArray<{ description?: string; actionBeat?: string; name?: string }>;
  cacheDir?: string;
  offline?: boolean;
  fetchFn?: FetchLike;
  ffmpegBin?: string;
  timeoutMs?: number;
  totalBudgetMs?: number;
  baseUrl?: string;
}): Promise<{
  bgmWavPath?: string;
  sfxWavPath?: string;
  sources: Mp3PmFetchedAudio[];
}> {
  const contextText = [
    params.prompt || '',
    params.biome || '',
    params.sceneType || '',
    ...(params.shots || []).slice(0, 6).map((s) => `${s.name || ''} ${s.description || ''} ${s.actionBeat || ''}`)
  ].join(' ').toLowerCase();

  const bgmQuery = /\b(combat|action|battle|chase|fight)\b/i.test(contextText)
    ? 'epic action instrumental'
    : /\b(rain|midnight|sad|drama|tower)\b/i.test(contextText)
      ? 'piano emotional ambient'
      : /\b(river|water|afternoon|sunset|duck|forest|village|meadow)\b/i.test(contextText)
        ? 'river ambient'
        : 'calm acoustic instrumental';

  const sfxQuery = /\b(river|water|stream|pond|duck|swim|paddle|splash)\b/i.test(contextText)
    ? 'water splash'
    : /\b(rain|storm)\b/i.test(contextText)
      ? 'rain storm'
      : /\b(walk|step|foot|stroll|go home)\b/i.test(contextText)
        ? 'footsteps'
        : 'forest birds';

  const [bgm, sfx] = await Promise.all([
    fetchAndCacheMp3PmAudio({
      query: bgmQuery,
      role: 'bgm',
      cacheDir: params.cacheDir,
      offline: params.offline,
      fetchFn: params.fetchFn,
      ffmpegBin: params.ffmpegBin,
      timeoutMs: params.timeoutMs,
      totalBudgetMs: params.totalBudgetMs,
      baseUrl: params.baseUrl
    }).catch((err) => { swallow(err, 'mp3pm_audio_fetcher#resolveBgm'); return null; }),
    fetchAndCacheMp3PmAudio({
      query: sfxQuery,
      role: 'sfx',
      cacheDir: params.cacheDir,
      offline: params.offline,
      fetchFn: params.fetchFn,
      ffmpegBin: params.ffmpegBin,
      timeoutMs: params.timeoutMs,
      totalBudgetMs: params.totalBudgetMs,
      baseUrl: params.baseUrl
    }).catch((err) => { swallow(err, 'mp3pm_audio_fetcher#resolveSfx'); return null; })
  ]);

  const sources: Mp3PmFetchedAudio[] = [];
  if (bgm) sources.push(bgm);
  if (sfx) sources.push(sfx);
  return {
    ...(bgm ? { bgmWavPath: bgm.wavPath } : {}),
    ...(sfx ? { sfxWavPath: sfx.wavPath } : {}),
    sources
  };
}
