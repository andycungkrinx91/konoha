'use strict';

/**
 * src/mcp/chunin_research_loop.ts — breadth/depth deep-research loop.
 *
 * Semantics (unchanged, additive options only):
 *   - `breadth` is how many queries a round runs, clamped to 1..5 (default 3);
 *   - `depth` is how many rounds run, clamped to 1..3 (default 2);
 *   - nextBreadth = ceil(breadth / 2), so a round narrows as it deepens;
 *   - a page is fetched once: visited URLs are canonical and de-duplicated.
 *
 * Steering (v2.2.28): the next round is chosen from the gaps the current round
 * left open, not from an opaque list. `follow_up_question` values become
 * knowledge gaps, `identifyGaps` drops the ones the evidence already answers,
 * and `buildGapQueries` turns the survivors into the next round's queries. A
 * gap that survives another round is retried, which is what an open question
 * deserves.
 *
 * Search failures are recorded, never swallowed: a broken round still returns
 * what it collected, and `errors` says what failed and why.
 */

import { canonicalizeUrl } from '@konoha/primitives';
import { buildGapQueries, identifyGaps } from './chunin_research_gaps';
import type { KnowledgeGap } from './chunin_research_gaps';
import { renderResearchReport } from './chunin_research_report';
import type { ResearchReport } from './chunin_research_report';
import type KernelApi = require('@konoha/kernel');
type Database = KernelApi.SqliteDatabase;

const DEFAULT_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface SearchResult {
  url?: string;
  link?: string;
  snippet?: string;
  description?: string;
  learning_text?: string;
  follow_up_question?: string;
  title?: string;
  source_title?: string;
  citation_id?: string;
  [key: string]: unknown;
}

export interface Learning {
  learning_text: string;
  canonical_url: string | null;
  source_title: string;
  citation_id: string;
}

export interface ResearchState {
  learnings: Learning[];
  followUpQuestions: string[];
  visitedUrls: string[];
  visitedSet: Set<string>;
}

export interface ResearchError {
  query: string;
  message: string;
}

export type SearchFn = (
  query: string,
  maxResults: number,
  visited: string[]
) => Promise<SearchResult[]> | SearchResult[];

export interface DeepResearchOptions {
  topic: string;
  search: SearchFn;
  breadth?: number;
  depth?: number;
  maxResults?: number;
  /** Render the evidence-backed Markdown report into `report`. */
  includeReport?: boolean;
  /** Cap the number of cited findings in that report. */
  maxClaims?: number;
  /** Optional SQLite connection for cache-first local lookup/writeback. */
  conn?: Database | null;
  /** Enable cache-first local lookup (defaults true when `conn` is supplied). */
  cacheFirst?: boolean;
  /** Recency bound in ms before a cached topic entry is treated as expired. */
  cacheMaxAgeMs?: number;
  /** Clock override for deterministic recency/expiry testing. */
  now?: number | string | Date;
}

export interface DeepResearchResult {
  learnings: Learning[];
  followUpQuestions: string[];
  visitedUrls: string[];
  levels: number;
  /** Gaps the last round identified but no round answered. */
  gaps: KnowledgeGap[];
  /** Every query the run executed, in order. */
  queries: string[];
  /** Search calls that threw, with the message verbatim. */
  errors: ResearchError[];
  /** True when the run served fresh entries from local chunin_knowledge with 0 searches. */
  cache_hit?: boolean;
  /** Age in ms of the newest cached entry served on a cache hit. */
  cache_age_ms?: number;
  /** Present when `includeReport` is true. */
  report?: ResearchReport;
}

function absorbResult(
  result: SearchResult | null | undefined,
  state: ResearchState,
  openQuestions: string[]
): void {
  const canonical = canonicalizeUrl(result && (result.url || result.link));
  const text = result && (result.snippet || result.description || result.learning_text);

  if (result && result.follow_up_question) {
    const question = String(result.follow_up_question).trim();
    if (question) {
      openQuestions.push(question);
      if (!state.followUpQuestions.includes(question)) state.followUpQuestions.push(question);
    }
  }

  if (canonical && state.visitedSet.has(canonical)) return;
  if (canonical) {
    state.visitedSet.add(canonical);
    state.visitedUrls.push(canonical);
  }
  if (text && String(text).trim()) {
    state.learnings.push({
      learning_text: String(text).trim(),
      canonical_url: canonical,
      source_title: (result && (result.title || result.source_title)) || '',
      citation_id: (result && result.citation_id) || ''
    });
  }
}

async function collectLevel({
  queries,
  search,
  maxResults,
  state,
  openQuestions,
  errors
}: {
  queries: string[];
  search: SearchFn;
  maxResults: number;
  state: ResearchState;
  openQuestions: string[];
  errors: ResearchError[];
}): Promise<void> {
  for (const query of queries) {
    let results: SearchResult[] = [];
    try {
      results = (await search(query, maxResults, state.visitedUrls.slice())) || [];
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push({ query, message });
      continue;
    }
    if (!Array.isArray(results)) {
      errors.push({ query, message: 'search function returned a non-array result' });
      continue;
    }
    for (const result of results) absorbResult(result, state, openQuestions);
  }
}

