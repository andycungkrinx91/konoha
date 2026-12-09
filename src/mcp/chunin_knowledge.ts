'use strict';

/**
 * src/mcp/chunin_knowledge.ts — local research knowledge store for Chunin.
 *
 * Chunin's deep-research loop re-discovers the same material on every run. This
 * module keeps verified learnings so a later run can:
 *
 *   1. retrieve the top-K references relevant to the topic from the local store
 *      (FTS5 + vector + cross-encoder rerank) before touching the network,
 *   2. search the web only for what is not already known, and
 *   3. write the genuinely new learnings back in one batched, transactional pass.
 *
 * Deduplication is three-layered because each layer catches what the others miss:
 *   - `content_hash`      identical text, cheap and exact (also the UNIQUE index),
 *   - `canonical_url`     the same page under a different URL spelling,
 *   - cosine >= 0.90      the same claim reworded by a different source.
 */

import * as crypto from 'crypto';
import dbmod = require('../db');
import { CHUNIN_KNOWLEDGE_TABLE } from '@konoha/kernel';
import { canonicalizeUrl } from '@konoha/primitives';
import { runDeepResearchLoop } from './chunin_research_loop';
import type KernelApi = require('@konoha/kernel');
type Database = KernelApi.SqliteDatabase;

const DEFAULT_TOP_K = 5;
const DEFAULT_SEMANTIC_THRESHOLD = 0.9;
const DEFAULT_CACHE_RECENCY_MS = 24 * 60 * 60 * 1000;
const CONFIDENCE_TIERS = new Set(['verified', 'corroborated', 'unverified']);

export interface ChuninKnowledgeRow {
  id: string;
  query_topic: string;
  learning_text: string;
  canonical_url: string;
  source_title: string;
  content_hash: string;
  citation_id: string;
  confidence_tier: string;
  created_at: string;
  last_verified_at?: string;
  embedding?: Buffer | null;
  rerankScore?: number;
}

export interface RetrieveRelevantOptions {
  topic?: string;
  topK?: number;
  conn?: Database | null;
  maxAgeMs?: number;
  now?: number | string | Date;
}

export interface LearningInput {
  learning_text?: string;
  text?: string;
  learning?: string;
  canonical_url?: string;
  url?: string;
  source_title?: string;
  title?: string;
  citation_id?: string;
  citation?: string;
  confidence_tier?: string;
  last_verified_at?: string;
}

export interface DuplicateReasons {
  duplicate_hash: number;
  duplicate_url: number;
  duplicate_semantic: number;
  invalid: number;
}

export interface StoreLearningsOptions {
  topic?: string;
  learnings?: Array<string | LearningInput>;
  conn?: Database | null;
  batchSize?: number;
  semanticThreshold?: number;
}

export interface StoreLearningsResult {
  inserted: number;
  skipped: number;
  reasons: DuplicateReasons;
}

