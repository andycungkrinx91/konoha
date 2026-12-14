'use strict';

/**
 * Query layer: search, symbol lookup, context, impact, and related-code discovery.
 *
 * Sync methods perform lexical/graph SQLite reads; async methods (`searchAsync`,
 * `relatedAsync`) add Granite 97M semantic vectors + MiniLM L-6 cross-encoder reranking.
 */

import store = require('./store');
import { resolveRoot, prepareSearchSetup, prepareSearchSetupAsync, describeMissingRoot, type SearchSetupOptions } from './search_setup';
import provenance = require('./provenance');
import { SEARCH_SNIPPET_MAX_CHARS } from './config';
import { related, relatedAsync } from './related';
import { impact } from './impact';
import type { SqliteDatabase as Database } from '@konoha/kernel';
import { loadVectorChunker, loadVectorPipeline, type RerankDocInput } from '../host_bridges.js';
import { loadKernelSwallow } from '../workspace_bridge.js';

const swallow = loadKernelSwallow();

type SqlRow = Record<string, unknown>;

interface SearchOptions extends SearchSetupOptions {
  semantic?: boolean;
  rerank?: boolean;
  embeddingModel?: string;
}

interface SearchCandidate extends RerankDocInput {
  chunkId: unknown;
  fileId: unknown;
  rootHash?: string;
  rootPath?: string;
  relPath: string;
  relative_path: string;
  language: string;
  startLine: number;
  start_line: number;
  endLine: number;
  end_line: number;
  symbolName: string;
  symbol_name: string;
  contentHash: string;
  parserVersion: string;
  metricsJson: string;
  body: string;
  chunk_text: string;
  defRank: number;
  vectorScore: number;
  rrfNorm?: number;
  rrfScore?: number;
}

function _isSemanticUnavailableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: unknown; code?: unknown };
  return e.name === 'EmbeddingRuntimeUnavailableError' || e.code === 'EMBEDDING_RUNTIME_UNAVAILABLE';
}

/**
 * Reduces arbitrary user text to FTS5-safe prefix terms.
 *
 * Only `[a-z0-9_]` survives, so no FTS5 operator, quote, or parenthesis can be
 * constructed from input. Terms are ANDed rather than ORed: FTS5's default OR
 * would rank a one-word match above a full-phrase match.
 */
function _terms(query: unknown): string[] {
  return String(query || '')
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length > 1)
    .slice(0, 12);
}

function toFtsQuery(query: unknown): string | null {
  const terms = _terms(query);
  if (terms.length === 0) return null;
  return terms.map((t) => `"${t}"*`).join(' AND ');
}

function toFtsOrQuery(query: unknown): string | null {
  const terms = _terms(query);
  if (terms.length === 0) return null;
  return terms.map((t) => `"${t}"*`).join(' OR ');
}

function _snippet(body: unknown): string {
  const text = String(body || '');
  return text.length > SEARCH_SNIPPET_MAX_CHARS
    ? `${text.slice(0, SEARCH_SNIPPET_MAX_CHARS)}\n…`
    : text;
}

