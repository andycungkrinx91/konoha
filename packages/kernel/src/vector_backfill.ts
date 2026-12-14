'use strict';

/**
 * Chunk embedding cache lookup and cross-skill batched embedding backfill
 * for Konoha skills/references (`skill_chunks` table).
 */

import { FIXED_EMBED_TIMEOUT_SECONDS, formatOperationTimeoutHandling } from '@konoha/primitives';
import { VECTOR_DIMENSION, initVectorTableIfSupported, type VectorConnectionLike } from './vector_extension.js';
import {
  _EMBED_CACHE,
  EMBED_MODEL_REPO,
  EmbedBudgetExceededError,
  hashNormalizedText,
  isSemanticSearchEnabled,
  makeEmbedCacheKey,
  normalizeForEmbedding,
  embedBatch
} from './vector_pipeline.js';
import { chunkDocument } from './vector_chunker.js';
import { swallow } from './swallowed_error.js';

const CROSS_SKILL_BATCH_CHUNKS = 16;
const MAX_INFER_SLICE_CHUNKS = 8;

export interface BackfillStatementLike {
  all(...params: unknown[]): Array<Record<string, unknown>>;
  get(...params: unknown[]): Record<string, unknown> | undefined;
  run(...params: unknown[]): unknown;
}

export interface BackfillConnectionLike extends VectorConnectionLike {
  prepare(sql: string): BackfillStatementLike;
  transaction<Args extends unknown[], Result>(fn: (...args: Args) => Result): (...args: Args) => Result;
}

export interface BackfillProgress {
  done: number;
  total: number;
  stage: string;
  timeoutHandling?: string;
}

interface ExistingChunkRow {
  index: number;
  text: string;
  hasValidEmbedding: boolean;
}

interface PreloadedChunksState {
  sessionReuse: Map<string, Buffer>;
  existingBySkill: Map<string, ExistingChunkRow[]>;
  existingIndexed: Set<string>;
}

interface SkillChunkPlan {
  skillName: string;
  chunks: Array<[number, string]>;
  needInference: string[];
  localCache: Map<string, Buffer>;
  globalReuse: Map<string, Buffer>;
}

interface FlushGroupOptions {
  deadlineMs: number;
  onChunkProgress: (label: string, done: number, total: number) => void;
}

interface FlushGroupResult {
  writtenChunks: number;
  committedSkills: number;
  budgetExceeded: boolean;
}

function toValidEmbeddingBuffer(emb: unknown): Buffer | null {
  if (Buffer.isBuffer(emb) && emb.length === VECTOR_DIMENSION * 4) return emb;
  if (emb instanceof Uint8Array && emb.byteLength === VECTOR_DIMENSION * 4) {
    return Buffer.from(emb.buffer, emb.byteOffset, emb.byteLength);
  }
  return null;
}

function recordCachedChunkRow(r: Record<string, unknown>, localCache: Map<string, Buffer>): void {
  const chunkText = typeof r.chunk_text === 'string' ? r.chunk_text : '';
  const buf = toValidEmbeddingBuffer(r.embedding);
  if (chunkText && buf) localCache.set(chunkText, buf);
}

function loadSkillChunkEmbedCache(conn: BackfillConnectionLike, skillName: string): Map<string, Buffer> {
  const localCache = new Map<string, Buffer>();
  try {
    const existing = conn.prepare(
      'SELECT chunk_text, embedding FROM skill_chunks WHERE skill_name = ? AND embedding IS NOT NULL'
    ).all(skillName);
    for (const r of existing) recordCachedChunkRow(r, localCache);
  } catch (err) { swallow(err, 'vector_backfill#loadSkillChunkEmbedCache'); }
  return localCache;
}

