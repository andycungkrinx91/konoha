'use strict';

/**
 * packages/domain/src/memory_brain_semantic.ts — Semantic embedding backfill,
 * aligned cosine similarity, scoped vector nearest-neighbor search, RRF fusion,
 * and cross-encoder reranking for Konoha's Native Knowledge Brain.
 */

import type { SqliteDatabase as Database } from '@konoha/kernel';
import { loadKernel, loadPrimitives } from './workspace_bridge.js';

const { vectorPipeline } = loadKernel();
const { classifySemanticStatus } = loadPrimitives();
const { getDb, initMemoryTables } = require('./persona_memory_projects.js');

type DbOrPath = string | Database | null;

export interface SemanticRecallRow {
  [key: string]: unknown;
  id?: string;
  content?: string;
  title?: string;
  score?: number;
  rerank_score?: number;
  vector_similarity?: number;
  lifecycle_status?: string;
  is_verified: boolean;
  provenance: Record<string, unknown>;
}

export interface SemanticRecallPayload {
  memories: SemanticRecallRow[];
  total: number;
  semantic_status: string;
  semantic_applied: boolean;
  reranked: boolean;
  degraded: boolean;
  semantic_reason: string | null;
}

export interface ScopedQueryFilter {
  agentClause: string;
  tailSql: string;
  tailParams: Array<string | number>;
}

const FTS_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'but', 'by', 'can', 'could',
  'did', 'do', 'does', 'for', 'from', 'had', 'has', 'have', 'how', 'if', 'in',
  'into', 'is', 'it', 'its', 'may', 'might', 'must', 'not', 'of', 'on', 'or',
  'our', 'out', 'should', 'so', 'that', 'the', 'their', 'them', 'then', 'there',
  'these', 'they', 'this', 'to', 'was', 'we', 'were', 'what', 'when', 'where',
  'which', 'who', 'why', 'will', 'with', 'would', 'you', 'your',
  'dan', 'atau', 'yang', 'di', 'ke', 'dari', 'untuk', 'pada', 'dengan', 'adalah', 'ini', 'itu'
]);

const FTS_OPERATORS = new Set(['and', 'or', 'not', 'near']);

/**
 * Extract salient, deduplicated search tokens from a raw query string.
 * Strips FTS5 boolean operators and common stopwords and caps token count
 * so multi-kilobyte task prompts never flood FTS5.
 */
