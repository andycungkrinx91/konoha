'use strict';

/**
 * src/mcp/chunin_research_report.ts — evidence-backed report synthesis.
 *
 * A research run is only worth its citations. This module turns the learnings a
 * deep-research run collected into a short Markdown report where:
 *
 *   - every finding carries a numbered citation whose URL is a page the search
 *     function actually returned, taken from the learning itself;
 *   - a learning with no URL cannot be cited, so it is omitted and counted in
 *     the report instead of being silently attributed to nothing;
 *   - an empty run produces an honest insufficient-evidence report that lists
 *     what was asked and what to try next, never filler prose.
 *
 * The report is a pure function of the run's own state, so it cannot invent a
 * source: the citation table is built from the same array the findings are.
 */

import type { Learning } from './chunin_research_loop';
import type { KnowledgeGap } from './chunin_research_gaps';
import { slicePreservingHeadMiddleTail } from '@konoha/kernel';

export interface ReportCitation {
  /** Number used in the report body, 1-based, in order of first appearance. */
  index: number;
  title: string;
  url: string;
}

export interface ReportClaim {
  text: string;
  citation: ReportCitation;
}

export interface ResearchReportInput {
  topic: string;
  learnings: Learning[];
  gaps?: KnowledgeGap[];
  levels?: number;
  queries?: string[];
  maxClaims?: number;
}

export interface ResearchReport {
  topic: string;
  /** True when no collected learning could be cited. */
  insufficient: boolean;
  markdown: string;
  claims: ReportClaim[];
  citations: ReportCitation[];
  /** Learnings dropped because they carried no source URL. */
  uncitedLearnings: number;
}

export const DEFAULT_MAX_CLAIMS = 12;
const MAX_CLAIM_CHARS = 320;

function normalizeText(raw: unknown): string {
  return String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
}

function truncate(text: string): string {
  if (text.length <= MAX_CLAIM_CHARS) return text;
  return slicePreservingHeadMiddleTail(text, MAX_CLAIM_CHARS, { midMarker: ' ... ', tailMarker: ' ... ' });
}

function citationTitle(learning: Learning, url: string): string {
  const title = normalizeText(learning && learning.source_title);
  return title || url;
}

/**
 * Build the claim list and its citation table from one pass over the learnings,
 * so a claim can never point at a source the run did not collect.
 */
function buildClaims(
  learnings: Learning[],
  maxClaims: number
): { claims: ReportClaim[]; citations: ReportCitation[]; uncitedLearnings: number } {
  const claims: ReportClaim[] = [];
  const citations: ReportCitation[] = [];
  const byUrl = new Map<string, ReportCitation>();
  const seenText = new Set<string>();
  let uncitedLearnings = 0;

  for (const learning of learnings) {
    const text = truncate(normalizeText(learning && learning.learning_text));
    const url = normalizeText(learning && learning.canonical_url);
    if (!url) {
      uncitedLearnings += 1;
      continue;
    }
    if (!text) continue;
    const textKey = text.toLowerCase();
    if (seenText.has(textKey)) continue;
    seenText.add(textKey);
    if (claims.length >= maxClaims) continue;

    let citation = byUrl.get(url);
    if (!citation) {
      citation = { index: citations.length + 1, title: citationTitle(learning, url), url };
      byUrl.set(url, citation);
      citations.push(citation);
    }
    claims.push({ text, citation });
  }

  return { claims, citations, uncitedLearnings };
}

function renderFindings(claims: ReportClaim[]): string[] {
  if (!claims.length) return [];
  const lines = ['## Findings', ''];
  for (const claim of claims) lines.push(`- ${claim.text} [${claim.citation.index}]`);
  lines.push('');
  return lines;
}

function renderGaps(gaps: KnowledgeGap[]): string[] {
  if (!gaps.length) return [];
  const lines = ['## Open gaps', ''];
  for (const gap of gaps) lines.push(`- ${gap.question} (next query: \`${gap.query}\`)`);
  lines.push('');
  return lines;
}

function renderSources(citations: ReportCitation[]): string[] {
  if (!citations.length) return [];
  const lines = ['## Sources', ''];
  for (const citation of citations) {
    lines.push(`${citation.index}. ${citation.title} — ${citation.url}`);
  }
  lines.push('');
  return lines;
}

function renderStatus({
  insufficient,
  claims,
  citations,
  uncitedLearnings,
  levels
}: {
  insufficient: boolean;
  claims: ReportClaim[];
  citations: ReportCitation[];
  uncitedLearnings: number;
  levels: number;
}): string[] {
  const lines: string[] = [];
  if (insufficient) {
    lines.push(
      '**Insufficient evidence.** No collected result carried both a source URL and a finding, ' +
        'so this report makes no claim. Nothing below is inferred or invented.'
    );
  } else {
    lines.push(
      `**${claims.length} finding(s) from ${citations.length} source(s)** over ${levels} research round(s).`
    );
  }
  if (uncitedLearnings > 0) {
    lines.push(
      `_${uncitedLearnings} collected learning(s) carried no source URL and are omitted rather than cited._`
    );
  }
  lines.push('');
  return lines;
}

function renderQueries(queries: string[]): string[] {
  const unique: string[] = [];
  for (const raw of queries) {
    const query = normalizeText(raw);
    if (query && !unique.includes(query)) unique.push(query);
  }
  if (!unique.length) return [];
  const lines = ['## Queries run', ''];
  for (const query of unique) lines.push(`- \`${query}\``);
  lines.push('');
  return lines;
}

/** Render the Markdown report. Pure: same input, same bytes out. */
export function renderResearchReport(input: ResearchReportInput): ResearchReport {
  const topic = normalizeText(input.topic) || 'Untitled research topic';
  const learnings = Array.isArray(input.learnings) ? input.learnings : [];
  const gaps = Array.isArray(input.gaps) ? input.gaps : [];
  const queries = Array.isArray(input.queries) ? input.queries : [];
  const levels = Math.max(1, Math.floor(Number(input.levels) || 1));
  const maxClaims = Math.max(1, Math.floor(Number(input.maxClaims) || DEFAULT_MAX_CLAIMS));

  const { claims, citations, uncitedLearnings } = buildClaims(learnings, maxClaims);
  const insufficient = claims.length === 0;

  const lines: string[] = [`# Research report: ${topic}`, ''];
  lines.push(...renderStatus({ insufficient, claims, citations, uncitedLearnings, levels }));
  if (insufficient) lines.push(...renderQueries(queries));
  lines.push(...renderFindings(claims));
  lines.push(...renderGaps(gaps));
  lines.push(...renderSources(citations));

  return {
    topic,
    insufficient,
    markdown: lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n',
    claims,
    citations,
    uncitedLearnings
  };
}

/** Citation indices used in a Markdown body, for verifying a rendered report. */
export function citedIndices(markdown: string): number[] {
  const found = new Set<number>();
  const pattern = /\[(\d+)\]/g;
  let match: RegExpExecArray | null = pattern.exec(markdown);
  while (match) {
    found.add(Number(match[1]));
    match = pattern.exec(markdown);
  }
  return [...found].sort((a, b) => a - b);
}