function lookupGlobalReusableChunkBlobs(conn: BackfillConnectionLike, texts: string[]): Map<string, Buffer> {
  const reusable = new Map<string, Buffer>();
  if (!texts.length) return reusable;
  const BATCH = 64;
  for (let i = 0; i < texts.length; i += BATCH) {
    const slice = texts.slice(i, i + BATCH);
    const placeholders = slice.map(() => '?').join(',');
    const rows = conn.prepare(`
      SELECT chunk_text, embedding
      FROM skill_chunks
      WHERE chunk_text IN (${placeholders}) AND embedding IS NOT NULL
    `).all(...slice);
    for (const r of rows) {
      const chunkText = typeof r.chunk_text === 'string' ? r.chunk_text : '';
      const buf = toValidEmbeddingBuffer(r.embedding);
      if (chunkText && buf && !reusable.has(chunkText)) {
        reusable.set(chunkText, buf);
      }
    }
  }
  return reusable;
}

function preloadExistingChunks(conn: BackfillConnectionLike): PreloadedChunksState {
  const sessionReuse = new Map<string, Buffer>();
  const existingBySkill = new Map<string, ExistingChunkRow[]>();
  const existingIndexed = new Set<string>();
  const rows = conn.prepare(
    'SELECT skill_name, chunk_index, chunk_text, embedding FROM skill_chunks ORDER BY skill_name ASC, chunk_index ASC'
  ).all();

  for (const r of rows) {
    const skillName = typeof r.skill_name === 'string' ? r.skill_name : '';
    const chunkText = typeof r.chunk_text === 'string' ? r.chunk_text : '';
    const chunkIndex = Number(r.chunk_index ?? 0);
    const buf = toValidEmbeddingBuffer(r.embedding);
    if (chunkText && buf && !sessionReuse.has(chunkText)) {
      sessionReuse.set(chunkText, buf);
    }
    if (!skillName) continue;
    let list = existingBySkill.get(skillName);
    if (!list) {
      list = [];
      existingBySkill.set(skillName, list);
    }
    list.push({ index: chunkIndex, text: chunkText, hasValidEmbedding: Boolean(buf) });
  }

  for (const [skillName, list] of existingBySkill.entries()) {
    if (list.length > 0 && list.every((row) => row.hasValidEmbedding)) {
      existingIndexed.add(skillName);
    }
  }
  return { sessionReuse, existingBySkill, existingIndexed };
}

function skillChunksMatchExisting(
  existing: ExistingChunkRow[] | undefined,
  chunks: Array<[number, string]>
): boolean {
  if (!existing || existing.length !== chunks.length) return false;
  for (let i = 0; i < chunks.length; i++) {
    const row = existing[i];
    if (!row.hasValidEmbedding || row.index !== chunks[i][0] || row.text !== chunks[i][1]) {
      return false;
    }
  }
  return true;
}

function _prepareSkillChunkPlan(
  conn: BackfillConnectionLike,
  skillName: string,
  content: string,
  sessionReuse: Map<string, Buffer> | null
): SkillChunkPlan {
  const chunks = chunkDocument(content);
  if (!chunks.length) {
    conn.prepare('DELETE FROM skill_chunks WHERE skill_name = ?').run(skillName);
    return { skillName, chunks: [], needInference: [], localCache: new Map(), globalReuse: new Map() };
  }
  const localCache = loadSkillChunkEmbedCache(conn, skillName);
  const missingUnique: string[] = [];
  const missingSeen = new Set<string>();
  for (const [, chunkText] of chunks) {
    if (sessionReuse && sessionReuse.has(chunkText)) continue;
    const blob = localCache.get(chunkText);
    if (!blob || blob.length !== VECTOR_DIMENSION * 4) {
      if (!missingSeen.has(chunkText)) {
        missingSeen.add(chunkText);
        missingUnique.push(chunkText);
      }
    }
  }
  const uncachedInMem = sessionReuse ? missingUnique.filter((t) => !sessionReuse.has(t)) : missingUnique;
  const globalReuse = lookupGlobalReusableChunkBlobs(conn, uncachedInMem);
  if (sessionReuse) {
    for (const [k, v] of globalReuse.entries()) sessionReuse.set(k, v);
  }
  const needInference = uncachedInMem.filter((t) => !globalReuse.has(t));
  return { skillName, chunks, needInference, localCache, globalReuse };
}

