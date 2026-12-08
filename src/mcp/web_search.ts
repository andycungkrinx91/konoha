/**
 * Konoha MCP Subsystem - Web Search
 */

'use strict';

import fs = require('fs');
import clientDetection = require('./client_detection');
import skills = require('./skills');
import urlCanonical = require('@konoha/primitives');
import kernelMod = require('@konoha/kernel');
import webSearchEngines = require('./web_search_engines');

const MAX_SNIPPET_CHARS = 400;
const MAX_WEB_SEARCH_DEFAULT_RESULTS = 15;
const MAX_WEB_SEARCH_HARD_RESULTS = 25;
const MAX_WEB_SEARCH_RESPONSE_CHARS = 16384;

type SearchResult = webSearchEngines.SearchResult;

interface WebSearchOptions {
  excludeUrls?: unknown[];
  engine?: string;
  blended?: boolean;
}

const authorityDomains: readonly string[] = [
  'github.com', 'stackoverflow.com', 'docs.google.com', 'developer.mozilla.org',
  'learn.microsoft.com', 'docs.python.org', 'nodejs.org', 'npmjs.com',
  'vercel.com', 'nextjs.org', 'svelte.dev', 'tailwindcss.com',
  'kubernetes.io', 'terraform.io', 'aws.amazon.com', 'cloud.google.com',
  'wikipedia.org', 'en.wikipedia.org'
];

function rankScore(r: SearchResult): number {
  let score = 0;
  const u = (r.url || '').toLowerCase();
  for (const ad of authorityDomains) {
    if (u.includes(ad)) { score += 10; break; }
  }
  if (r.snippet) score += Math.min(Math.floor(r.snippet.length / 50), 5);
  return score;
}

async function _querySpecificEngine(engine: string, q: string, numResults: number): Promise<SearchResult[] | null> {
  if (engine === 'wikipedia') {
    const wiki = await webSearchEngines.queryWikipedia(q, numResults);
    if (wiki?.length > 0) webSearchEngines.logSearchActivity('Wikipedia OpenSearch', q, wiki.length);
    return wiki || [];
  }
  if (engine === 'duckduckgo') {
    const ddg = await webSearchEngines.queryDuckDuckGo(q, numResults);
    if (ddg && ddg.length > 0) webSearchEngines.logSearchActivity('DuckDuckGo HTML', q, ddg.length);
    return ddg || [];
  }
  if (engine === 'searxng') {
    const candidates = await webSearchEngines.getCandidateInstances();
    const bestInstance = await webSearchEngines.resolveBestInstance(candidates);
    if (!bestInstance) return [];
    const sx = await webSearchEngines.querySearxng(bestInstance, q, numResults);
    if (sx && sx.length > 0) webSearchEngines.logSearchActivity('SearXNG', q, sx.length);
    return sx || [];
  }
  if (engine === 'startpage') {
    const sp = await webSearchEngines.queryStartpage(q, numResults);
    if (sp && sp.length > 0) webSearchEngines.logSearchActivity('Startpage HTML', q, sp.length);
    return sp || [];
  }
  return null;
}

async function _queryWebFallbackChain(q: string, numResults: number): Promise<SearchResult[]> {
  const candidates = await webSearchEngines.getCandidateInstances();
  const bestInstance = await webSearchEngines.resolveBestInstance(candidates);
  if (bestInstance) {
    const sx = await webSearchEngines.querySearxng(bestInstance, q, numResults);
    if (sx && sx.length > 0) {
      webSearchEngines.logSearchActivity('SearXNG', q, sx.length);
      return sx;
    }
  }
  const ddg = await webSearchEngines.queryDuckDuckGo(q, numResults);
  if (ddg && ddg.length > 0) {
    webSearchEngines.logSearchActivity('DuckDuckGo HTML', q, ddg.length);
    return ddg;
  }
  const sp = await webSearchEngines.queryStartpage(q, numResults);
  if (sp && sp.length > 0) {
    webSearchEngines.logSearchActivity('Startpage HTML', q, sp.length);
    return sp;
  }
  return [];
}

async function _queryBlendedSearch(
  q: string,
  numResults: number,
  isBlended: boolean,
  requestedEngine: string
): Promise<SearchResult[]> {
  const webPromise = _queryWebFallbackChain(q, numResults);
  const wikiPromise = (async (): Promise<SearchResult[]> => {
    if (!isBlended || requestedEngine !== 'all') return [];
    try {
      const wikiLimit = Math.min(2, Math.max(1, Math.floor(numResults / 2)));
      const wiki = await webSearchEngines.queryWikipedia(q, wikiLimit);
      if (wiki?.length > 0) {
        webSearchEngines.logSearchActivity('Wikipedia OpenSearch', q, wiki.length);
        return wiki;
      }
    } catch (_) { /* best effort */ }
    return [];
  })();

  const [webSettled, wikiSettled] = await Promise.allSettled([webPromise, wikiPromise]);
  const currentResults: SearchResult[] = [];
  if (webSettled.status === 'fulfilled' && Array.isArray(webSettled.value)) {
    currentResults.push(...webSettled.value);
  }
  if (wikiSettled.status === 'fulfilled' && Array.isArray(wikiSettled.value)) {
    currentResults.push(...wikiSettled.value);
  }
  if (currentResults.length === 0) {
    const fallbackWiki = await webSearchEngines.queryWikipedia(q, numResults);
    if (fallbackWiki?.length > 0) {
      webSearchEngines.logSearchActivity('Wikipedia OpenSearch', q, fallbackWiki.length);
      currentResults.push(...fallbackWiki);
    }
  }
  return currentResults;
}