function _queryFtsChunks(conn: Database, params: { ftsExpr: string; terms: string[]; rootHash: string | null; contentKind: string | null; limit: number }): SqlRow[] {
  const { ftsExpr, terms, rootHash, contentKind, limit } = params;
  // bm25 alone ranks by term frequency, so a file that mentions an
  // identifier forty times in comments beats the file that defines it.
  // A chunk anchored on a symbol with the same name is the definition;
  // that outranks any mention, and bm25 orders within each group.
  const defSql = terms.length > 0
    ? `EXISTS (SELECT 1 FROM code_symbols s WHERE s.file_id = c.file_id
         AND (c.symbol_id = s.id OR (s.start_line >= c.start_line AND s.start_line <= c.end_line))
         AND lower(s.name) IN (${terms.map(() => '?').join(',')}))`
    : '0';
  const whereExtra = [
    rootHash ? 'AND c.root_hash = ?' : '',
    contentKind ? 'AND f.content_kind = ?' : ''
  ].filter(Boolean).join('\n      ');
  const sql = `
    SELECT c.id, c.root_hash, r.root_path, c.rel_path, c.language, c.start_line, c.end_line, c.body,
           f.id AS file_id, f.content_hash, f.parser_version, f.metrics_json,
           s.name AS symbol_name,
           bm25(code_chunks_fts, 10.0, 4.0, 1.0) AS score,
           CASE WHEN ${defSql} THEN 0 ELSE 1 END AS def_rank
    FROM code_chunks_fts
    JOIN code_chunks c ON c.id = code_chunks_fts.rowid
    JOIN code_files f ON f.id = c.file_id
    LEFT JOIN code_index_roots r ON r.root_hash = c.root_hash
    LEFT JOIN code_symbols s ON s.id = c.symbol_id
    WHERE code_chunks_fts MATCH ?
      ${whereExtra}
    ORDER BY def_rank ASC, score ASC, c.rel_path ASC, c.start_line ASC
    LIMIT ?`;
  const sqlParams: unknown[] = [...terms, ftsExpr];
  if (rootHash) sqlParams.push(rootHash);
  if (contentKind) sqlParams.push(contentKind);
  sqlParams.push(limit);
  return conn.prepare(sql).all(...sqlParams);
}

function _queryLikeChunks(conn: Database, query: string, rootHash: string | null, limit: number, contentKind: string | null = null): SqlRow[] {
  const escaped = query.trim().toLowerCase().replace(/[\\%_]/g, '\\$&');
  const like = `%${escaped}%`;
  const whereExtra = [
    rootHash ? 'AND c.root_hash = ?' : '',
    contentKind ? 'AND f.content_kind = ?' : ''
  ].filter(Boolean).join('\n      ');
  const sql = `
    SELECT c.id, c.file_id, c.root_hash, r.root_path, c.rel_path, c.language, c.start_line, c.end_line, c.body,
           f.content_hash, f.parser_version, f.metrics_json,
           s.name AS symbol_name
    FROM code_chunks c
    JOIN code_files f ON f.id = c.file_id
    LEFT JOIN code_index_roots r ON r.root_hash = c.root_hash
    LEFT JOIN code_symbols s ON s.id = c.symbol_id
    WHERE lower(c.body) LIKE ? ESCAPE '\\'
      ${whereExtra}
    ORDER BY c.rel_path ASC, c.start_line ASC
    LIMIT ?`;
  const sqlParams: unknown[] = [like];
  if (rootHash) sqlParams.push(rootHash);
  if (contentKind) sqlParams.push(contentKind);
  sqlParams.push(limit);
  return conn.prepare(sql).all(...sqlParams);
}

/**
 * Full-text search over indexed chunks.
 *
 * When FTS5 is unavailable the function degrades to a `LIKE` scan and sets
 * `degraded: true` rather than failing — a slow answer beats no answer, but
 * the caller is told which one it got.
 */
function search(options: SearchOptions = {}): Record<string, unknown> {
  const vectorPipeline = loadVectorPipeline();
  const semState = provenance.classifySemanticStatus({
    enabled: vectorPipeline.isSemanticSearchEnabled() && (options.semantic !== false || options.rerank !== false),
    runtime: vectorPipeline.getRuntimeStatus()
  });
  const setup = prepareSearchSetup(options, semState.semanticStatus);
  if (setup.earlyReturn) return { ...setup.earlyReturn };
  const { query, conn, limit, contentKind, root, rootHash } = setup;

  const ftsQuery = toFtsQuery(query);
  const terms = _terms(query);
  const snapshot = root ? provenance.buildSnapshotMetadata(root) : null;
  let degraded = false;
  let rows: SqlRow[] | null = null;
  if (ftsQuery && store.ftsAvailable(conn)) {
    try {
      rows = _queryFtsChunks(conn, { ftsExpr: ftsQuery, terms, rootHash, contentKind, limit });
    } catch (err) {
      swallow(err, 'code_intel_query#search_fts');
      rows = null;
    }
  }
  if (!rows) {
    degraded = true;
    rows = _queryLikeChunks(conn, query, rootHash, limit, contentKind);
  }
  return {
    query,
    degraded,
    semantic_status: semState.semanticStatus,
    semantic_applied: false,
    reranked: false,
    ...(snapshot ? { snapshot } : {}),
    ...(root && root.status === 'stale' ? { index_incomplete: true } : {}),
    total: rows.length,
    hits: rows.map((r) => provenance.formatSyncHit(r, degraded ? 0 : Number(r.score), _snippet(r.body)))
  };
}

