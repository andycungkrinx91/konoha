/**
 * Hybrid semantic search, ONNX embeddings, and cross-encoder reranker for Konoha.
 * Powered by `@huggingface/transformers` and `node:sqlite`.
 */

'use strict';

import { getConfigValue } from './config_access.js';
import {
  VECTOR_DIMENSION, getPlatformTag, getPlatformAssetInfo, getVendorDir,
  ensureVectorExtension, loadVectorExtension, initVectorTableIfSupported, enableLoadExtensionSafe
} from './vector_extension.js';
import {
  EMBED_MODEL_REPO, RERANK_MODEL_REPO, _EMBED_CACHE, EmbeddingRuntimeUnavailableError,
  EmbedBudgetExceededError, DEFAULT_EMBED_CHUNK_TIMEOUT_MS,
  isSemanticSearchEnabled, getRuntimeStatus, getEmbedPipeline, getRerankPipeline,
  normalizeForEmbedding, hashNormalizedText, makeEmbedCacheKey, embedBatch, embedText,
  cosineSimilarity, rerank, disposePipelines, hasLoadedPipelines, resetPipelinesForTest
} from './vector_pipeline.js';
import { chunkDocument, reciprocalRankFusion } from './vector_chunker.js';
import { indexSingleSkillChunks, backfillAllEmbeddings, type BackfillConnectionLike } from './vector_backfill.js';
import {
  isSoulBoundDisciplineSkill,
  queryExplicitlyTargetsDisciplineSkill,
  extractTokenSet,
  searchFtsSkillEntries,
  searchFtsSkills,
  collectLikeFallbackRows
} from './vector_fts.js';
import { swallow } from './swallowed_error.js';

/** Retrieval widths. Overridable so a large skill set can widen recall without a source edit.
 * Resolved lazily rather than at module load so circular kernel imports never read an
 * uninitialized `config_access` export. */
function getSkillTopK(): number {
  return Number(getConfigValue('skill_top_k')) || 5;
}

function getSkillCandidateK(): number {
  return Number(getConfigValue('skill_candidate_k')) || 25;
}

type ChunkTuple = [string, number, string, number];
interface ChunkCandidate { skill_name: string; chunk_index: number; chunk_text: string; similarity?: number; rrf_score?: number; }
interface SearchChunksRagOptions { topK?: number; candidateK?: number; rerank?: boolean; }
interface VecSkillEntry { similarity: number; rank: number; chunkText: string; }
interface FtsSkillEntry { rank: number; bm25: number; }
interface HybridCandidate {
  name: string; engine: 'both' | 'vector' | 'fts5'; score: number;
  normalized_score?: number; similarity: number | null; matched_chunk: string | null;
}
interface SkillSearchResult {
  name: string; skill_name?: string; type?: string; tags?: string; content?: string;
  file_path?: string; byte_size?: number; line_count?: number; score?: number;
  rerank_score?: number; engine?: string; similarity?: number | null; matched_chunk?: string;
  [key: string]: unknown;
}
interface FindSkillHybridOptions { topK?: number; limit?: number; candidateK?: number; rerank?: boolean; rerankLimit?: number; deadlineMs?: number; }

function _throwIfDeadlineExpired(deadlineMs?: number): void {
  if (typeof deadlineMs === 'number' && deadlineMs > 0 && Date.now() >= deadlineMs) {
    throw new EmbedBudgetExceededError('Hybrid skill search deadline expired');
  }
}

function scanQuantizedChunks(conn: BackfillConnectionLike, queryVec: Float32Array, candidateK: number): ChunkTuple[] | null {
  const qBlob = Buffer.from(queryVec.buffer, queryVec.byteOffset, queryVec.byteLength);
  const sql = `
    SELECT c.skill_name, c.chunk_index, c.chunk_text, v.distance
    FROM vector_quantize_scan('skill_chunks', 'embedding', ?, ?) AS v
    JOIN skill_chunks AS c ON c.rowid = v.rowid
    ORDER BY v.distance ASC
  `;
  const runScan = (): ChunkTuple[] => {
    const rows = conn.prepare(sql).all(qBlob, candidateK);
    return rows.map((r) => [
      String(r.skill_name || ''), Number(r.chunk_index || 0), String(r.chunk_text || ''), 1.0 - Number(r.distance || 0)
    ]);
  };
  try {
    return runScan();
  } catch (_) {
    try {
      conn.prepare("SELECT vector_quantize('skill_chunks', 'embedding');").get();
      return runScan();
    } catch (_2) {
      return null;
    }
  }
}

