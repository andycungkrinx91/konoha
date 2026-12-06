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
  maxClaims
}: DeepResearchOptions): Promise<DeepResearchResult> {
  const clampedBreadth = clamp(breadth, 3, 5);
  const clampedDepth = clamp(depth, 2, 3);
  const state: ResearchState = {
    learnings: [],
    followUpQuestions: [],
    visitedUrls: [],
    visitedSet: new Set()
  };
  const openQuestions: string[] = [];
  const errors: ResearchError[] = [];
  const queries: string[] = [];
  let currentQueries = [String(topic == null ? '' : topic).trim()].filter(Boolean);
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

  const result: DeepResearchResult = {
    learnings: state.learnings,
    followUpQuestions: state.followUpQuestions,
    visitedUrls: state.visitedUrls,
    levels,
    gaps,
    queries,
    errors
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
