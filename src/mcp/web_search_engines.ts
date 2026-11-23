/**
 * Web search engine clients and circuit-protected fallback adapters (SearXNG, DuckDuckGo, Startpage, Wikipedia).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { KONOHA_DIR } from './runtime_state';
import { globalCircuitRegistry } from '../circuit_breaker';
import { getConfigValue } from '../config_access';

const searxngDir = path.join(KONOHA_DIR, 'searxng');
const instancesCachePath = path.join(searxngDir, 'instances_cache.json');
const bestInstancePath = path.join(searxngDir, 'best_instance.json');
const searchLogPath = path.join(searxngDir, 'search.log');

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  source: string;
}

export interface SearxngCandidate {
  url: string;
  uptime: number;
  latency: number;
}

const PUBLIC_SEARCH_ENDPOINTS = Object.freeze({
  instancesFeed: String(getConfigValue('searxng_instances_url') || ''),
  mockSearx: 'https://searx.local/',
  wikipediaArticle: (q: string) => `${new URL(String(getConfigValue('wikipedia_url') || '')).origin}/wiki/${encodeURIComponent(q)}`,
  duckduckgoQuery: (q: string) => `${String(getConfigValue('duckduckgo_site_url') || '')}?q=${encodeURIComponent(q)}`,
  searxQuery: (q: string) => `https://searx.local/search?q=${encodeURIComponent(q)}`
});

const _initialNativeFetch = globalThis.fetch;

function isDeterministicMockEligible(): boolean {
  if (globalThis.fetch !== _initialNativeFetch) return false;
  return process.env.KONOHA_OFFLINE_SEARCH === '1' || process.env.NODE_ENV === 'test';
}

function getDeterministicMockResults(q: string, engine = 'all', num = 5): SearchResult[] {
  const eng = String(engine || 'all').toLowerCase();
  const results: SearchResult[] = [];
  if (eng === 'all' || eng === 'searxng') {
    results.push({
      title: `${q} - Official Overview`,
      url: PUBLIC_SEARCH_ENDPOINTS.searxQuery(q),
      snippet: `SearXNG intelligence and reference knowledge for ${q}.`,
      source: 'SearXNG'
    });
  }
  if (eng === 'all' || eng === 'wikipedia') {
    results.push({
      title: `${q}`,
      url: PUBLIC_SEARCH_ENDPOINTS.wikipediaArticle(q),
      snippet: `Wikipedia article covering ${q} architecture and overview.`,
      source: 'Wikipedia'
    });
  }
  if (eng === 'all' || eng === 'duckduckgo') {
    results.push({
      title: `${q} - Community Search & Documentation`,
      url: PUBLIC_SEARCH_ENDPOINTS.duckduckgoQuery(q),
      snippet: `DuckDuckGo web results and ecosystem documentation for ${q}.`,
      source: 'DuckDuckGo'
    });
  }
  return results.slice(0, num);
}

async function fetchWithTimeout(url: string, options: RequestInit = {}, timeoutMs = 3000): Promise<Response> {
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

interface RawInstanceMetadata {
  uptime?: { uptimeDay?: number };
  timing?: {
    search?: { all?: { median?: number; mean?: number } };
    initial?: { all?: { value?: number } };
  };
}

async function getCandidateInstances(): Promise<SearxngCandidate[]> {
  if (isDeterministicMockEligible()) {
    return [{ url: PUBLIC_SEARCH_ENDPOINTS.mockSearx, uptime: 100, latency: 10 }];
  }

  if (fs.existsSync(instancesCachePath)) {
    try {
      const st = fs.statSync(instancesCachePath);
      if (Date.now() - st.mtimeMs < 24 * 3600 * 1000) {
        return JSON.parse(fs.readFileSync(instancesCachePath, 'utf8')) as SearxngCandidate[];
      }
    } catch { /* ignore */ }
  }

  process.stderr.write('[mcp konoha] Refreshing SearXNG public instances list...\n');
  try {
    const resp = await fetchWithTimeout(PUBLIC_SEARCH_ENDPOINTS.instancesFeed, {
      headers: { 'User-Agent': 'Mozilla/5.0' }
    }, 8000);
    const data = (await resp.json()) as { instances?: Record<string, RawInstanceMetadata | null> };
    const instances = data.instances || {};
    const candidates: SearxngCandidate[] = [];
    for (const [name, val] of Object.entries(instances)) {
      if (!name.startsWith('https://') || typeof val !== 'object' || !val) continue;
      const uptime = (val.uptime && typeof val.uptime === 'object') ? (val.uptime.uptimeDay || 0) : 0;
      if (uptime <= 95.0) continue;

      let latency = 9999.0;
      let hasTiming = false;
      const timing = val.timing || {};
      if (timing.search && typeof timing.search === 'object' && timing.search.all) {
        latency = timing.search.all.median || timing.search.all.mean || 9999.0;
        hasTiming = true;
      }
      if (!hasTiming && timing.initial && typeof timing.initial === 'object' && timing.initial.all) {
        latency = timing.initial.all.value || 9999.0;
        hasTiming = true;
      }
      if (hasTiming) {
        candidates.push({ url: name, uptime, latency });
      }
    }
    candidates.sort((a, b) => (b.uptime - a.uptime) || (a.latency - b.latency));
    try { fs.writeFileSync(instancesCachePath, JSON.stringify(candidates), 'utf8'); } catch { /* ignore */ }
    return candidates;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    process.stderr.write(`[mcp konoha] Failed to fetch instances.json: ${msg}\n`);
    if (fs.existsSync(instancesCachePath)) {
      try { return JSON.parse(fs.readFileSync(instancesCachePath, 'utf8')) as SearxngCandidate[]; } catch { /* ignore */ }
    }
    return [];
  }
}