function readAlignedFloat32Vector(buf: Uint8Array, dim: number): Float32Array {
  if (buf.byteOffset % 4 === 0) {
    return new Float32Array(buf.buffer, buf.byteOffset, dim);
  }
  const aligned = new Uint8Array(buf.byteLength);
  aligned.set(buf);
  return new Float32Array(aligned.buffer, 0, dim);
}

function scanInMemoryChunks(conn: BackfillConnectionLike, queryVec: Float32Array, candidateK: number): ChunkTuple[] {
  const rows = conn.prepare('SELECT rowid AS rid, embedding FROM skill_chunks WHERE embedding IS NOT NULL').all();
  if (!rows || !rows.length) return [];
  const scored: Array<[unknown, number]> = [];
  for (const r of rows) {
    const buf = r.embedding;
    if (!(buf instanceof Uint8Array) || buf.byteLength !== VECTOR_DIMENSION * 4) continue;
    const vec = readAlignedFloat32Vector(buf, VECTOR_DIMENSION);
    scored.push([r.rid, cosineSimilarity(queryVec, vec)]);
  }
  scored.sort((a, b) => b[1] - a[1]);
  const top = scored.slice(0, candidateK);
  if (!top.length) return [];
  const rowMap = new Map(
    conn.prepare(`SELECT rowid AS rid, skill_name, chunk_index, chunk_text FROM skill_chunks WHERE rowid IN (${top.map(() => '?').join(',')})`)
      .all(...top.map((t) => t[0]))
      .map((r) => [r.rid, r])
  );
  const result: ChunkTuple[] = [];
  for (const [rid, sim] of top) {
    const d = rowMap.get(rid);
    if (d) result.push([String(d.skill_name || ''), Number(d.chunk_index || 0), String(d.chunk_text || ''), sim]);
  }
  return result;
}

function scanNearestChunks(conn: BackfillConnectionLike, queryVec: Float32Array, candidateK = 25): ChunkTuple[] {
  if (initVectorTableIfSupported(conn)) {
    const quantized = scanQuantizedChunks(conn, queryVec, candidateK);
    if (quantized) return quantized;
  }
  return scanInMemoryChunks(conn, queryVec, candidateK);
}

async function getVectorCandidates(conn: BackfillConnectionLike, query: string, candidateK: number): Promise<ChunkCandidate[]> {
  if (!isSemanticSearchEnabled()) return [];
  const queryVec = await embedText(query);
  if (!queryVec) return [];
  const nearest = scanNearestChunks(conn, queryVec, candidateK);
  return nearest.map(([skill_name, chunk_index, chunk_text, sim]) => ({
    skill_name, chunk_index, chunk_text, similarity: sim
  }));
}

function _scoreChunkTokenHits(chunkText: string, tokens: string[]): number {
  const lower = String(chunkText || '').toLowerCase();
  let score = 0;
  for (const tok of tokens) {
    let idx = lower.indexOf(tok);
    if (idx === -1) continue;
    let tf = 0;
    while (idx !== -1 && tf < 6) {
      tf += 1;
      idx = lower.indexOf(tok, idx + tok.length);
    }
    score += 1 + Math.log1p(tf);
  }
  return score;
}

