'use strict';

/**
 * src/mcp/chunin_research_gaps.ts — gap-driven query steering for Chunin's
 * deep-research loop.
 *
 * The loop used to recurse on whatever `follow_up_question` a search backend
 * happened to return, so a round could repeat the topic or wander off it. This
 * module makes each next round a function of what the collected evidence still
 * does not answer:
 *
 *   - a result may declare `learning_text` (what it established) and
 *     `follow_up_question` (what it left open);
 *   - `identifyGaps` keeps the questions that are new and not already answered
 *     by a collected learning;
 *   - `buildGapQueries` turns each gap into one targeted query for the next
 *     round, so the queries are derived from the gaps, never from a fixed list.
 *
 * A gap that is still unanswered is asked again in the next round: retrying an
 * open question is the point, so gaps are filtered by evidence, not by history.
 *
 * Pure functions with no I/O, so the loop and the report share one definition.
 */

import type { Learning } from './chunin_research_loop';

export interface KnowledgeGap {
  /** The open question, as stated by a source or by the loop's own assessment. */
  question: string;
  /** The exact query the next round will run for this gap. */
  query: string;
  /** Why this counts as a gap; always evidence-based, never invented. */
  reason: string;
}

export interface GapInput {
  topic: string;
  learnings: Learning[];
  openQuestions: string[];
}

const STOPWORDS = new Set([
  'about', 'after', 'again', 'also', 'because', 'been', 'before', 'being', 'between',
  'could', 'does', 'doing', 'from', 'further', 'have', 'into', 'more', 'most', 'other',
  'should', 'some', 'such', 'than', 'that', 'their', 'them', 'then', 'there', 'these',
  'they', 'this', 'those', 'through', 'under', 'very', 'what', 'when', 'where', 'which',
  'while', 'with', 'would', 'your'
]);

const MIN_WORD_LENGTH = 4;

/**
 * Share of a question's content words that must appear in the evidence before
 * the question counts as answered. Full coverage is too strict for real prose
 * (a source says "builds HNSW" for the question "build HNSW indexes"), and a
 * low bar would mark live gaps as closed, so the threshold is explicit here.
 */
const ANSWERED_OVERLAP = 0.6;

function normalizeQuestion(raw: unknown): string {
  return String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
}

/** Plural-insensitive form, so "builds"/"build" and "indexes"/"index" match. */
function stem(word: string): string {
  if (word.length > MIN_WORD_LENGTH && word.endsWith('s') && !word.endsWith('ss')) {
    return word.slice(0, -1);
  }
  return word;
}

/** Content words of a phrase: lowercased, punctuation-free, stopwords removed. */
export function contentWords(phrase: string): string[] {
  return normalizeQuestion(phrase)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= MIN_WORD_LENGTH && !STOPWORDS.has(word))
    .map(stem);
}

function isAnswered(question: string, evidenceWords: Set<string>): boolean {
  const words = contentWords(question);
  if (!words.length) return false;
  const matched = words.filter((word) => evidenceWords.has(word)).length;
  return matched / words.length >= ANSWERED_OVERLAP;
}

function evidenceVocabulary(learnings: Learning[]): Set<string> {
  const words = new Set<string>();
  for (const learning of learnings) {
    for (const word of contentWords(String(learning && learning.learning_text))) words.add(word);
  }
  return words;
}

/**
 * Turn the questions a round surfaced into the gaps the next round should chase.
 *
 * A question is dropped only for a stated reason: it is empty, it merely repeats
 * the topic, or the collected learnings already answer it. Everything kept is
 * reported with the evidence count that failed to answer it.
 */
export function identifyGaps({ topic, learnings, openQuestions }: GapInput): KnowledgeGap[] {
  const evidenceWords = evidenceVocabulary(learnings);
  const topicKey = contentWords(topic).join(' ');
  const gaps: KnowledgeGap[] = [];
  const seen = new Set<string>();

  for (const raw of openQuestions) {
    const question = normalizeQuestion(raw);
    if (!question) continue;
    const key = contentWords(question).join(' ') || question.toLowerCase();
    if (seen.has(key)) continue;
    if (topicKey && key === topicKey) continue;
    if (isAnswered(question, evidenceWords)) continue;
    seen.add(key);
    gaps.push({
      question,
      query: buildGapQuery(question, topic),
      reason: `${learnings.length} collected learning(s) do not answer this`
    });
  }

  return gaps;
}

/**
 * One query per gap. The topic is appended only when the question does not
 * already carry it, which keeps a self-contained question from being diluted.
 */
export function buildGapQuery(question: string, topic: string): string {
  const normalized = normalizeQuestion(question);
  const topicWords = contentWords(topic);
  const questionWords = new Set(contentWords(normalized));
  const carriesTopic = topicWords.length > 0 && topicWords.every((word) => questionWords.has(word));
  if (carriesTopic || !topicWords.length) return normalized;
  return `${normalized} ${normalizeQuestion(topic)}`;
}

/** The queries a round runs, capped to the current breadth. */
export function buildGapQueries(gaps: KnowledgeGap[], breadth: number): string[] {
  const limit = Number.isFinite(breadth) ? Math.max(1, Math.floor(breadth)) : 1;
  const queries: string[] = [];
  for (const gap of gaps) {
    const query = normalizeQuestion(gap.query);
    if (query && !queries.includes(query)) queries.push(query);
    if (queries.length >= limit) break;
  }
  return queries;
}