function _appendUniqueResults(
  currentResults: readonly SearchResult[],
  seenUrls: Set<string>,
  allResults: SearchResult[]
): void {
  for (const r of currentResults) {
    const key = urlCanonical.canonicalizeUrl(r.url) || r.url;
    if (!seenUrls.has(key)) {
      seenUrls.add(key);
      allResults.push(r);
    }
  }
}

function _normalizeExclusions(excludeUrls: unknown): Set<string> {
  const set = new Set<string>();
  if (!Array.isArray(excludeUrls)) return set;
  for (const entry of excludeUrls) {
    const canonical = urlCanonical.canonicalizeUrl(entry);
    if (canonical) set.add(canonical);
  }
  return set;
}

async function runWebSearch(
  query: string,
  numResults = 5,
  searchDepth = 'standard',
  agentName: string | null = null,
  options: WebSearchOptions = {}
): Promise<string> {
  if (!query || !query.trim()) {
    return JSON.stringify({ status: 'error', message: 'Query is required.' });
  }

  try { fs.mkdirSync(webSearchEngines.searxngDir, { recursive: true }); } catch (_) { /* ignore */ }

  const queries = [query.trim()];
  if (searchDepth === 'deep') {
    const base = query.trim();
    queries.push(`${base} best practices 2024 2025 2026`);
    queries.push(`${base} comparison alternatives`);
  }

  const allResults: SearchResult[] = [];
  const seenUrls = new Set<string>();
  const excluded = _normalizeExclusions(options && options.excludeUrls);
  const requestedEngine = (options && options.engine) ? String(options.engine).toLowerCase() : 'all';
  const isBlended = options && options.blended !== undefined ? options.blended : (requestedEngine === 'all');

  const requestedResults = Number.isFinite(Number(numResults)) ? Math.trunc(Number(numResults)) : 5;
  const effectiveResults = Math.min(
    Math.max(requestedResults, 1),
    numResults === undefined ? MAX_WEB_SEARCH_DEFAULT_RESULTS : MAX_WEB_SEARCH_HARD_RESULTS
  );

  for (const q of queries) {
    const specific = await _querySpecificEngine(requestedEngine, q, effectiveResults);
    const currentResults = specific !== null
      ? specific
      : await _queryBlendedSearch(q, effectiveResults, isBlended, requestedEngine);
    _appendUniqueResults(currentResults, seenUrls, allResults);
  }

  allResults.sort((a, b) => rankScore(b) - rankScore(a));
  const fresh = excluded.size
    ? allResults.filter((r) => !excluded.has(urlCanonical.canonicalizeUrl(r.url) || r.url))
    : allResults;
  const formatted = fresh.slice(0, effectiveResults).map((r, i) => {
    const rawSnippet = typeof r.snippet === 'string' ? r.snippet.trim() : '';
    const snippet = rawSnippet.length > MAX_SNIPPET_CHARS
      ? kernelMod.slicePreservingHeadMiddleTail(rawSnippet, MAX_SNIPPET_CHARS, { midMarker: ' ... ', tailMarker: ' ... ' })
      : r.snippet;
    return {
      citation_id: i + 1,
      title: r.title,
      url: r.url,
      snippet,
      source: r.source
    };
  });

  while (formatted.length > 1 && JSON.stringify({ status: 'success', query, results: formatted }).length > MAX_WEB_SEARCH_RESPONSE_CHARS) {
    formatted.pop();
  }

  const res = JSON.stringify({
    status: 'success',
    query,
    search_depth: searchDepth,
    excluded_count: excluded.size,
    results_count: formatted.length,
    results: formatted
  });
  skills.logToolCall('web_search', `query=${query}, depth=${searchDepth}`, res.substring(0, 500), agentName || clientDetection.detectActiveAgent());
  return res;
}

export = {
  fetchWithTimeout: webSearchEngines.fetchWithTimeout,
  logSearchActivity: webSearchEngines.logSearchActivity,
  getCandidateInstances: webSearchEngines.getCandidateInstances,
  resolveBestInstance: webSearchEngines.resolveBestInstance,
  querySearxng: webSearchEngines.querySearxng,
  queryDuckDuckGo: webSearchEngines.queryDuckDuckGo,
  queryStartpage: webSearchEngines.queryStartpage,
  queryWikipedia: webSearchEngines.queryWikipedia,
  runWebSearch
};