export function extractSalientQueryTokens(query: string, maxTokens = 12): {
  tokens: string[];
  hadNonOperatorText: boolean;
} {
  const cleaned = String(query || '')
    .replace(/[^\p{L}\p{N}_.-]+/gu, ' ')
    .trim();
  if (!cleaned) return { tokens: [], hadNonOperatorText: false };

  const rawWords = cleaned
    .split(/\s+/)
    .map((w) => w.replace(/^[._-]+|[._-]+$/g, ''))
    .filter((w) => w.length > 1);

  const nonOperators = rawWords.filter((w) => !FTS_OPERATORS.has(w.toLowerCase()));
  if (nonOperators.length === 0) {
    return { tokens: [], hadNonOperatorText: false };
  }

  const seen = new Set<string>();
  const salient: string[] = [];
  for (const word of nonOperators) {
    const lower = word.toLowerCase();
    if (FTS_STOPWORDS.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    salient.push(word);
    if (salient.length >= maxTokens) break;
  }

  // If every word was a stopword (e.g. a very short phrase), keep non-operator words so search still runs.
  if (salient.length === 0) {
    for (const word of nonOperators) {
      const lower = word.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      salient.push(word);
      if (salient.length >= maxTokens) break;
    }
  }
  return { tokens: salient, hadNonOperatorText: true };
}

/**
 * Read a Float32Array safely from any Uint8Array/Buffer slice, copying to an
 * aligned buffer when `byteOffset % 4 !== 0` so pooled Node buffers never throw RangeError.
 */
export function readAlignedFloat32(blob: Uint8Array | Buffer): Float32Array | null {
  if (!blob || blob.byteLength < 4 || blob.byteLength % 4 !== 0) return null;
  if (blob.byteOffset % 4 === 0) {
    return new Float32Array(blob.buffer, blob.byteOffset, blob.byteLength / 4);
  }
  const aligned = new Uint8Array(blob.byteLength);
  aligned.set(blob);
  return new Float32Array(aligned.buffer, 0, aligned.byteLength / 4);
}

export function cosineSimilarityBlob(queryVec: ArrayLike<number>, blob: Uint8Array | Buffer): number {
  if (!queryVec || !blob || blob.byteLength !== queryVec.length * 4) return 0;
  const target = readAlignedFloat32(blob);
  if (!target || target.length !== queryVec.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < queryVec.length; i++) {
    const a = queryVec[i];
    const b = target[i];
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Populate missing `persona_memories.embedding` blobs for active memories in scope.
 */
export async function backfillMemoryEmbeddings({
  dbPath = null,
  filter = null,
  limit = 64
}: {
  dbPath?: DbOrPath;
  filter?: ScopedQueryFilter | null;
  limit?: number;
} = {}): Promise<{ embedded: number; skipped: boolean }> {
  if (!vectorPipeline.isSemanticSearchEnabled()) return { embedded: 0, skipped: true };
  const runtime = vectorPipeline.getRuntimeStatus();
  const status = classifySemanticStatus({ enabled: true, runtime });
  if (status.semanticStatus !== 'available') return { embedded: 0, skipped: true };

  const cap = Math.max(1, Math.min(256, Number(limit) || 64));
  const conn = getDb(dbPath);
  let rows: Array<{ id?: unknown; title?: unknown; content?: unknown; tags?: unknown }> = [];
  try {
    initMemoryTables(conn);
    if (filter) {
      rows = conn.prepare(`
        SELECT m.id, m.title, m.content, m.tags
        FROM persona_memories m
        WHERE ${filter.agentClause}${filter.tailSql} AND m.embedding IS NULL
        ORDER BY m.importance DESC, m.updated_at DESC
        LIMIT ?
      `).all(...filter.tailParams, cap) as Array<{ id?: unknown; title?: unknown; content?: unknown; tags?: unknown }>;
    } else {
      rows = conn.prepare(`
        SELECT id, title, content, tags
        FROM persona_memories
        WHERE lifecycle_status = 'active' AND memory_type != 'flow_skill' AND embedding IS NULL
        ORDER BY importance DESC, updated_at DESC
        LIMIT ?
      `).all(cap) as Array<{ id?: unknown; title?: unknown; content?: unknown; tags?: unknown }>;
    }
  } finally {
    conn.close();
  }

  if (rows.length === 0) return { embedded: 0, skipped: false };

  const texts = rows.map((r) => [r.title, r.content, r.tags].filter(Boolean).join('\n'));
  const vecs = await vectorPipeline.embedBatch(texts);
  if (!Array.isArray(vecs) || vecs.length === 0) return { embedded: 0, skipped: false };

  const writeConn = getDb(dbPath);
  try {
    initMemoryTables(writeConn);
    const updateStmt = writeConn.prepare('UPDATE persona_memories SET embedding = ? WHERE id = ?');
    let embedded = 0;
    writeConn.transaction(() => {
      for (let i = 0; i < rows.length && i < vecs.length; i++) {
        const vec = vecs[i];
        const id = String(rows[i].id || '');
        if (!id || !vec || vec.length === 0) continue;
        const buf = Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
        updateStmt.run(buf, id);
        embedded += 1;
      }
    })();
    return { embedded, skipped: false };
  } finally {
    writeConn.close();
  }
}

export async function embedMemoryById(memoryId: string, dbPath: DbOrPath = null): Promise<boolean> {
  if (!memoryId || !vectorPipeline.isSemanticSearchEnabled()) return false;
  const runtime = vectorPipeline.getRuntimeStatus();
  if (classifySemanticStatus({ enabled: true, runtime }).semanticStatus !== 'available') return false;

  const conn = getDb(dbPath);
  let text = '';
  try {
    initMemoryTables(conn);
    const row = conn.prepare('SELECT title, content, tags FROM persona_memories WHERE id = ?').get(memoryId);
    if (!row) return false;
    text = [row.title, row.content, row.tags].filter(Boolean).join('\n');
  } finally {
    conn.close();
  }
  if (!text.trim()) return false;

  const vec = await vectorPipeline.embedText(text);
  if (!vec) return false;
  const writeConn = getDb(dbPath);
  try {
    const buf = Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
    writeConn.prepare('UPDATE persona_memories SET embedding = ? WHERE id = ?').run(buf, memoryId);
    return true;
  } finally {
    writeConn.close();
  }
}

/**
 * Scan scoped active `persona_memories` embeddings for nearest semantic matches,
 * enabling recall of paraphrase/synonym memories that lexical FTS5 missed.
 */
export async function scanScopedSemanticCandidates(
  dbPath: DbOrPath,
  queryStr: string,
  filter: ScopedQueryFilter,
  candidateLimit: number,
  formatRecord: (row: Record<string, unknown>) => SemanticRecallRow | null
): Promise<{ hits: Array<{ record: SemanticRecallRow; similarity: number }>; applied: boolean }> {
  const qVec = await vectorPipeline.embedText(queryStr);
  if (!qVec) return { hits: [], applied: false };

  const conn = getDb(dbPath);
  try {
    initMemoryTables(conn);
    const rows = conn.prepare(`
      SELECT m.*
      FROM persona_memories m
      WHERE ${filter.agentClause}${filter.tailSql} AND m.embedding IS NOT NULL
      ORDER BY m.importance DESC, m.updated_at DESC
      LIMIT 400
    `).all(...filter.tailParams) as Record<string, unknown>[];

    if (rows.length === 0) return { hits: [], applied: false };

    const scored: Array<{ record: SemanticRecallRow; similarity: number }> = [];
    for (const r of rows) {
      if (!(r.embedding instanceof Uint8Array)) continue;
      const sim = cosineSimilarityBlob(qVec, r.embedding);
      if (sim < 0.25) continue;
      const formatted = formatRecord(r);
      if (formatted) scored.push({ record: formatted, similarity: sim });
    }
    scored.sort((a, b) => b.similarity - a.similarity);
    return { hits: scored.slice(0, candidateLimit), applied: true };
  } finally {
    conn.close();
  }
}

/**
 * Fuse lexical candidates, scoped semantic vector hits, and cross-encoder reranking.
 */
export async function executeHybridSemanticRecall({
  dbPath,
  queryStr,
  lexicalPool,
  filter,
  limit,
  formatRecord
}: {
  dbPath: DbOrPath;
  queryStr: string;
  lexicalPool: SemanticRecallRow[];
  filter: ScopedQueryFilter;
  limit: number;
  formatRecord: (row: Record<string, unknown>) => SemanticRecallRow | null;
}): Promise<SemanticRecallPayload> {
  const enabled = vectorPipeline.isSemanticSearchEnabled();
  const runtime = vectorPipeline.getRuntimeStatus();
  const baseStatus = classifySemanticStatus({ enabled, runtime });

  if (!queryStr || baseStatus.semanticStatus !== 'available') {
    const trimmed = lexicalPool.slice(0, limit);
    return {
      memories: trimmed,
      total: trimmed.length,
      semantic_status: baseStatus.semanticStatus,
      semantic_applied: false,
      reranked: false,
      degraded: baseStatus.semanticDegraded,
      semantic_reason: baseStatus.reason
    };
  }

  try {
    // Ensure active rows in scope have embeddings before scanning.
    await backfillMemoryEmbeddings({ dbPath, filter, limit: 64 });

    const candidateCap = Math.max(limit * 4, 25);
    const candidateById = new Map<string, SemanticRecallRow>();
    const scoreById = new Map<string, number>();

    lexicalPool.forEach((m, idx) => {
      const id = String(m.id || '');
      if (!id) return;
      candidateById.set(id, m);
      scoreById.set(id, (scoreById.get(id) || 0) + 1 / (60 + idx + 1));
    });

    const vecRes = await scanScopedSemanticCandidates(dbPath, queryStr, filter, candidateCap, formatRecord);
    vecRes.hits.forEach(({ record, similarity }, idx) => {
      const id = String(record.id || '');
      if (!id) return;
      if (!candidateById.has(id)) candidateById.set(id, { ...record, vector_similarity: Number(similarity.toFixed(4)) });
      else candidateById.get(id)!.vector_similarity = Number(similarity.toFixed(4));
      scoreById.set(id, (scoreById.get(id) || 0) + 1 / (60 + idx + 1));
    });

    const pool = Array.from(candidateById.values())
      .sort((a, b) => (scoreById.get(String(b.id || '')) || 0) - (scoreById.get(String(a.id || '')) || 0))
      .slice(0, candidateCap);

    if (pool.length === 0) {
      return {
        memories: [],
        total: 0,
        semantic_status: 'available',
        semantic_applied: vecRes.applied,
        reranked: false,
        degraded: false,
        semantic_reason: null
      };
    }

    let reranked = false;
    if (pool.length > 0) {
      const docs = pool.map((m, idx) => ({
        id: String(m.id || ''),
        index: idx,
        text: `${String(m.title || '')}\n${String(m.content || '')}`
      }));
      const rerankedDocs = await vectorPipeline.rerank(queryStr, docs, { topK: pool.length });
      if (Array.isArray(rerankedDocs) && rerankedDocs.length > 0) {
        rerankedDocs.forEach((item, rankIdx) => {
          const itemId = typeof item.id === 'string' && item.id ? item.id : String(pool[typeof item.index === 'number' ? item.index : rankIdx]?.id || '');
          if (!itemId) return;
          const rrScore = typeof item.rerank_score === 'number' ? item.rerank_score : 0;
          const mem = candidateById.get(itemId);
          if (mem) mem.rerank_score = Number(rrScore.toFixed(6));
          scoreById.set(itemId, (scoreById.get(itemId) || 0) + (1 / (60 + rankIdx + 1)) + rrScore * 0.05);
        });
        reranked = rerankedDocs.some((r) => Boolean(r && (r.reranked || typeof r.rerank_score === 'number')));
      }
    }

    const finalList = pool
      .map((m) => ({ ...m, score: Number((scoreById.get(String(m.id || '')) || 0).toFixed(6)) }))
      .sort((a, b) => (b.score || 0) - (a.score || 0))
      .slice(0, limit);

    return {
      memories: finalList,
      total: finalList.length,
      semantic_status: 'available',
      semantic_applied: vecRes.applied,
      reranked,
      degraded: false,
      semantic_reason: null
    };
  } catch (err) {
    const trimmed = lexicalPool.slice(0, limit);
    return {
      memories: trimmed,
      total: trimmed.length,
      semantic_status: 'degraded',
      semantic_applied: false,
      reranked: false,
      degraded: true,
      semantic_reason: (err as Error).message
    };
  }
}