function _prepareSkillChunkPlanFromPreload(
  skillName: string,
  chunks: Array<[number, string]>,
  sessionReuse: Map<string, Buffer>
): SkillChunkPlan {
  const needInference: string[] = [];
  const missingSeen = new Set<string>();
  for (const [, chunkText] of chunks) {
    if (!sessionReuse.has(chunkText) && !missingSeen.has(chunkText)) {
      missingSeen.add(chunkText);
      needInference.push(chunkText);
    }
  }
  return {
    skillName,
    chunks,
    needInference,
    localCache: new Map(),
    globalReuse: new Map()
  };
}

function _resolveChunkBlob(
  plan: SkillChunkPlan,
  chunkText: string,
  computedBlobs: Map<string, Buffer>,
  sessionReuse: Map<string, Buffer> | null
): Buffer | null {
  const cached = plan.localCache.get(chunkText);
  const validLocal = cached && cached.length === VECTOR_DIMENSION * 4 ? cached : null;
  return (
    validLocal ||
    (sessionReuse && sessionReuse.get(chunkText)) ||
    plan.globalReuse.get(chunkText) ||
    computedBlobs.get(chunkText) ||
    null
  );
}

function _planHasAllEmbeddings(
  plan: SkillChunkPlan,
  computedBlobs: Map<string, Buffer>,
  sessionReuse: Map<string, Buffer> | null
): boolean {
  for (const [, chunkText] of plan.chunks) {
    if (!_resolveChunkBlob(plan, chunkText, computedBlobs, sessionReuse)) return false;
  }
  return true;
}

function _commitSkillChunkPlan(
  conn: BackfillConnectionLike,
  plan: SkillChunkPlan,
  computedBlobs: Map<string, Buffer>,
  sessionReuse: Map<string, Buffer> | null
): number {
  if (!plan.chunks.length) return 0;
  const resolved: Array<[number, string, Buffer | null]> = plan.chunks.map(([idx, chunkText]) => [
    idx,
    chunkText,
    _resolveChunkBlob(plan, chunkText, computedBlobs, sessionReuse)
  ]);
  conn.transaction(() => {
    conn.prepare('DELETE FROM skill_chunks WHERE skill_name = ?').run(plan.skillName);
    const stmt = conn.prepare('INSERT INTO skill_chunks (skill_name, chunk_index, chunk_text, embedding) VALUES (?, ?, ?, ?)');
    for (const [idx, chunkText, blob] of resolved) {
      stmt.run(plan.skillName, idx, chunkText, blob);
    }
  })();
  return plan.chunks.length;
}

async function _embedPendingTexts(
  texts: string[],
  sessionReuse: Map<string, Buffer> | null,
  options: { deadlineMs?: number; onChunkDone?: (done: number, total: number) => void } = {}
): Promise<Map<string, Buffer>> {
  const computedBlobs = new Map<string, Buffer>();
  if (!texts.length || !isSemanticSearchEnabled()) return computedBlobs;
  const vecs = await embedBatch(texts, {
    deadlineMs: options.deadlineMs,
    onChunkDone: options.onChunkDone
  });
  for (let i = 0; i < texts.length; i++) {
    const vec = vecs[i];
    if (!vec || vec.length !== VECTOR_DIMENSION) {
      throw new Error(`Embedding dimension mismatch: expected ${VECTOR_DIMENSION}, got ${vec ? vec.length : 0}`);
    }
    const buf = Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
    computedBlobs.set(texts[i], buf);
    if (sessionReuse) sessionReuse.set(texts[i], buf);
  }
  return computedBlobs;
}

async function indexSingleSkillChunks(
  conn: BackfillConnectionLike,
  skillName: string,
  content: string
): Promise<number> {
  const plan = _prepareSkillChunkPlan(conn, skillName, content, null);
  if (!plan.chunks.length) return 0;
  const computedBlobs = await _embedPendingTexts(plan.needInference, null);
  return _commitSkillChunkPlan(conn, plan, computedBlobs, null);
}