function getFtsChunkCandidates(conn: BackfillConnectionLike, query: string, candidateK: number): ChunkCandidate[] {
  const cleanQ = query.replace(/[^\p{L}\p{N}_\s-]/gu, ' ').trim();
  if (!cleanQ) return [];
  const tokenSet = extractTokenSet(cleanQ);
  const tokens = tokenSet.size > 0
    ? Array.from(tokenSet)
    : cleanQ.toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];

  try {
    const ftsSkillNames = searchFtsSkills(conn, cleanQ, candidateK);
    if (ftsSkillNames.length > 0) {
      const skillRankBonus = new Map<string, number>();
      ftsSkillNames.forEach((name, idx) => skillRankBonus.set(name, 1 / (idx + 1)));
      const placeholders = ftsSkillNames.map(() => '?').join(',');
      const rows = conn.prepare(`
        SELECT skill_name, chunk_index, chunk_text
        FROM skill_chunks
        WHERE skill_name IN (${placeholders})
      `).all(...ftsSkillNames);
      const ranked = rows
        .map((row) => ({
          skill_name: String(row.skill_name || ''),
          chunk_index: Number(row.chunk_index || 0),
          chunk_text: String(row.chunk_text || ''),
          _bm25_proxy: (skillRankBonus.get(String(row.skill_name || '')) || 0) * 3 + _scoreChunkTokenHits(String(row.chunk_text || ''), tokens)
        }))
        .filter((row) => row._bm25_proxy > 0)
        .sort((a, b) => b._bm25_proxy - a._bm25_proxy)
        .slice(0, candidateK)
        .map(({ skill_name, chunk_index, chunk_text }) => ({ skill_name, chunk_index, chunk_text }));
      if (ranked.length > 0) return ranked;
    }

    const whereClauses = tokens.slice(0, 6).map(() => 'LOWER(chunk_text) LIKE ?').join(' OR ');
    const likeParams = tokens.slice(0, 6).map((t) => `%${t}%`);
    const rows = conn.prepare(`
      SELECT skill_name, chunk_index, chunk_text
      FROM skill_chunks
      WHERE ${whereClauses}
      LIMIT ?
    `).all(...likeParams, candidateK * 3);
    return rows
      .map((row) => ({
        skill_name: String(row.skill_name || ''),
        chunk_index: Number(row.chunk_index || 0),
        chunk_text: String(row.chunk_text || ''),
        _score: _scoreChunkTokenHits(String(row.chunk_text || ''), tokens)
      }))
      .sort((a, b) => b._score - a._score)
      .slice(0, candidateK)
      .map(({ skill_name, chunk_index, chunk_text }) => ({ skill_name, chunk_index, chunk_text }));
  } catch (err) {
    swallow(err, 'vector_search#likeFallbackChunkScan');
    return [];
  }
}

async function searchChunksRAG(
  conn: BackfillConnectionLike,
  query: string,
  options: SearchChunksRagOptions = {}
): Promise<Array<Record<string, unknown>>> {
  const topK = options.topK || getSkillTopK();
  const candidateK = options.candidateK || getSkillCandidateK();
  const useRerank = options.rerank !== false && isSemanticSearchEnabled();
  if (!query || !query.trim()) return [];

  const vecCandidates = await getVectorCandidates(conn, query, candidateK);
  const ftsCandidates = getFtsChunkCandidates(conn, query, candidateK);

  const candidateMap = new Map<string, ChunkCandidate>();
  const vecKeys: string[] = [];
  for (const c of vecCandidates) {
    const key = `${c.skill_name}:${c.chunk_index}`;
    if (!candidateMap.has(key)) candidateMap.set(key, c);
    vecKeys.push(key);
  }
  const ftsKeys: string[] = [];
  for (const c of ftsCandidates) {
    const key = `${c.skill_name}:${c.chunk_index}`;
    if (!candidateMap.has(key)) candidateMap.set(key, c);
    ftsKeys.push(key);
  }

  const fused = reciprocalRankFusion([vecKeys, ftsKeys], 60);
  const allCandidates: Array<ChunkCandidate & Record<string, unknown>> = [];
  for (const [key, score] of fused.slice(0, candidateK)) {
    const entry = candidateMap.get(key);
    if (!entry) continue;
    allCandidates.push({ ...entry, rrf_score: Number(score.toFixed(6)) });
  }
  if (!allCandidates.length) return [];
  if (useRerank) return await rerank(query, allCandidates, { topK });
  return allCandidates.slice(0, topK);
}

function scanCachedVectorSkills(conn: BackfillConnectionLike, query: string, candidateK: number): string[] {
  const norm = normalizeForEmbedding(query);
  const textHash = hashNormalizedText(norm);
  const cacheKey = makeEmbedCacheKey(textHash, EMBED_MODEL_REPO);
  const queryVec = _EMBED_CACHE.get(cacheKey);
  if (!queryVec) return [];

  const hasChunk = conn.prepare('SELECT 1 FROM skill_chunks WHERE embedding IS NOT NULL LIMIT 1').get();
  if (!hasChunk) return [];

  const vecChunks = scanNearestChunks(conn, queryVec, candidateK);
  const seen = new Set<string>();
  const vecSkillNames: string[] = [];
  for (const [sName] of vecChunks) {
    if (!seen.has(sName)) {
      seen.add(sName);
      vecSkillNames.push(sName);
    }
  }
  return vecSkillNames;
}