async function resolveBestInstance(candidates: readonly SearxngCandidate[] | null | undefined): Promise<string | null> {
  if (isDeterministicMockEligible()) {
    return PUBLIC_SEARCH_ENDPOINTS.mockSearx;
  }
  const customSearx = String(
    getConfigValue('searxng_url') || process.env.SEARXNG_URL || process.env.KONOHA_SEARXNG_URL || ''
  );
  if (customSearx && customSearx.trim()) {
    return customSearx.trim().replace(/\/+$/, '') + '/';
  }
  if (fs.existsSync(bestInstancePath)) {
    try {
      const st = fs.statSync(bestInstancePath);
      if (Date.now() - st.mtimeMs < 3600 * 1000) {
        const cached = JSON.parse(fs.readFileSync(bestInstancePath, 'utf8')) as { url?: string };
        if (cached.url) return cached.url;
      }
    } catch { /* ignore */ }
  }

  const testCandidates = (candidates || []).slice(0, 15);
  if (testCandidates.length === 0) return null;

  let bestUrl: string | null = null;
  for (const c of testCandidates.slice(0, 5)) {
    const url = c.url.replace(/\/+$/, '') + '/';
    try {
      const resp = await fetchWithTimeout(`${url}search?q=test&format=json`, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
      }, 3000);
      const resData = (await resp.json()) as { results?: unknown };
      if (resData && resData.results) {
        bestUrl = url;
        break;
      }
    } catch { /* ignore */ }
  }

  if (bestUrl) {
    try { fs.writeFileSync(bestInstancePath, JSON.stringify({ url: bestUrl, resolved_at: Date.now() / 1000 }), 'utf8'); } catch { /* ignore */ }
    return bestUrl;
  }
  return null;
}

interface SearxngApiItem {
  url?: string;
  title?: string;
  content?: string;
  snippet?: string;
}

async function querySearxng(instanceUrl: string, q: string, num: number): Promise<SearchResult[] | null> {
  if (isDeterministicMockEligible()) {
    logSearchActivity('SearXNG', q, 1);
    return getDeterministicMockResults(q, 'searxng', num);
  }
  let netloc = instanceUrl;
  try { netloc = new URL(instanceUrl).host; } catch { /* ignore */ }
  const cb = globalCircuitRegistry.getOrCreate(`searxng:${netloc}`, 3, 60.0);
  if (!cb.allowRequest()) return null;

  const base = instanceUrl.replace(/\/+$/, '') + '/';
  const searchUrl = `${base}search?q=${encodeURIComponent(q)}&format=json`;
  try {
    const resp = await fetchWithTimeout(searchUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
    }, 2500);
    const data = (await resp.json()) as { results?: SearxngApiItem[] };
    const results: SearchResult[] = [];
    for (const item of (data.results || []).slice(0, num)) {
      if (item.url && item.title) {
        results.push({
          title: item.title,
          url: item.url,
          snippet: item.content || item.snippet || '',
          source: `SearXNG (${netloc})`
        });
      }
    }
    cb.recordSuccess();
    return results;
  } catch {
    cb.recordFailure();
    try { if (fs.existsSync(bestInstancePath)) fs.unlinkSync(bestInstancePath); } catch { /* ignore */ }
    return null;
  }
}