function _recordSearchCandidate(candMap: Map<string, SearchCandidate>, key: string, row: Partial<SearchCandidate>): SearchCandidate {
  const existing = candMap.get(key);
  if (existing) {
    if (row.vectorScore !== undefined) existing.vectorScore = row.vectorScore;
    if (row.defRank === 0) existing.defRank = 0;
    if (!existing.rootHash && row.rootHash) existing.rootHash = row.rootHash;
    if (!existing.rootPath && row.rootPath) existing.rootPath = row.rootPath;
    return existing;
  }
  const relPath = String(row.relPath || '');
  const startLine = Number(row.startLine || 0);
  const endLine = Number(row.endLine || 0);
  const symbolName = String(row.symbolName || '');
  const body = String(row.body || '');
  const entry: SearchCandidate = {
    chunkId: row.chunkId,
    fileId: row.fileId,
    ...(row.rootHash ? { rootHash: row.rootHash } : {}),
    ...(row.rootPath ? { rootPath: row.rootPath } : {}),
    relPath,
    relative_path: relPath,
    language: String(row.language || ''),
    startLine,
    start_line: startLine,
    endLine,
    end_line: endLine,
    symbolName,
    symbol_name: symbolName,
    contentHash: String(row.contentHash || ''),
    parserVersion: String(row.parserVersion || ''),
    metricsJson: String(row.metricsJson || '{}'),
    body,
    chunk_text: body,
    defRank: row.defRank ?? 1,
    vectorScore: row.vectorScore || 0
  };
  candMap.set(key, entry);
  return entry;
}

function _collectGraphConnectedFileIds(conn: Database, seedFileIds: unknown[]): Set<unknown> {
  const neighbors = new Set<unknown>();
  if (!seedFileIds.length) return neighbors;
  const edgeStmt = conn.prepare(`
    SELECT source_file_id, target_file_id FROM code_edges
    WHERE (source_file_id = ? OR target_file_id = ?) AND target_file_id IS NOT NULL
  `);
  for (const fid of seedFileIds.slice(0, 3)) {
    for (const row of edgeStmt.all(fid, fid)) {
      if (row.source_file_id !== fid) neighbors.add(row.source_file_id);
      if (row.target_file_id !== fid) neighbors.add(row.target_file_id);
    }
  }
  return neighbors;
}

function _collectLexicalLists(conn: Database, query: string, rootHash: string | null, candidateK: number, contentKind: string | null = null): {
  strictRows: SqlRow[];
  relaxedRows: SqlRow[];
  likeRows: SqlRow[];
  degradedLexical: boolean;
} {
  const ftsStrict = toFtsQuery(query);
  const ftsRelaxed = toFtsOrQuery(query);
  const terms = _terms(query);
  let strictRows: SqlRow[] = [];
  let relaxedRows: SqlRow[] = [];
  let degradedLexical = false;

  if (ftsStrict && store.ftsAvailable(conn)) {
    try {
      strictRows = _queryFtsChunks(conn, { ftsExpr: ftsStrict, terms, rootHash, contentKind, limit: candidateK });
      if (ftsRelaxed && (terms.length > 1 || strictRows.length < candidateK)) {
        relaxedRows = _queryFtsChunks(conn, { ftsExpr: ftsRelaxed, terms, rootHash, contentKind, limit: candidateK });
      }
      return { strictRows, relaxedRows, likeRows: [], degradedLexical };
    } catch (err) {
      swallow(err, 'code_intel_query#collectLexicalLists');
      degradedLexical = true;
    }
  } else {
    degradedLexical = !store.ftsAvailable(conn);
  }
  const likeRows = _queryLikeChunks(conn, query, rootHash, candidateK, contentKind);
  return { strictRows, relaxedRows, likeRows, degradedLexical };
}