function promoteExactSkillMatches(conn: BackfillConnectionLike, candidateSkills: string[], cleanQ: string): string[] {
  let list = candidateSkills;
  try {
    const exactRow = conn.prepare(
      "SELECT name FROM skills WHERE LOWER(name) = ? OR LOWER(skill_name) = ? ORDER BY CASE WHEN LOWER(name) = ? THEN 0 WHEN type = 'skill' THEN 1 ELSE 2 END LIMIT 1"
    ).get(cleanQ, cleanQ, cleanQ);
    const exactRowName = exactRow && typeof exactRow.name === 'string' ? exactRow.name : '';
    if (exactRowName) {
      list = [exactRowName, ...list.filter((s) => s !== exactRowName)];
    }
  } catch (err) { swallow(err, 'vector_search#promoteExactSkillMatches'); }

  const exactIdx = list.findIndex((s) => s.toLowerCase() === cleanQ);
  if (exactIdx > 0) {
    const exactName = list[exactIdx];
    list.splice(exactIdx, 1);
    list.unshift(exactName);
  }
  return list;
}

function _canonicalBaseName(name: string): string {
  return String(name || '').toLowerCase().replace(/@(?:global-generic|proj-[^/\s]+)/gi, '');
}

function _matchTier(item: SkillSearchResult, cleanQ: string): number {
  const nameLower = String(item.name || '').toLowerCase();
  const baseLower = _canonicalBaseName(nameLower);
  const skillLower = String(item.skill_name || '').toLowerCase();
  const cleanSlug = cleanQ.replace(/\s+/g, '-');
  if (
    nameLower === cleanQ ||
    baseLower === cleanQ ||
    baseLower.endsWith(`/${cleanQ}`) ||
    (cleanSlug && (nameLower === cleanSlug || baseLower === cleanSlug || baseLower.endsWith(`/${cleanSlug}`))) ||
    (item.type === 'skill' && Boolean(skillLower) && (skillLower === cleanQ || (cleanSlug && skillLower === cleanSlug)))
  ) {
    return 0;
  }
  if (
    cleanQ.length >= 2 &&
    (nameLower.startsWith(`${cleanQ}/`) ||
      baseLower.startsWith(`${cleanQ}/`) ||
      nameLower.startsWith(cleanQ) ||
      baseLower.startsWith(cleanQ))
  ) {
    return 1;
  }
  return 2;
}

function sortSkillSearchResults(results: SkillSearchResult[], cleanQ: string): void {
  results.sort((a, b) => {
    const tierA = _matchTier(a, cleanQ);
    const tierB = _matchTier(b, cleanQ);
    if (tierA !== tierB) return tierA - tierB;
    const scoreA = Number(a.score || 0);
    const scoreB = Number(b.score || 0);
    if (Math.abs(scoreB - scoreA) >= 0.02) {
      return scoreB - scoreA;
    }
    if (a.type === 'skill' && b.type === 'reference') return -1;
    if (a.type === 'reference' && b.type === 'skill') return 1;
    return scoreB - scoreA;
  });
}

