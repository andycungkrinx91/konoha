/**
 * Konoha MCP Subsystem - Web Search
 */

'use strict';

const fs = require('fs');
const { detectActiveAgent } = require('./client_detection');
const { logToolCall } = require('./skills');
const { canonicalizeUrl } = require('../url_canonical');
const {
  searxngDir,
  fetchWithTimeout,
  logSearchActivity,
  getCandidateInstances,
  resolveBestInstance,
  querySearxng,
  queryDuckDuckGo,
  queryStartpage,
  queryWikipedia
} = require('./web_search_engines');

const authorityDomains = [
  'github.com', 'stackoverflow.com', 'docs.google.com', 'developer.mozilla.org',
  'learn.microsoft.com', 'docs.python.org', 'nodejs.org', 'npmjs.com',
  'vercel.com', 'nextjs.org', 'svelte.dev', 'tailwindcss.com',
  'kubernetes.io', 'terraform.io', 'aws.amazon.com', 'cloud.google.com',
  'wikipedia.org', 'en.wikipedia.org'
];

function rankScore(r) {
  let score = 0;
  const u = (r.url || '').toLowerCase();
  for (const ad of authorityDomains) {
    if (u.includes(ad)) { score += 10; break; }
  }
  if (r.snippet) score += Math.min(Math.floor(r.snippet.length / 50), 5);
  return score;
}

async function _querySpecificEngine(engine, q, numResults) {
  if (engine === 'wikipedia') {
    const wiki = await queryWikipedia(q, numResults);
    if (wiki?.length > 0) logSearchActivity('Wikipedia OpenSearch', q, wiki.length);
    return wiki || [];
  }
  if (engine === 'duckduckgo') {
    const ddg = await queryDuckDuckGo(q, numResults);
    if (ddg?.length > 0) logSearchActivity('DuckDuckGo HTML', q, ddg.length);
    return ddg || [];
  }
  if (engine === 'searxng') {
    const candidates = await getCandidateInstances();
    const bestInstance = await resolveBestInstance(candidates);
    if (!bestInstance) return [];
    const sx = await querySearxng(bestInstance, q, numResults);
    if (sx?.length > 0) logSearchActivity('SearXNG', q, sx.length);
    return sx || [];
  }
  if (engine === 'startpage') {
    const sp = await queryStartpage(q, numResults);
    if (sp?.length > 0) logSearchActivity('Startpage HTML', q, sp.length);
    return sp || [];
  }
  return null;
}

async function _queryWebFallbackChain(q, numResults) {
  const candidates = await getCandidateInstances();
  const bestInstance = await resolveBestInstance(candidates);
  if (bestInstance) {
    const sx = await querySearxng(bestInstance, q, numResults);
    if (sx?.length > 0) {
      logSearchActivity('SearXNG', q, sx.length);
      return sx;
    }
  }
  const ddg = await queryDuckDuckGo(q, numResults);
  if (ddg?.length > 0) {
    logSearchActivity('DuckDuckGo HTML', q, ddg.length);
    return ddg;
  }
  const sp = await queryStartpage(q, numResults);
  if (sp?.length > 0) {
    logSearchActivity('Startpage HTML', q, sp.length);
    return sp;
  }
  return [];
}

async function _queryBlendedSearch(q, numResults, isBlended, requestedEngine) {
  const webPromise = _queryWebFallbackChain(q, numResults);
  const wikiPromise = (async () => {
    if (!isBlended || requestedEngine !== 'all') return [];
    try {
      const wikiLimit = Math.min(2, Math.max(1, Math.floor(numResults / 2)));
      const wiki = await queryWikipedia(q, wikiLimit);
      if (wiki?.length > 0) {
        logSearchActivity('Wikipedia OpenSearch', q, wiki.length);
        return wiki;
      }
    } catch (_) { /* best effort */ }
    return [];
  })();

  const [webSettled, wikiSettled] = await Promise.allSettled([webPromise, wikiPromise]);
  const currentResults = [];
  if (webSettled.status === 'fulfilled' && Array.isArray(webSettled.value)) {
    currentResults.push(...webSettled.value);
  }
  if (wikiSettled.status === 'fulfilled' && Array.isArray(wikiSettled.value)) {
    currentResults.push(...wikiSettled.value);
  }
  if (currentResults.length === 0) {
    const fallbackWiki = await queryWikipedia(q, numResults);
    if (fallbackWiki?.length > 0) {
      logSearchActivity('Wikipedia OpenSearch', q, fallbackWiki.length);
      currentResults.push(...fallbackWiki);
    }
  }
  return currentResults;
}

function _appendUniqueResults(currentResults, seenUrls, allResults) {
  for (const r of currentResults) {
    const key = canonicalizeUrl(r.url) || r.url;
    if (!seenUrls.has(key)) {
      seenUrls.add(key);
      allResults.push(r);
    }
  }
}

function _normalizeExclusions(excludeUrls) {
  const set = new Set();
  if (!Array.isArray(excludeUrls)) return set;
  for (const entry of excludeUrls) {
    const canonical = canonicalizeUrl(entry);
    if (canonical) set.add(canonical);
  }
  return set;
}

async function runWebSearch(query, numResults = 5, searchDepth = 'standard', agentName = null, options = {}) {
  if (!query || !query.trim()) {
    return JSON.stringify({ status: 'error', message: 'Query is required.' });
  }

  try { fs.mkdirSync(searxngDir, { recursive: true }); } catch (_) { /* ignore */ }

  const queries = [query.trim()];
  if (searchDepth === 'deep') {
    const base = query.trim();
    queries.push(`${base} best practices 2024 2025 2026`);
    queries.push(`${base} comparison alternatives`);
  }

  const allResults = [];
  const seenUrls = new Set();
  const excluded = _normalizeExclusions(options && options.excludeUrls);
  const requestedEngine = (options && options.engine) ? String(options.engine).toLowerCase() : 'all';
  const isBlended = options && options.blended !== undefined ? options.blended : (requestedEngine === 'all');

  for (const q of queries) {
    const specific = await _querySpecificEngine(requestedEngine, q, numResults);
    const currentResults = specific !== null
      ? specific
      : await _queryBlendedSearch(q, numResults, isBlended, requestedEngine);
    _appendUniqueResults(currentResults, seenUrls, allResults);
  }

  allResults.sort((a, b) => rankScore(b) - rankScore(a));
  const fresh = excluded.size
    ? allResults.filter((r) => !excluded.has(canonicalizeUrl(r.url) || r.url))
    : allResults;
  const formatted = fresh.slice(0, numResults).map((r, i) => ({
    citation_id: i + 1,
    title: r.title,
    url: r.url,
    snippet: r.snippet,
    source: r.source
  }));

  const res = JSON.stringify({
    status: 'success',
    query,
    search_depth: searchDepth,
    excluded_count: excluded.size,
    results_count: formatted.length,
    results: formatted
  });
  logToolCall('web_search', `query=${query}, depth=${searchDepth}`, res.substring(0, 500), agentName || detectActiveAgent());
  return res;
}

module.exports = {
  fetchWithTimeout,
  logSearchActivity,
  getCandidateInstances,
  resolveBestInstance,
  querySearxng,
  queryDuckDuckGo,
  queryStartpage,
  queryWikipedia,
  runWebSearch
};