function _addRowListToRank<T>(candMap: Map<string, SearchCandidate>, rows: T[], mapper: (row: T) => Partial<SearchCandidate>): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const norm = mapper(r);
    const key = String(norm.chunkId);
    _recordSearchCandidate(candMap, key, norm);
    if (!seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  }
  return keys;
}

function _finalizeAsyncSearch({
  query, root, envEnabled, wantSemantic, wantRerank, runtime, lex, vecCount, semanticFailed, semanticReason, didRerank, hits
}: {
  query: string;
  root: SqlRow | null;
  envEnabled: boolean;
  wantSemantic: boolean;
  wantRerank: boolean;
  runtime: SqlRow | null;
  lex: { degradedLexical: boolean };
  vecCount: number;
  semanticFailed: boolean;
  semanticReason: string | null;
  didRerank: boolean;
  hits: unknown[];
}): Record<string, unknown> {
  const snapshot = root ? provenance.buildSnapshotMetadata(root) : null;
  const outcome = provenance.classifySemanticStatus({
    enabled: envEnabled && (wantSemantic || wantRerank),
    runtime,
    semanticFailed,
    failureReason: semanticReason
  });
  return {
    query,
    degraded: (lex.degradedLexical && vecCount === 0) || outcome.semanticDegraded,
    semantic_status: outcome.semanticStatus,
    semantic_applied: vecCount > 0,
    reranked: didRerank,
    ...(snapshot ? { snapshot } : {}),
    // `stale` means the pass finished short of the tree: the file cap was hit or
    // directories were unreadable. Saying so beats an empty result that looks
    // like a successful search over a small repo.
    ...(root && root.status === 'stale' ? { index_incomplete: true } : {}),
    ...(outcome.reason ? { reason: outcome.reason } : {}),
    total: hits.length,
    hits
  };
}

/**
 * Hybrid AST/FTS5 + Granite 97M semantic + graph RRF + MiniLM L-6 reranked search.
 */