function findSkillSemantic(
  conn: BackfillConnectionLike, query: string, topK = getSkillTopK(), candidateK = getSkillCandidateK()
): SkillSearchResult[] {
  if (!query || !query.trim()) return [];

  const explicitDiscipline = queryExplicitlyTargetsDisciplineSkill(query);
  const ftsEntries = searchFtsSkillEntries(conn, query, candidateK);
  const ftsSkillNames = ftsEntries.map((e) => e.name);
  const ftsScoreMap = new Map(ftsEntries.map((e) => [e.name, e.ftsScore]));
  const vecSkillNames = scanCachedVectorSkills(conn, query, candidateK);
  const fusedRaw = reciprocalRankFusion([vecSkillNames, ftsSkillNames], 60);
  const fused = fusedRaw
    .map(([name, rrfScore]): [string, number] => {
      const ftsBoost = ftsScoreMap.get(name) || 0;
      let combined = rrfScore * 30 + ftsBoost * 0.25;
      if (!explicitDiscipline && isSoulBoundDisciplineSkill(name)) combined *= 0.2;
      return [name, combined];
    })
    .sort((a, b) => b[1] - a[1]);

  const cleanQ = query.trim().toLowerCase();
  const candidateSkills = promoteExactSkillMatches(conn, fused.slice(0, candidateK).map((x) => x[0]), cleanQ);
  if (!candidateSkills.length) return [];

  const scoreLookup = new Map(fused);
  const maxFused = fused[0]?.[1] || 1;

  const placeholders = candidateSkills.map(() => '?').join(',');
  const skillRows = conn.prepare(`
    SELECT name, skill_name, type, tags, content, file_path, byte_size, line_count
    FROM skills
    WHERE name IN (${placeholders})
  `).all(...candidateSkills);

  const rowMap = new Map<string, Record<string, unknown>>();
  for (const r of skillRows) rowMap.set(String(r.name || ''), r);

  const results: SkillSearchResult[] = [];
  for (let i = 0; i < candidateSkills.length; i++) {
    const sName = candidateSkills[i];
    const r = rowMap.get(sName);
    if (!r) continue;
    const rawScore = scoreLookup.get(sName);
    const normScore = rawScore !== undefined
      ? Math.max(0.01, Math.min(0.99, Number((rawScore / maxFused).toFixed(3))))
      : (i === 0 ? 1.0 : Math.max(0.01, Number((0.95 - i * 0.04).toFixed(3))));
    results.push(Object.assign({}, r, { name: String(r.name || ''), score: normScore }));
  }

  sortSkillSearchResults(results, cleanQ);
  return results.slice(0, topK);
}

function recordVectorChunkHit(hit: ChunkTuple, vecSkillMap: Map<string, VecSkillEntry>, vecSkillNames: string[]): void {
  const [sName, , cText, sim] = hit;
  if (vecSkillMap.has(sName)) return;
  vecSkillMap.set(sName, {
    similarity: Number(sim.toFixed(4)),
    rank: vecSkillNames.length + 1,
    chunkText: (cText || '').slice(0, 200)
  });
  vecSkillNames.push(sName);
}

function processNearestVectorChunks(nearestChunks: ChunkTuple[], vecSkillMap: Map<string, VecSkillEntry>, vecSkillNames: string[]): void {
  for (const hit of nearestChunks) {
    recordVectorChunkHit(hit, vecSkillMap, vecSkillNames);
  }
}

async function collectHybridVectorMap(
  conn: BackfillConnectionLike, cleanQuery: string, candidateK: number, deadlineMs?: number
): Promise<{ vecSkillMap: Map<string, VecSkillEntry>; vecSkillNames: string[] }> {
  const vecSkillMap = new Map<string, VecSkillEntry>();
  const vecSkillNames: string[] = [];
  if (!isSemanticSearchEnabled()) return { vecSkillMap, vecSkillNames };
  _throwIfDeadlineExpired(deadlineMs);
  let hasChunkRow: Record<string, unknown> | undefined;
  try {
    hasChunkRow = conn.prepare('SELECT 1 FROM skill_chunks WHERE embedding IS NOT NULL LIMIT 1').get();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/no such table/i.test(message)) return { vecSkillMap, vecSkillNames };
    throw err;
  }
  if (!hasChunkRow) return { vecSkillMap, vecSkillNames };
  _throwIfDeadlineExpired(deadlineMs);
  const queryVec = await embedText(cleanQuery, deadlineMs && deadlineMs > 0 ? { deadlineMs } : {});
  if (!queryVec) return { vecSkillMap, vecSkillNames };
  _throwIfDeadlineExpired(deadlineMs);
  const nearestChunks = scanNearestChunks(conn, queryVec, candidateK);
  processNearestVectorChunks(nearestChunks, vecSkillMap, vecSkillNames);
  return { vecSkillMap, vecSkillNames };
}

function recordLikeFallbackHit(r: Record<string, unknown>, idx: number, ftsSkillMap: Map<string, FtsSkillEntry>, ftsSkillNames: string[]): void {
  const name = String(r.name || '');
  if (!name || ftsSkillMap.has(name)) return;
  ftsSkillMap.set(name, { rank: idx + 1, bm25: 0 });
  ftsSkillNames.push(name);
}

