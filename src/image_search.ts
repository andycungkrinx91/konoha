/**
 * Independent Image Search (DuckDuckGo Images).
 *
 * Queries the DuckDuckGo Images page in the owner-mandated format:
 *   https://duckduckgo.com/?q=<query>&iar=images&iaf=license%3AShare&t=h_
 * The `iaf=license:Share` filter is part of the format and must not be altered.
 */

'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import urlCanonical = require('@konoha/primitives');
import { KONOHA_DIR } from './runtime_state';
import { getConfigValue } from '@konoha/kernel';

type ImageResult = {
  title: string;
  image_url: string;
  thumbnail_url: string;
  source_page: string;
  source: string;
};

const _initialNativeFetch = globalThis.fetch;
const searxngDir = path.join(KONOHA_DIR, 'searxng');
const searchLogPath = path.join(searxngDir, 'search.log');

async function fetchWithTimeout(url: string, options: RequestInit = {}, timeoutMs = 5000): Promise<Response> {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    clearTimeout(id);
    return response;
  } catch (err) {
    clearTimeout(id);
    throw err;
  }
}

function logSearchActivity(source: string, q: string, count: number): void {
  try {
    fs.mkdirSync(searxngDir, { recursive: true });
    const ts = new Date().toISOString().replace(/T/, ' ').replace(/\..+/, '');
    fs.appendFileSync(searchLogPath, `[${ts}] SOURCE: ${source} | QUERY: ${q} | COUNT: ${count}\n`, 'utf8');
  } catch { /* ignore */ }
}

function isDeterministicMockEligible(): boolean {
  if (globalThis.fetch !== _initialNativeFetch) return false;
  return process.env.KONOHA_OFFLINE_SEARCH === '1' || process.env.NODE_ENV === 'test';
}

function imagesBaseUrl(): string {
  return String(getConfigValue('duckduckgo_images_url') || 'https://duckduckgo.com');
}

/** Query URL in the mandated format. Spaces become `+` to match the owner's example. */
function buildImagesUrl(query: string): string {
  const q = encodeURIComponent(query).replace(/%20/g, '+');
  return `${imagesBaseUrl()}/?q=${q}&iar=images&iaf=license%3AShare&t=h_`;
}

/** vqd token embedded in the images page shell; required by the i.js results endpoint. */
function extractVqd(html: string): string | null {
  const m = html.match(/vqd=([\d-]+)&?/) || html.match(/vqd=['"]([\d-]+)['"]/);
  return m ? m[1] : null;
}

/** i.js JSON endpoint derived from the same query; filter params stay identical. */
function buildResultsUrl(query: string, vqd: string): string {
  const q = encodeURIComponent(query).replace(/%20/g, '+');
  return `${imagesBaseUrl()}/i.js?l=us-en&o=json&q=${q}&vqd=${vqd}&f=,,,&iaf=license%3AShare&p=1`;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]+>/g, '')).trim();
}

interface IjsImage {
  title?: string;
  image?: string;
  thumbnail?: string;
  url?: string;
  width?: number;
  height?: number;
}

function parseIjsResults(payload: string, num: number): ImageResult[] {
  let data: IjsImage[] | null = null;
  try {
    const parsed = JSON.parse(payload);
    if (Array.isArray(parsed)) data = parsed as IjsImage[];
    else if (parsed && Array.isArray((parsed as Record<string, unknown>).results)) {
      data = (parsed as { results: IjsImage[] }).results;
    }
  } catch { /* fall through to empty */ }
  const results: ImageResult[] = [];
  const seen = new Set<string>();
  for (const entry of data || []) {
    const image = String(entry.image || '').trim();
    if (!image || seen.has(image)) continue;
    seen.add(image);
    results.push({
      title: String(entry.title || '').trim().slice(0, 160),
      image_url: image,
      thumbnail_url: String(entry.thumbnail || '').trim(),
      source_page: String(entry.url || '').trim(),
      source: 'DuckDuckGo Images'
    });
    if (results.length >= num) break;
  }
  return results;
}

function parseImageTiles(html: string, num: number): ImageResult[] {
  const results: ImageResult[] = [];
  const seen = new Set<string>();
  const tileRe =
    /<div[^>]*class="[^"]*tile--img[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>\s*<\/div>/g;
  let m: RegExpExecArray | null;
  while ((m = tileRe.exec(html)) !== null && results.length < num) {
    const block = m[1];
    const imgM = block.match(/<img[^>]+src="([^"]+)"[^>]*class="[^"]*tile--img__image[^"]*"/)
      || block.match(/class="[^"]*tile--img__image[^"]*"[^>]*src="([^"]+)"/);
    const titleM = block.match(/class="tile--img__title[^"]*"[^>]*>([^<]*)/);
    if (!imgM) continue;
    const thumb = decodeEntities(imgM[1]);
    const full = thumb;
    const key = urlCanonical.canonicalizeUrl(full) || full;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    results.push({
      title: stripTags(titleM ? titleM[1] : ''),
      image_url: full,
      thumbnail_url: thumb,
      source_page: '',
      source: 'DuckDuckGo Images'
    });
  }
  return results;
}

function rankScore(r: ImageResult): number {
  let score = 0;
  if (r.title) score += 2;
  if (/external-content\.duckduckgo\.com/.test(r.image_url)) score += 1;
  return score;
}

async function runImageSearch(
  query: string,
  numResults = 5,
  _agentName: string | null = null
): Promise<string> {
  if (!query || !query.trim()) {
    return JSON.stringify({ status: 'error', message: 'Query is required.' });
  }
  const num = Math.min(Math.max(Number(numResults) || 5, 1), 50);

  if (isDeterministicMockEligible()) {
    const q = query.trim();
    const mock: ImageResult[] = Array.from({ length: Math.min(num, 3) }, (_, i) => ({
      title: `${q} reference image ${i + 1}`,
      image_url: `https://example.com/images/${encodeURIComponent(q)}/${i + 1}.jpg`,
      thumbnail_url: `https://example.com/images/${encodeURIComponent(q)}/${i + 1}_thumb.jpg`,
      source_page: `https://example.com/ref?q=${encodeURIComponent(q)}`,
      source: 'DuckDuckGo Images'
    }));
    return JSON.stringify({
      status: 'success',
      query,
      results_count: mock.length,
      results: mock
    });
  }

  const url = buildImagesUrl(query.trim());
  let results: ImageResult[] = [];
  try {
    const headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
    };
    const resp = await fetchWithTimeout(url, { headers }, 5000);
    const html = await resp.text();
    results = parseImageTiles(html, num);
    if (results.length === 0) {
      const vqd = extractVqd(html);
      if (vqd) {
        const resultsResp = await fetchWithTimeout(buildResultsUrl(query.trim(), vqd), { headers }, 5000);
        results = parseIjsResults(await resultsResp.text(), num);
      }
    }
    logSearchActivity('DuckDuckGo Images', query, results.length);
  } catch (err) {
    return JSON.stringify({
      status: 'error',
      message: `Image search failed: ${err && (err as Error).message ? (err as Error).message : String(err)}`
    });
  }

  results.sort((a, b) => rankScore(b) - rankScore(a));
  return JSON.stringify({
    status: 'success',
    query,
    results_count: results.length,
    results: results.slice(0, num)
  });
}

export = {
  buildImagesUrl,
  buildResultsUrl,
  extractVqd,
  parseImageTiles,
  parseIjsResults,
  runImageSearch
};