async function searchAsync(options: SearchOptions = {}): Promise<Record<string, unknown>> {
  const vectorPipeline = loadVectorPipeline();
  const wantSemantic = options.semantic !== false;
  const wantRerank = options.rerank !== false;
  const envEnabled = vectorPipeline.isSemanticSearchEnabled();
  const runtime = envEnabled && (wantSemantic || wantRerank) ? vectorPipeline.getRuntimeStatus() : null;
  const baseSem = provenance.classifySemanticStatus({ enabled: envEnabled && (wantSemantic || wantRerank), runtime });
  const setup = await prepareSearchSetupAsync(options, baseSem.semanticStatus);
  if (setup.earlyReturn) return { ...setup.earlyReturn };
  const { query, conn, limit, contentKind, root, rootHash } = setup;
  const candidateK = Math.max(limit * 3, 40);

  const rootPathByHash = new Map<string, string>();
  if (root && root.root_hash && typeof root.root_path === 'string') {
    rootPathByHash.set(String(root.root_hash), root.root_path);
  } else {
    for (const rr of store.listRoots(conn)) {
      if (rr.root_hash && typeof rr.root_path === 'string') {
        rootPathByHash.set(String(rr.root_hash), rr.root_path);
      }
    }
  }

  const lex = _collectLexicalLists(conn, query, rootHash, candidateK, contentKind);
  const candMap = new Map<string, SearchCandidate>();
  const mapSqlRow = (r: SqlRow): Partial<SearchCandidate> => {
    const rh = String(r.root_hash || rootHash || '');
    const rp = String(r.root_path || rootPathByHash.get(rh) || '');
    return {
      chunkId: r.id,
      fileId: r.file_id,
      rootHash: rh,
      rootPath: rp,
      relPath: String(r.rel_path || ''),
      language: String(r.language || ''),
      startLine: Number(r.start_line || 0),
      endLine: Number(r.end_line || 0),
      symbolName: String(r.symbol_name || ''),
      contentHash: String(r.content_hash || ''),
      parserVersion: String(r.parser_version || ''),
      metricsJson: String(r.metrics_json || '{}'),
      body: String(r.body || ''),
      defRank: r.def_rank !== undefined ? Number(r.def_rank) : 1
    };
  };

  const rankLists: string[][] = [];
  const strictKeys = _addRowListToRank(candMap, lex.strictRows, mapSqlRow);
  if (strictKeys.length > 0) rankLists.push(strictKeys);
  const relaxedKeys = _addRowListToRank(candMap, lex.relaxedRows.length > 0 ? lex.relaxedRows : lex.likeRows, mapSqlRow);
  if (relaxedKeys.length > 0) rankLists.push(relaxedKeys);

  let semanticFailed = false;
  let semanticReason: string | null = null;
  if (envEnabled && wantSemantic && runtime && !runtime.available) {
    semanticFailed = true;
    semanticReason = String(runtime.reason || 'semantic runtime unavailable');
  }

  let vecCount = 0;
  if (envEnabled && wantSemantic && runtime && runtime.available) {
    const modelRepo = options.embeddingModel || vectorPipeline.EMBED_MODEL_REPO;
    try {
      const queryVec = await vectorPipeline.embedText(String(query), { modelRepo });
      const vecRows = store.searchVectorCandidates(conn, rootHash, queryVec, { model: modelRepo, limit: candidateK, contentKind });
      vecCount = vecRows.length;
      const vecKeys = _addRowListToRank(candMap, vecRows, (v) => {
        const rh = String(v.rootHash || rootHash || '');
        const rp = String(v.rootPath || rootPathByHash.get(rh) || '');
        return {
          chunkId: v.chunkId,
          fileId: v.fileId,
          rootHash: rh,
          rootPath: rp,
          relPath: String(v.relPath || ''),
          language: String(v.language || ''),
          startLine: Number(v.startLine || 0),
          endLine: Number(v.endLine || 0),
          symbolName: v.symbolName || '',
          contentHash: v.contentHash || '',
          parserVersion: v.parserVersion || '',
          metricsJson: v.metricsJson || '{}',
          body: String(v.body || ''),
          vectorScore: Number(v.score)
        };
      });
      if (vecKeys.length > 0) rankLists.push(vecKeys);
    } catch (err) {
      if (!_isSemanticUnavailableError(err)) throw err;
      semanticFailed = true;
      semanticReason = err instanceof Error ? err.message : String(err);
    }
  }

  const seedFileIds = Array.from(new Set(lex.strictRows.map((r) => r.file_id)));
  const graphNeighborIds = _collectGraphConnectedFileIds(conn, seedFileIds);
  const structKeys = Array.from(candMap.entries())
    .filter(([, c]) => c.defRank === 0 || graphNeighborIds.has(c.fileId))
    .map(([k]) => k);
  if (structKeys.length > 0) rankLists.push(structKeys);

  if (rankLists.length === 0) {
    return _finalizeAsyncSearch({
      query, root, envEnabled, wantSemantic, wantRerank, runtime, lex, vecCount,
      semanticFailed, semanticReason, didRerank: false, hits: []
    });
  }

  const fused = loadVectorChunker().reciprocalRankFusion(rankLists, 60).slice(0, Math.max(limit * 3, 25));
  const maxRrf = fused[0][1] || 1;
  const pool: SearchCandidate[] = [];
  for (const [key, rrfScore] of fused) {
    const item = candMap.get(key);
    if (!item) continue;
    pool.push({ ...item, rrfNorm: rrfScore / maxRrf, rrfScore: Number(rrfScore.toFixed(6)) });
  }

  const rerankModel = runtime && typeof runtime.rerankModel === 'object' && runtime.rerankModel !== null
    ? (runtime.rerankModel as { cached?: boolean })
    : null;
  const rerankCapable = Boolean(envEnabled && wantRerank && runtime && runtime.available && (!runtime.offline || (rerankModel && rerankModel.cached)));
  if (envEnabled && wantRerank && !semanticFailed && !rerankCapable) {
    semanticFailed = true;
    semanticReason = String((runtime && runtime.reason) || 'rerank runtime unavailable');
  }
  let didRerank = false;
  let hits: unknown[] | null = null;
  if (rerankCapable && pool.length > 0 && !semanticFailed) {
    try {
      const reranked = await vectorPipeline.rerank(String(query), pool, { topK: pool.length });
      didRerank = true;
      hits = reranked
        .map((r) => ({
          row: r,
          blended: Number((0.55 * Number(r.rrfNorm || 0) + 0.45 * Number(r.rerank_score || 0)).toFixed(6)),
          rr: Number(r.rerank_score || 0)
        }))
        .sort((a, b) => b.blended - a.blended || b.rr - a.rr)
        .slice(0, limit)
        .map(({ row, blended, rr }) => provenance.formatAsyncHit(row, blended, rr, _snippet(row.body)));
    } catch (err) {
      if (!_isSemanticUnavailableError(err)) throw err;
      semanticFailed = true;
      semanticReason = err instanceof Error ? err.message : String(err);
    }
  }
  if (!hits) {
    hits = pool.slice(0, limit).map((r) => provenance.formatAsyncHit(
      r,
      lex.degradedLexical && vecCount === 0 ? 0 : (r.rrfScore || 0),
      0,
      _snippet(r.body)
    ));
  }

  return _finalizeAsyncSearch({
    query, root, envEnabled, wantSemantic, wantRerank, runtime, lex, vecCount,
    semanticFailed, semanticReason, didRerank, hits
  });
}