async function _flushBackfillGroup(
  conn: BackfillConnectionLike,
  plans: SkillChunkPlan[],
  pendingTexts: string[],
  sessionReuse: Map<string, Buffer>,
  options: FlushGroupOptions
): Promise<FlushGroupResult> {
  const computedBlobs = new Map<string, Buffer>();
  const semanticEnabled = isSemanticSearchEnabled();
  const label = plans.length === 1 ? plans[0].skillName : `${plans[0]?.skillName || 'skills'} (+${plans.length - 1})`;
  let budgetExceeded = false;

  if (semanticEnabled && pendingTexts.length > 0) {
    const totalPending = pendingTexts.length;
    for (let offset = 0; offset < totalPending; offset += MAX_INFER_SLICE_CHUNKS) {
      if (options.deadlineMs > 0 && Date.now() >= options.deadlineMs) {
        budgetExceeded = true;
        break;
      }
      const slice = pendingTexts.slice(offset, offset + MAX_INFER_SLICE_CHUNKS);
      try {
        const sliceBlobs = await _embedPendingTexts(slice, sessionReuse, {
          deadlineMs: options.deadlineMs > 0 ? options.deadlineMs : undefined,
          onChunkDone: (doneInSlice) => {
            options.onChunkProgress(label, offset + doneInSlice, totalPending);
          }
        });
        for (const [k, v] of sliceBlobs.entries()) computedBlobs.set(k, v);
      } catch (err) {
        if (err instanceof EmbedBudgetExceededError) {
          for (const text of slice) {
            const key = makeEmbedCacheKey(hashNormalizedText(normalizeForEmbedding(text)), EMBED_MODEL_REPO);
            const cached = _EMBED_CACHE.get(key);
            if (cached && cached.length === VECTOR_DIMENSION) {
              const buf = Buffer.from(cached.buffer, cached.byteOffset, cached.byteLength);
              computedBlobs.set(text, buf);
              sessionReuse.set(text, buf);
            }
          }
          budgetExceeded = true;
          break;
        }
        throw err;
      }
    }
  }

  let writtenChunks = 0;
  let committedSkills = 0;
  for (const plan of plans) {
    if ((budgetExceeded || !semanticEnabled) && !_planHasAllEmbeddings(plan, computedBlobs, sessionReuse)) {
      continue;
    }
    writtenChunks += _commitSkillChunkPlan(conn, plan, computedBlobs, sessionReuse);
    committedSkills += 1;
  }
  return { writtenChunks, committedSkills, budgetExceeded };
}