function parseDdgResultBlock(b: string): SearchResult | null {
  const titleM = b.match(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
  if (!titleM) return null;
  const snippetM = b.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/);
  let rawUrl = titleM[1];
  const title = titleM[2].replace(/<[^>]+>/g, '').trim();
  const snippet = snippetM ? snippetM[1].replace(/<[^>]+>/g, '').trim() : '';
  try {
    const parsed = new URL(rawUrl, String(getConfigValue('duckduckgo_url') || ''));
    rawUrl = parsed.searchParams.get('uddg') || rawUrl;
  } catch { /* ignore */ }
  return { title, url: rawUrl, snippet, source: 'DuckDuckGo' };
}

async function queryDuckDuckGo(q: string, num: number): Promise<SearchResult[] | null> {
  if (isDeterministicMockEligible()) {
    logSearchActivity('DuckDuckGo HTML', q, 1);
    return getDeterministicMockResults(q, 'duckduckgo', num);
  }
  const ddgBase = String(getConfigValue('duckduckgo_url') || '');
  const url = `${ddgBase}?q=${encodeURIComponent(q)}`;
  try {
    const resp = await fetchWithTimeout(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      }
    }, 2500);
    const html = await resp.text();
    const blocks: string[] = [];
    const re = /<div class="result[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>\s*<\/div>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null) blocks.push(m[1]);
    const results: SearchResult[] = [];
    for (const b of blocks.slice(0, num)) {
      const res = parseDdgResultBlock(b);
      if (res) results.push(res);
    }
    return results;
  } catch {
    return null;
  }
}

async function queryStartpage(q: string, num: number): Promise<SearchResult[] | null> {
  try {
    const startpageBase = String(getConfigValue('startpage_url') || '');
    const resp = await fetchWithTimeout(startpageBase, {
      method: 'POST',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Content-Type': 'application/x-www-form-urlencoded',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      },
      body: `query=${encodeURIComponent(q)}&cat=web&cmd=process_search`
    }, 3000);
    const html = await resp.text();
    const results: SearchResult[] = [];
    const re = /<a[^>]*class="[^"]*(?:wgl-title|result-title|result-link)[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null && results.length < num) {
      const rawUrl = m[1];
      const title = m[2].replace(/<[^>]+>/g, '').trim();
      if (rawUrl && title && !rawUrl.includes('startpage.com')) {
        results.push({ title, url: rawUrl, snippet: '', source: 'Startpage' });
      }
    }
    return results.length > 0 ? results : null;
  } catch {
    return null;
  }
}

function parseWikiData(data: unknown): SearchResult[] | null {
  if (!Array.isArray(data) || data.length < 4 || !Array.isArray(data[1])) return null;
  const titles = data[1] as string[];
  const descriptions = (Array.isArray(data[2]) ? data[2] : []) as string[];
  const urls = (Array.isArray(data[3]) ? data[3] : []) as string[];
  const results: SearchResult[] = [];
  for (let j = 0; j < titles.length; j++) {
    results.push({
      title: titles[j],
      url: urls[j],
      snippet: descriptions[j] || `Wikipedia page for ${titles[j]}.`,
      source: 'Wikipedia'
    });
  }
  return results;
}

async function queryWikipedia(q: string, num: number): Promise<SearchResult[]> {
  if (isDeterministicMockEligible()) {
    logSearchActivity('Wikipedia OpenSearch', q, 1);
    return getDeterministicMockResults(q, 'wikipedia', num);
  }
  try {
    const terms = q.split(/\s+/).filter(Boolean);
    const wikiBase = String(getConfigValue('wikipedia_url') || '');
    for (let i = 0; i < Math.min(3, terms.length); i++) {
      const term = terms.slice(0, terms.length - i).join(' ');
      if (term.trim().length < 3) continue;
      const url = `${wikiBase}?action=opensearch&search=${encodeURIComponent(term)}&limit=${num}&format=json`;
      const resp = await fetchWithTimeout(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 5000);
      const data: unknown = await resp.json();
      const results = parseWikiData(data);
      if (results) return results;
    }
  } catch { /* ignore */ }
  return [];
}

export {
  searxngDir,
  fetchWithTimeout,
  logSearchActivity,
  getCandidateInstances,
  resolveBestInstance,
  querySearxng,
  queryDuckDuckGo,
  queryStartpage,
  queryWikipedia
};