/**
 * Symbol lookup by exact name. Returns every definition, each marked
 * `ambiguous` when more than one file defines the same name, so the caller can
 * choose instead of receiving a silently wrong pick.
 */
function findSymbol(options: { name?: unknown; conn?: Database; rootPath?: string; limit?: number } = {}): Record<string, unknown> {
  const name = String(options.name || '').trim();
  if (!name) return { name: '', symbols: [], ambiguous: false };
  const conn = options.conn || store.openConnection();
  const root = options.rootPath ? resolveRoot(conn, options.rootPath) : null;
  if (options.rootPath && !root) {
    return { name, symbols: [], ambiguous: false, error: describeMissingRoot(conn, options.rootPath) };
  }
  const rows = root
    ? conn.prepare(`SELECT s.*, f.rel_path, f.content_hash, f.parser_version, f.metrics_json, r.root_path
        FROM code_symbols s
        JOIN code_files f ON f.id = s.file_id
        LEFT JOIN code_index_roots r ON r.root_hash = s.root_hash
        WHERE s.name = ? AND s.root_hash = ?
        ORDER BY f.rel_path ASC, s.root_hash ASC, s.start_line ASC`).all(name, root.root_hash)
    : conn.prepare(`SELECT s.*, f.rel_path, f.content_hash, f.parser_version, f.metrics_json, r.root_path
        FROM code_symbols s
        JOIN code_files f ON f.id = s.file_id
        LEFT JOIN code_index_roots r ON r.root_hash = s.root_hash
        WHERE s.name = ?
        ORDER BY f.rel_path ASC, s.root_hash ASC, s.start_line ASC`).all(name);

  const files = new Set(
    rows.map((r) => (
      r.file_id !== undefined && r.file_id !== null
        ? `file:${String(r.file_id)}`
        : `${String(r.root_hash || '')}:${String(r.rel_path || '')}`
    ))
  );
  const snapshot = root ? provenance.buildSnapshotMetadata(root) : null;
  return {
    name,
    ambiguous: files.size > 1,
    candidateCount: rows.length,
    ...(snapshot ? { snapshot } : {}),
    ...(root && root.status === 'stale' ? { index_incomplete: true } : {}),
    symbols: rows.map((r) => ({
      name: r.name,
      kind: r.kind,
      parentName: r.parent_name,
      relPath: r.rel_path,
      ...(r.root_hash ? { rootHash: String(r.root_hash) } : {}),
      ...(r.root_path ? { rootPath: String(r.root_path) } : {}),
      language: r.language,
      startLine: r.start_line,
      endLine: r.end_line,
      signature: r.signature,
      ...provenance.buildHitProvenance(r)
    }))
  };
}