function collectHybridFtsMap(
  conn: BackfillConnectionLike, cleanQuery: string, candidateK: number
): { ftsSkillMap: Map<string, FtsSkillEntry>; ftsSkillNames: string[] } {
  const ftsSkillMap = new Map<string, FtsSkillEntry>();
  const ftsSkillNames: string[] = [];
  const ftsNames = searchFtsSkills(conn, cleanQuery, candidateK);
  for (let i = 0; i < ftsNames.length; i++) {
    ftsSkillMap.set(ftsNames[i], { rank: i + 1, bm25: 0 });
    ftsSkillNames.push(ftsNames[i]);
  }
  if (ftsSkillNames.length === 0) {
    const likeRows = collectLikeFallbackRows(conn, cleanQuery, candidateK);
    for (let i = 0; i < likeRows.length; i++) recordLikeFallbackHit(likeRows[i], i, ftsSkillMap, ftsSkillNames);
  }
  return { ftsSkillMap, ftsSkillNames };
}

function scoreHybridCandidate(
  sName: string, cleanQuery: string, vecSkillMap: Map<string, VecSkillEntry>, ftsSkillMap: Map<string, FtsSkillEntry>
): HybridCandidate {
  const vecInfo = vecSkillMap.get(sName);
  const ftsInfo = ftsSkillMap.get(sName);

  const rrfVec = vecInfo ? (1.0 / (60 + vecInfo.rank)) : 0;
  const rrfFts = ftsInfo ? (1.0 / (60 + ftsInfo.rank)) : 0;
  const simBoost = vecInfo && vecInfo.similarity > 0 ? vecInfo.similarity * 0.05 : 0;
  let combinedScore = rrfVec + rrfFts + simBoost;

  const lowerSName = sName.toLowerCase();
  const cleanLower = cleanQuery.toLowerCase();
  if (lowerSName === cleanLower) combinedScore += 10.0;
  else if (lowerSName.startsWith(cleanLower + '/') || lowerSName.includes(cleanLower)) combinedScore += 1.0;

  if (isSoulBoundDisciplineSkill(sName) && !queryExplicitlyTargetsDisciplineSkill(cleanQuery)) {
    combinedScore *= 0.2;
  }

  const engine = (vecInfo && ftsInfo) ? 'both' : (vecInfo ? 'vector' : 'fts5');
  return {
    name: sName,
    engine,
    score: combinedScore,
    similarity: vecInfo ? vecInfo.similarity : null,
    matched_chunk: vecInfo ? vecInfo.chunkText : null
  };
}

function loadAllSkillsBrief(conn: BackfillConnectionLike, topK: number): SkillSearchResult[] {
  const allRows = conn.prepare(`
    SELECT name, skill_name, type, tags, byte_size, line_count, file_path
    FROM skills
    ORDER BY name ASC
    LIMIT ?
  `).all(topK);
  return allRows.map((r) => ({ ...r, name: String(r.name || ''), engine: 'all', score: 1.0, similarity: null }));
}

function populateHybridSkillResults(conn: BackfillConnectionLike, topCandidates: HybridCandidate[]): SkillSearchResult[] {
  const placeholders = topCandidates.map(() => '?').join(',');
  const names = topCandidates.map((t) => t.name);
  const skillDetails = conn.prepare(`
    SELECT name, skill_name, type, tags, byte_size, line_count, file_path
    FROM skills
    WHERE name IN (${placeholders})
  `).all(...names);

  const detailsMap = new Map<string, Record<string, unknown>>();
  for (const sd of skillDetails) detailsMap.set(String(sd.name || ''), sd);

  const results: SkillSearchResult[] = [];
  for (const item of topCandidates) {
    const details = detailsMap.get(item.name);
    if (!details) continue;
    results.push({
      ...details,
      name: String(details.name || ''),
      engine: item.engine,
      score: item.normalized_score,
      similarity: item.similarity,
      matched_chunk: item.matched_chunk ?? undefined
    });
  }
  return results;
}