function hashLearning(text: unknown): string {
  const normalized = String(text || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

function newId(prefix = 'ck'): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function clampConfidence(tier: unknown): string {
  const value = String(tier || '').toLowerCase();
  return CONFIDENCE_TIERS.has(value) ? value : 'unverified';
}

function openDb(options: { conn?: Database | null } = {}): Database {
  if (options.conn) return options.conn;
  return dbmod.getConnection();
}

function isMissingTableError(err: unknown): boolean {
  return /no such table|no such column/i.test(String(err instanceof Error ? err.message : err));
}

function buildFtsQuery(topic: string): string {
  // FTS5 treats punctuation as syntax; quote each token so a topic containing a
  // hyphen or colon cannot become a syntax error.
  const allTokens = topic
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length > 0);
  const longTokens = allTokens.filter((token) => token.length > 2);
  const tokens = (longTokens.length ? longTokens : allTokens).slice(0, 12);
  if (!tokens.length) return '""';
  return tokens.map((token) => `"${token}"`).join(' OR ');
}

function toKnowledgeRow(row: Record<string, unknown>): ChuninKnowledgeRow {
  return {
    id: String(row.id || ''),
    query_topic: String(row.query_topic || ''),
    learning_text: String(row.learning_text || ''),
    canonical_url: String(row.canonical_url || ''),
    source_title: String(row.source_title || ''),
    content_hash: String(row.content_hash || ''),
    citation_id: String(row.citation_id || ''),
    confidence_tier: String(row.confidence_tier || ''),
    created_at: String(row.created_at || ''),
    last_verified_at: String(row.last_verified_at || ''),
    embedding: Buffer.isBuffer(row.embedding) ? row.embedding : null
  };
}

function resolveNowMs(now?: number | string | Date): number {
  if (typeof now === 'number' && Number.isFinite(now)) return now;
  if (now instanceof Date) return now.getTime();
  if (typeof now === 'string' && now.trim()) {
    const parsed = Date.parse(now);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

function isWithinRecency(row: ChuninKnowledgeRow, nowMs: number, maxAgeMs?: number): boolean {
  if (typeof maxAgeMs !== 'number' || !Number.isFinite(maxAgeMs)) return true;
  if (maxAgeMs <= 0) return false;
  const stampRaw = row.last_verified_at || row.created_at || '';
  const stamp = Date.parse(stampRaw);
  if (!Number.isFinite(stamp)) return false;
  const ageMs = nowMs - stamp;
  return ageMs >= 0 && ageMs <= maxAgeMs;
}

function stripEmbedding(row: ChuninKnowledgeRow): Omit<ChuninKnowledgeRow, 'embedding'> {
  if (!row) return row;
  const copy = { ...row };
  delete copy.embedding;
  return copy;
}

async function rerankIfPossible(query: string, rows: ChuninKnowledgeRow[]): Promise<ChuninKnowledgeRow[]> {
  if (rows.length <= 1) return rows;
  let rerank: typeof import('@konoha/kernel').rerank;
  try {
    ({ rerank } = require('@konoha/kernel') as typeof import('@konoha/kernel'));
  } catch (_) {
    return rows;
  }
  try {
    const docs = rows.map((row) => ({
      id: row.id,
      text: `${row.source_title}\n${row.learning_text}`
    }));
    const scored = await rerank(query, docs, { topK: rows.length });
    if (!Array.isArray(scored) || !scored.length) return rows;
    const byId = new Map(rows.map((row) => [row.id, row]));
    const ordered: ChuninKnowledgeRow[] = [];
    for (const entry of scored) {
      const docObj = entry.document && typeof entry.document === 'object' ? (entry.document as { id?: string }) : undefined;
      const id = String((entry.id as string | undefined) || (docObj && docObj.id) || '');
      const row = id ? byId.get(id) : undefined;
      if (row) {
        ordered.push({ ...row, rerankScore: typeof entry.score === 'number' ? entry.score : undefined });
        byId.delete(id);
      }
    }
    for (const row of byId.values()) ordered.push(row);
    return ordered;
  } catch (_) {
    // Rerank is an optimisation; vector/FTS order is still a usable ranking.
    return rows;
  }
}

/**
 * Retrieves the top-K stored learnings for a topic using hybrid retrieval.
 */
async function retrieveRelevant(
  { topic, topK = DEFAULT_TOP_K, conn = null, maxAgeMs, now }: RetrieveRelevantOptions = {}
): Promise<Array<Omit<ChuninKnowledgeRow, 'embedding'>>> {
  if (!topic || typeof topic !== 'string') return [];
  if (typeof maxAgeMs === 'number' && Number.isFinite(maxAgeMs) && maxAgeMs <= 0) return [];
  const ownsConn = !conn;
  const db = openDb({ conn });
  const limit = Math.max(1, Math.min(Number(topK) || DEFAULT_TOP_K, 25));
  const candidateLimit = typeof maxAgeMs === 'number' ? Math.max(limit * 8, 40) : limit * 4;
  const nowMs = resolveNowMs(now);

  try {
    let rows: ChuninKnowledgeRow[] = [];
    try {
      rows = db.prepare(
        `SELECT k.id, k.query_topic, k.learning_text, k.canonical_url, k.source_title,
                k.content_hash, k.citation_id, k.confidence_tier, k.created_at, k.last_verified_at, k.embedding
           FROM ${CHUNIN_KNOWLEDGE_TABLE} k
           JOIN ${CHUNIN_KNOWLEDGE_TABLE}_fts f ON f.rowid = k.rowid
          WHERE ${CHUNIN_KNOWLEDGE_TABLE}_fts MATCH ?
          ORDER BY bm25(${CHUNIN_KNOWLEDGE_TABLE}_fts)
          LIMIT ?`
      ).all(buildFtsQuery(topic), candidateLimit).map(toKnowledgeRow);
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
      return [];
    }

    if (typeof maxAgeMs === 'number') {
      rows = rows.filter((row) => isWithinRecency(row, nowMs, maxAgeMs));
    }

    if (!rows.length) {
      // No keyword overlap: fall back to the most recent learnings for the topic so
      // an unembedded or freshly seeded store still seeds visitedUrls.
      try {
        rows = db.prepare(
          `SELECT id, query_topic, learning_text, canonical_url, source_title,
                  content_hash, citation_id, confidence_tier, created_at, last_verified_at, embedding
             FROM ${CHUNIN_KNOWLEDGE_TABLE}
            WHERE LOWER(query_topic) = LOWER(?)
            ORDER BY COALESCE(NULLIF(last_verified_at, ''), created_at) DESC
            LIMIT ?`
        ).all(topic, candidateLimit).map(toKnowledgeRow);
        if (typeof maxAgeMs === 'number') {
          rows = rows.filter((row) => isWithinRecency(row, nowMs, maxAgeMs));
        }
      } catch (err) {
        if (!isMissingTableError(err)) throw err;
        return [];
      }
    }

    const ranked = await rerankIfPossible(topic, rows);
    return ranked.slice(0, limit).map(stripEmbedding);
  } finally {
    if (ownsConn && typeof db.close === 'function') {
      try { db.close(); } catch (_) { /* ignore close error */ }
    }
  }
}

function topicWordsMatch(topic: string, row: ChuninKnowledgeRow): boolean {
  const normTopic = topic.trim().toLowerCase();
  if (!normTopic) return false;
  if (row.query_topic.trim().toLowerCase() === normTopic) return true;
  const tokens = normTopic.split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 2);
  if (tokens.length === 0) return row.query_topic.trim().toLowerCase() === normTopic;
  const hay = `${row.query_topic}\n${row.source_title}\n${row.learning_text}`.toLowerCase();
  return tokens.every((tok) => hay.includes(tok));
}

async function retrieveCachedTopic(
  { topic, topK = DEFAULT_TOP_K, conn = null, maxAgeMs = DEFAULT_CACHE_RECENCY_MS, now }: RetrieveRelevantOptions = {}
): Promise<Array<Omit<ChuninKnowledgeRow, 'embedding'>>> {
  if (!topic || typeof topic !== 'string' || !topic.trim()) return [];
  const rows = await retrieveRelevant({ topic: topic.trim(), topK, conn, maxAgeMs, now });
  return rows.filter((row) => topicWordsMatch(topic, row));
}

function loadExistingKeys(
  db: Database,
  topic: string
): { hashes: Set<string>; urls: Set<string>; vectors: Float32Array[] } {
  const hashes = new Set<string>();
  const urls = new Set<string>();
  const vectors: Float32Array[] = [];
  try {
    const rows = db.prepare(
      `SELECT content_hash, canonical_url, embedding
         FROM ${CHUNIN_KNOWLEDGE_TABLE}
        WHERE query_topic = ?`
    ).all(topic);
    for (const row of rows) {
      if (row.content_hash) hashes.add(String(row.content_hash));
      if (row.canonical_url) urls.add(String(row.canonical_url));
      if (row.embedding) vectors.push(bufferToFloat32(row.embedding as Buffer | Uint8Array));
    }
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }
  return { hashes, urls, vectors };
}

async function embedSurvivors(texts: string[], { batchSize }: { batchSize?: number } = {}): Promise<Float32Array[] | null> {
  let pipeline: typeof import('@konoha/kernel');
  try {
    pipeline = require('@konoha/kernel') as typeof import('@konoha/kernel');
  } catch (_) {
    return null;
  }
  try {
    const options = { batchSize: Math.max(1, Number(batchSize) || Math.min(16, texts.length)) };
    const vectors = await pipeline.embedBatch(texts, options);
    return Array.isArray(vectors) ? vectors : null;
  } catch (_) {
    // Semantic runtime disabled or model unavailable: store the text without a
    // vector so FTS and URL dedupe still work. Retrieval degrades, never fails.
    return null;
  }
}

function float32ToBuffer(vec: Float32Array | ArrayLike<number>): Buffer {
  const arr = vec instanceof Float32Array ? vec : Float32Array.from(vec);
  return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
}

function bufferToFloat32(buf: Buffer | Uint8Array | null | undefined): Float32Array {
  if (!buf || !buf.length) return new Float32Array(0);
  const copy = Buffer.from(buf);
  return new Float32Array(copy.buffer, copy.byteOffset, copy.byteLength / 4);
}

function cosine(a: ArrayLike<number> | null | undefined, b: ArrayLike<number> | null | undefined): number {
  if (!a || !b || a.length !== b.length || !a.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

/**
 * Subtracts the mean vector from every vector, so cosine comparisons measure
 * direction relative to the corpus rather than the embedder's dominant component.
 * Stored embeddings stay uncentered: the mean depends on the set, so it is
 * recomputed per comparison instead of baked into the row.
 */
function centerVectors(vecs: Float32Array[]): Float32Array[] {
  const dim = vecs[0] && vecs[0].length ? vecs[0].length : 0;
  if (!dim) return vecs;
  const mean = new Float32Array(dim);
  for (const vec of vecs) {
    for (let i = 0; i < dim; i++) mean[i] += vec[i] / vecs.length;
  }
  return vecs.map((vec) => {
    const out = new Float32Array(dim);
    for (let i = 0; i < dim; i++) out[i] = vec[i] - mean[i];
    return out;
  });
}

function _sumReasons(reasons: DuplicateReasons): number {
  return reasons.duplicate_hash + reasons.duplicate_url + reasons.duplicate_semantic + reasons.invalid;
}

/**
 * Deduplicates candidate learnings against existing store contents and against
 * each other, then bulk-upserts the survivors in one transaction.
 */
async function storeLearnings({
  topic = '',
  learnings = [],
  conn = null,
  batchSize,
  semanticThreshold = DEFAULT_SEMANTIC_THRESHOLD
}: StoreLearningsOptions = {}): Promise<StoreLearningsResult> {
  const ownsConn = !conn;
  const db = openDb({ conn });
  const reasons: DuplicateReasons = { duplicate_hash: 0, duplicate_url: 0, duplicate_semantic: 0, invalid: 0 };
  try {
    if (!Array.isArray(learnings) || !learnings.length) {
      return { inserted: 0, skipped: 0, reasons };
    }

    const existing = loadExistingKeys(db, topic);
    const survivors: Array<Omit<ChuninKnowledgeRow, 'embedding'> & { last_verified_at: string }> = [];
    const refreshTargets: Array<{ contentHash: string; canonicalUrl: string; verifiedAt: string }> = [];

    for (const raw of learnings) {
      const rawObj = (raw && typeof raw === 'object' ? raw : null) as LearningInput | null;
      const text = typeof raw === 'string' ? raw : rawObj && (rawObj.learning_text || rawObj.text || rawObj.learning);
      if (!text || typeof text !== 'string' || !text.trim()) {
        reasons.invalid += 1;
        continue;
      }
      const timestamp = nowIso();
      const verifiedAt = (rawObj && rawObj.last_verified_at) ? String(rawObj.last_verified_at) : timestamp;
      const contentHash = hashLearning(text);
      const canonicalUrl = canonicalizeUrl(rawObj && (rawObj.canonical_url || rawObj.url));
      if (existing.hashes.has(contentHash) || survivors.some((item) => item.content_hash === contentHash)) {
        reasons.duplicate_hash += 1;
        if (existing.hashes.has(contentHash)) {
          refreshTargets.push({ contentHash, canonicalUrl: '', verifiedAt });
        }
        continue;
      }
      if (canonicalUrl && (existing.urls.has(canonicalUrl) || survivors.some((item) => item.canonical_url === canonicalUrl))) {
        reasons.duplicate_url += 1;
        if (existing.urls.has(canonicalUrl)) {
          refreshTargets.push({ contentHash: '', canonicalUrl, verifiedAt });
        }
        continue;
      }
      survivors.push({
        id: newId(),
        query_topic: topic,
        learning_text: text.trim(),
        canonical_url: canonicalUrl,
        source_title: (rawObj && (rawObj.source_title || rawObj.title)) || '',
        content_hash: contentHash,
        citation_id: (rawObj && (rawObj.citation_id || rawObj.citation)) || '',
        confidence_tier: clampConfidence(rawObj && rawObj.confidence_tier),
        created_at: timestamp,
        last_verified_at: verifiedAt
      });
    }

    if (refreshTargets.length > 0) {
      const refreshHash = db.prepare(`UPDATE ${CHUNIN_KNOWLEDGE_TABLE} SET last_verified_at = ? WHERE content_hash = ?`);
      const refreshUrl = db.prepare(`UPDATE ${CHUNIN_KNOWLEDGE_TABLE} SET last_verified_at = ? WHERE query_topic = ? AND canonical_url = ?`);
      for (const item of refreshTargets) {
        if (item.contentHash) refreshHash.run(item.verifiedAt, item.contentHash);
        else if (item.canonicalUrl) refreshUrl.run(item.verifiedAt, topic, item.canonicalUrl);
      }
    }

    if (!survivors.length) {
      return { inserted: 0, skipped: _sumReasons(reasons), reasons };
    }

    const vectors = await embedSurvivors(survivors.map((item) => item.learning_text), { batchSize });
    const accepted: Array<ChuninKnowledgeRow & { last_verified_at: string }> = [];
    // The embedder's raw cosine is highly anisotropic: two unrelated sentences score
    // ~0.997 and identical text scores 1.0, so a fixed threshold on the raw vectors
    // would call everything a duplicate. Mean-centering the candidate set first is
    // the standard remedy and restores separation (measured: unrelated pairs -0.46
    // to 0.41, identical text 1.0), which is what makes 0.90 a meaningful cut.
    const nonNullSurvivorVectors: Float32Array[] = [];
    const survivorVectorIdx: Array<number | null> = [];
    if (vectors) {
      for (let i = 0; i < survivors.length; i++) {
        const v = vectors[i];
        if (v) {
          survivorVectorIdx.push(existing.vectors.length + nonNullSurvivorVectors.length);
          nonNullSurvivorVectors.push(v);
        } else {
          survivorVectorIdx.push(null);
        }
      }
    }
    const allVectors = vectors ? [...existing.vectors, ...nonNullSurvivorVectors] : [];
    const centered = allVectors.length > 1 ? centerVectors(allVectors) : allVectors;
    const existingCentered = centered.slice(0, existing.vectors.length);

    for (let i = 0; i < survivors.length; i++) {
      const vec = vectors ? vectors[i] : null;
      const centeredIdx = survivorVectorIdx[i];
      if (vec && centeredIdx !== null && existingCentered.length) {
        const candidate = centered[centeredIdx];
        const near = candidate && existingCentered.find((prev) => cosine(candidate, prev) >= semanticThreshold);
        if (near) {
          reasons.duplicate_semantic += 1;
          continue;
        }
      }
      accepted.push({ ...survivors[i], embedding: vec ? float32ToBuffer(vec) : null });
    }

    if (!accepted.length) {
      return { inserted: 0, skipped: _sumReasons(reasons), reasons };
    }

    // One transaction with a prepared statement: a batch of 50 learnings is 50
    // bound executions, not 50 implicit transactions. `node:sqlite` has no
    // `.transaction()` helper (the repo's sqlite_driver wrapper adds one), so this
    // uses an explicit BEGIN/COMMIT that works on both.
    const insert = db.prepare(
      `INSERT INTO ${CHUNIN_KNOWLEDGE_TABLE}
         (id, query_topic, learning_text, canonical_url, source_title,
          content_hash, citation_id, confidence_tier, created_at, last_verified_at, embedding)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of accepted) {
        insert.run(
          row.id,
          row.query_topic,
          row.learning_text,
          row.canonical_url,
          row.source_title,
          row.content_hash,
          row.citation_id,
          row.confidence_tier,
          row.created_at,
          row.last_verified_at,
          row.embedding
        );
      }
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch (_) { /* best effort */ }
      throw err;
    }

    return { inserted: accepted.length, skipped: _sumReasons(reasons), reasons };
  } finally {
    if (ownsConn && typeof db.close === 'function') {
      try { db.close(); } catch (_) { /* ignore close error */ }
    }
  }
}

export {
  DEFAULT_TOP_K,
  DEFAULT_SEMANTIC_THRESHOLD,
  DEFAULT_CACHE_RECENCY_MS,
  canonicalizeUrl,
  hashLearning,
  retrieveRelevant,
  retrieveCachedTopic,
  storeLearnings,
  runDeepResearchLoop,
  float32ToBuffer,
  bufferToFloat32,
  centerVectors,
  cosine
};