/** Returns the indexed source for one file, or for a line window inside it. */
function getContext(options: { relPath?: string; conn?: Database; rootPath?: string; startLine?: unknown; endLine?: unknown } = {}): Record<string, unknown> {
  const relPath = options.relPath;
  if (!relPath) return { relPath: '', text: '', error: 'relPath is required' };
  const conn = options.conn || store.openConnection();
  const root = options.rootPath ? resolveRoot(conn, options.rootPath) : null;
  if (options.rootPath && !root) {
    return { relPath, text: '', error: describeMissingRoot(conn, options.rootPath) };
  }
  const file = root
    ? conn.prepare('SELECT * FROM code_files WHERE root_hash = ? AND rel_path = ?').get(root.root_hash, relPath)
    : conn.prepare('SELECT * FROM code_files WHERE rel_path = ? ORDER BY indexed_at DESC LIMIT 1').get(relPath);
  if (!file) return { relPath, text: '', error: `not indexed: ${relPath}` };

  // No window requested means the whole file, not the first line: a caller that
  // names a file and no range is asking "show me this file".
  const hasWindow = options.startLine !== undefined || options.endLine !== undefined;
  const startLine = hasWindow ? Math.max(1, Number(options.startLine) || 1) : 1;
  const endLine = hasWindow ? Math.max(startLine, Number(options.endLine) || startLine) : Number(file.line_count || 1);
  const chunks = hasWindow
    ? conn.prepare(`SELECT start_line, end_line, body FROM code_chunks
        WHERE file_id = ? AND end_line >= ? AND start_line <= ?
        ORDER BY start_line ASC`).all(file.id, startLine, endLine)
    : conn.prepare(`SELECT start_line, end_line, body FROM code_chunks
        WHERE file_id = ? ORDER BY start_line ASC`).all(file.id);

  const assembled = provenance.assembleContextText(chunks, hasWindow, startLine, endLine);
  const rootRow = root || conn.prepare('SELECT * FROM code_index_roots WHERE root_hash = ?').get(file.root_hash);
  return {
    relPath,
    ...(file.root_hash ? { rootHash: String(file.root_hash) } : {}),
    ...(rootRow && typeof rootRow.root_path === 'string' && rootRow.root_path ? { rootPath: rootRow.root_path } : {}),
    language: file.language,
    startLine: assembled.actualStart,
    endLine: assembled.actualEnd,
    outOfRange: assembled.outOfRange,
    truncated: assembled.truncated,
    ...provenance.buildHitProvenance(file),
    ...(rootRow ? { snapshot: provenance.buildSnapshotMetadata(rootRow) } : {}),
    text: assembled.text
  };
}

function status(options: { conn?: Database; rootPath?: string } = {}): { roots: SqlRow[] } {
  const conn = options.conn || store.openConnection();
  const enrichRoot = (r: SqlRow): SqlRow => {
    const snap = provenance.buildSnapshotMetadata(r);
    return snap ? { ...r, snapshot_consistent: snap.snapshot_consistent, stale_head: snap.stale_head, current_head_sha: snap.current_head_sha } : r;
  };
  if (options.rootPath) {
    // Read-only by contract: `status` reports what is indexed. Indexing here
    // would resurrect a root that `code_remove` just cleared.
    const root = store.getRoot(conn, options.rootPath);
    return root ? { roots: [enrichRoot(root)] } : { roots: [] };
  }
  return { roots: store.listRoots(conn).map(enrichRoot) };
}

export {
  toFtsQuery,
  toFtsOrQuery,
  search,
  searchAsync,
  findSymbol,
  getContext,
  impact,
  related,
  relatedAsync,
  status
};