async function findSkillHybrid(
  conn: BackfillConnectionLike, query: string, options: FindSkillHybridOptions = {}
): Promise<SkillSearchResult[]> {
  // A skill search is bounded by the skill width, not the semantic one: falling
  // back to SEMANTIC_TOP_K (10) let the hybrid path return twice the top-5 the
  // skill contract guarantees whenever a caller passed no topK.
  const topK = options.topK || options.limit || getSkillTopK();
  const candidateK = options.candidateK || 30;
  const deadlineMs = typeof options.deadlineMs === 'number' && options.deadlineMs > 0 ? options.deadlineMs : 0;
  _throwIfDeadlineExpired(deadlineMs);
  if (!query || !query.trim()) return loadAllSkillsBrief(conn, topK);

  const cleanQuery = query.trim();
  const { vecSkillMap, vecSkillNames } = await collectHybridVectorMap(conn, cleanQuery, candidateK, deadlineMs);
  _throwIfDeadlineExpired(deadlineMs);
  const { ftsSkillMap, ftsSkillNames } = collectHybridFtsMap(conn, cleanQuery, candidateK);

  const allCandidateNames = new Set([...vecSkillNames, ...ftsSkillNames]);
  if (allCandidateNames.size === 0) return [];

  const scoredItems: HybridCandidate[] = [];
  for (const sName of allCandidateNames) {
    const scored = scoreHybridCandidate(sName, cleanQuery, vecSkillMap, ftsSkillMap);
    if (scored) scoredItems.push(scored);
  }

  scoredItems.sort((a, b) => b.score - a.score);
  const rerankPoolSize = Math.min(scoredItems.length, Math.max(topK * 3, 12));
  const poolCandidates = scoredItems.slice(0, rerankPoolSize);
  const maxScore = poolCandidates[0]?.score || 1;
  for (const item of poolCandidates) item.normalized_score = Number((item.score / maxScore).toFixed(3));

  _throwIfDeadlineExpired(deadlineMs);
  let results = populateHybridSkillResults(conn, poolCandidates);
  const explicitDiscipline = queryExplicitlyTargetsDisciplineSkill(cleanQuery);
  const useRerank = options.rerank !== false && isSemanticSearchEnabled() && results.length > 1;
  if (useRerank) {
    _throwIfDeadlineExpired(deadlineMs);
    const rerankCap = Math.min(results.length, Math.max(topK, Number(options.rerankLimit) || 20));
    const rerankInputs = results.slice(0, rerankCap).map((r) => ({
      ...r,
      content: r.matched_chunk || [r.skill_name || r.name, r.tags].filter(Boolean).join(' — ')
    }));
    try {
      const rerankedRaw = await rerank(cleanQuery, rerankInputs, { topK: rerankCap });
      const reranked: SkillSearchResult[] = rerankedRaw.map((r) => {
        const rest = { ...r };
        delete rest.content;
        const rrScore = Number(r.rerank_score || 0);
        const baseScore = Number(r.score || 0);
        const nameStr = String(r.name || '');
        let blended = 0.55 * baseScore + 0.45 * rrScore;
        if (!explicitDiscipline && isSoulBoundDisciplineSkill(nameStr)) blended *= 0.2;
        return {
          ...rest,
          name: nameStr,
          rerank_score: rrScore,
          score: Number(blended.toFixed(3))
        };
      });
      const tail = results.slice(rerankCap).map((r) => {
        let blended = 0.55 * Number(r.score || 0);
        if (!explicitDiscipline && isSoulBoundDisciplineSkill(r.name)) blended *= 0.2;
        return {
          ...r,
          score: Number(blended.toFixed(3))
        };
      });
      results = [...reranked, ...tail];
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || 'unknown error');
      process.stderr.write(`  [Warning] Cross-encoder rerank failed: ${msg}. Returning pre-rerank hybrid results.\n`);
    }
  }

  sortSkillSearchResults(results, cleanQuery.toLowerCase());
  return results.slice(0, topK);
}

export {
  EmbeddingRuntimeUnavailableError, EmbedBudgetExceededError, DEFAULT_EMBED_CHUNK_TIMEOUT_MS,
  isSemanticSearchEnabled, getPlatformTag, getPlatformAssetInfo,
  getVendorDir, ensureVectorExtension, loadVectorExtension, initVectorTableIfSupported,
  chunkDocument, normalizeForEmbedding, hashNormalizedText, makeEmbedCacheKey,
  embedBatch, embedText, cosineSimilarity, reciprocalRankFusion, scanNearestChunks,
  findSkillSemantic, findSkillHybrid, searchFtsSkills, searchFtsSkillEntries,
  isSoulBoundDisciplineSkill, queryExplicitlyTargetsDisciplineSkill,
  indexSingleSkillChunks, backfillAllEmbeddings,
  enableLoadExtensionSafe, enableLoadExtensionSafe as enable_load_extension_safe,
  getEmbedPipeline, getRerankPipeline, getRuntimeStatus, disposePipelines, hasLoadedPipelines, resetPipelinesForTest,
  rerank, searchChunksRAG, RERANK_MODEL_REPO, EMBED_MODEL_REPO, _EMBED_CACHE
};