async function backfillAllEmbeddings(
  conn: BackfillConnectionLike,
  forceRebuild = false,
  maxTimeSeconds = FIXED_EMBED_TIMEOUT_SECONDS,
  onProgress: ((progress: BackfillProgress) => void) | null = null
): Promise<number> {
  if (!isSemanticSearchEnabled()) return 0;
  const startTime = Date.now();
  const deadlineMs = maxTimeSeconds > 0 ? startTime + maxTimeSeconds * 1000 : 0;
  const report = (done: number, total: number, stage: string): void => {
    if (typeof onProgress !== 'function') return;
    try {
      onProgress({ done, total, stage });
    } catch (err) { swallow(err, 'vector_backfill#reportProgress'); }
  };
  initVectorTableIfSupported(conn);

  const { sessionReuse, existingBySkill, existingIndexed } = preloadExistingChunks(conn);
  const skillHeaders = conn.prepare(
    "SELECT name, type FROM skills ORDER BY CASE WHEN type = 'skill' THEN 0 ELSE 1 END, name ASC"
  ).all();
  const getContentStmt = conn.prepare('SELECT content FROM skills WHERE name = ?');

  let groupPlans: SkillChunkPlan[] = [];
  let pendingTexts: string[] = [];
  const pendingSet = new Set<string>();
  let totalChunks = 0;
  let writtenChunks = 0;
  let budgetExceeded = false;

  const totalSkills = skillHeaders.length;
  let processedSkills = 0;
  report(0, totalSkills, 'preparing');

  const flushCurrentGroup = async (): Promise<void> => {
    if (groupPlans.length === 0) return;
    const flushed = await _flushBackfillGroup(conn, groupPlans, pendingTexts, sessionReuse, {
      deadlineMs,
      onChunkProgress: (label, done, total) => {
        report(processedSkills, totalSkills, `${label} (${done}/${total} chunks)`);
      }
    });
    writtenChunks += flushed.writtenChunks;
    totalChunks += flushed.writtenChunks;
    processedSkills += flushed.committedSkills;
    const lastStage = groupPlans[Math.max(0, flushed.committedSkills - 1)]?.skillName || 'embedding';
    groupPlans = [];
    pendingTexts = [];
    pendingSet.clear();
    if (flushed.committedSkills > 0) report(processedSkills, totalSkills, lastStage);
    if (flushed.budgetExceeded) budgetExceeded = true;
  };

  for (const h of skillHeaders) {
    const sName = String(h.name || '');
    if (!forceRebuild && existingIndexed.has(sName)) {
      processedSkills += 1;
      report(processedSkills, totalSkills, sName);
      continue;
    }
    if (deadlineMs > 0 && processedSkills > 0 && Date.now() >= deadlineMs) {
      budgetExceeded = true;
      break;
    }

    const row = getContentStmt.get(sName);
    const rowContent = row && typeof row.content === 'string' ? row.content : '';
    if (!row || !rowContent) {
      processedSkills += 1;
      report(processedSkills, totalSkills, sName);
      continue;
    }

    const chunks = chunkDocument(rowContent);
    if (!chunks.length) {
      if (existingBySkill.has(sName)) {
        conn.prepare('DELETE FROM skill_chunks WHERE skill_name = ?').run(sName);
      }
      processedSkills += 1;
      report(processedSkills, totalSkills, sName);
      continue;
    }

    if (skillChunksMatchExisting(existingBySkill.get(sName), chunks)) {
      if (forceRebuild) totalChunks += chunks.length;
      processedSkills += 1;
      report(processedSkills, totalSkills, sName);
      continue;
    }

    const plan = _prepareSkillChunkPlanFromPreload(sName, chunks, sessionReuse);
    groupPlans.push(plan);
    for (const t of plan.needInference) {
      if (!pendingSet.has(t)) {
        pendingSet.add(t);
        pendingTexts.push(t);
      }
    }
    if (pendingTexts.length >= CROSS_SKILL_BATCH_CHUNKS || groupPlans.length >= CROSS_SKILL_BATCH_CHUNKS) {
      await flushCurrentGroup();
      if (budgetExceeded) break;
    }
  }

  if (!budgetExceeded && groupPlans.length > 0) {
    await flushCurrentGroup();
  }

  const truncated = processedSkills < totalSkills;
  const timeoutHandling = (truncated || budgetExceeded)
    ? formatOperationTimeoutHandling({
        operation: 'embed',
        timeoutSeconds: maxTimeSeconds > 0 ? maxTimeSeconds : FIXED_EMBED_TIMEOUT_SECONDS,
        committedChunks: totalChunks,
        resumeCommand: 'konoha migrate --rebuild-embeddings'
      })
    : undefined;
  if (timeoutHandling) {
    process.stderr.write(`${timeoutHandling}\n`);
  }
  if (typeof onProgress === 'function') {
    try {
      onProgress({
        done: processedSkills,
        total: totalSkills,
        stage: truncated ? 'time budget reached' : 'finalizing',
        ...(timeoutHandling ? { timeoutHandling } : {})
      });
    } catch (err) { swallow(err, 'vector_backfill#finalProgress'); }
  }

  if (writtenChunks > 0) initVectorTableIfSupported(conn);
  return totalChunks;
}

export {
  indexSingleSkillChunks,
  backfillAllEmbeddings
};