function clamp(value: number | undefined, fallback: number, max: number): number {
  return Math.max(1, Math.min(Number(value) || fallback, max));
}

export async function runDeepResearchLoop({
  topic,
  search,
  breadth = 3,
  depth = 2,
  maxResults = 5,
  includeReport = false,
  maxClaims,
  conn = null,
  cacheFirst,
  cacheMaxAgeMs = DEFAULT_CACHE_MAX_AGE_MS,
  now
}: DeepResearchOptions): Promise<DeepResearchResult> {
  const clampedBreadth = clamp(breadth, 3, 5);
  const clampedDepth = clamp(depth, 2, 3);
  const topicText = String(topic == null ? '' : topic).trim();
  const useCache = typeof cacheFirst === 'boolean' ? cacheFirst : Boolean(conn);
  const knowledgeMod = useCache
    ? (require('./chunin_knowledge') as typeof import('./chunin_knowledge'))
    : null;

  if (useCache && knowledgeMod && topicText && cacheMaxAgeMs > 0) {
    try {
      const cachedRows = await knowledgeMod.retrieveCachedTopic({
        topic: topicText,
        topK: Math.max(1, Math.min(Number(maxResults) || 5, 25)),
        conn,
        maxAgeMs: cacheMaxAgeMs,
        now
      });
      if (cachedRows.length > 0) {
        const learnings: Learning[] = [];
        const visitedSet = new Set<string>();
        const visitedUrls: string[] = [];
        const nowMs = typeof now === 'number' ? now : (now ? Date.parse(String(now)) : Date.now());
        let newestAgeMs = Number.POSITIVE_INFINITY;
        for (const row of cachedRows) {
          const url = canonicalizeUrl(row.canonical_url) || null;
          if (url && !visitedSet.has(url)) {
            visitedSet.add(url);
            visitedUrls.push(url);
          }
          learnings.push({
            learning_text: row.learning_text,
            canonical_url: url,
            source_title: row.source_title || '',
            citation_id: row.citation_id || ''
          });
          const stamp = Date.parse(row.last_verified_at || row.created_at || '');
          if (Number.isFinite(stamp) && Number.isFinite(nowMs)) {
            newestAgeMs = Math.min(newestAgeMs, Math.max(0, nowMs - stamp));
          }
        }
        const cachedResult: DeepResearchResult = {
          learnings,
          followUpQuestions: [],
          visitedUrls,
          levels: 0,
          gaps: [],
          queries: [],
          errors: [],
          cache_hit: true,
          cache_age_ms: Number.isFinite(newestAgeMs) ? newestAgeMs : 0
        };
        if (includeReport) {
          cachedResult.report = renderResearchReport({
            topic,
            learnings,
            gaps: [],
            levels: 1,
            queries: [],
            maxClaims
          });
        }
        return cachedResult;
      }
    } catch { /* fall through to live search when cache table is absent */ }
  }

  const state: ResearchState = {
    learnings: [],
    followUpQuestions: [],
    visitedUrls: [],
    visitedSet: new Set()
  };
  const openQuestions: string[] = [];
  const errors: ResearchError[] = [];
  const queries: string[] = [];
  let currentQueries = [topicText].filter(Boolean);
  let currentBreadth = clampedBreadth;
  let levels = 0;
  let gaps: KnowledgeGap[] = [];

  for (let level = 0; level < clampedDepth; level++) {
    const roundQueries = currentQueries.slice(0, currentBreadth);
    if (!roundQueries.length) break;
    queries.push(...roundQueries);
    await collectLevel({ queries: roundQueries, search, maxResults, state, openQuestions, errors });
    levels += 1;

    gaps = identifyGaps({ topic, learnings: state.learnings, openQuestions });
    if (!gaps.length || level + 1 >= clampedDepth) break;
    currentBreadth = Math.ceil(currentBreadth / 2);
    currentQueries = buildGapQueries(gaps, currentBreadth);
  }

  if (useCache && knowledgeMod && topicText && state.learnings.length > 0) {
    try {
      await knowledgeMod.storeLearnings({
        topic: topicText,
        learnings: state.learnings.map((l) => ({
          learning_text: l.learning_text,
          canonical_url: l.canonical_url || '',
          source_title: l.source_title,
          citation_id: l.citation_id,
          confidence_tier: l.canonical_url ? 'corroborated' : 'unverified'
        })),
        conn
      });
    } catch { /* best-effort writeback when schema is absent */ }
  }

  const result: DeepResearchResult = {
    learnings: state.learnings,
    followUpQuestions: state.followUpQuestions,
    visitedUrls: state.visitedUrls,
    levels,
    gaps,
    queries,
    errors,
    ...(useCache ? { cache_hit: false } : {})
  };

  if (includeReport) {
    result.report = renderResearchReport({
      topic,
      learnings: state.learnings,
      gaps,
      levels: Math.max(levels, 1),
      queries,
      maxClaims
    });
  }

  return result;
}
