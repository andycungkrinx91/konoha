/**
 * Bounded LRU vector slab cache and keyset-paged cosine scanner for `code_chunks`.
 *
 * Prevents unbounded process RSS growth on large repositories by capping cached
 * roots/chunks/bytes and streaming SQLite pages when a root exceeds cache caps.
 */

const VECTOR_SLAB_MAX_ROOTS = 4;
const VECTOR_SLAB_MAX_CHUNKS_PER_ROOT = 16384;
const VECTOR_SLAB_MAX_BYTES = 64 * 1024 * 1024;
const VECTOR_SCAN_PAGE_SIZE = 2048;

export interface VectorSlabMeta {
  chunkId: unknown;
  rootHash?: string;
  rootPath?: string;
  fileId: unknown;
  relPath: unknown;
  language: unknown;
  startLine: unknown;
  endLine: unknown;
  chunkKind: unknown;
  contentKind: string;
  symbolName: string;
  contentHash: string;
  parserVersion: string;
  metricsJson: string;
  body: unknown;
}

export interface VectorSlab {
  model: unknown;
  dim: number;
  count: number;
  vectors: Float32Array;
  meta: VectorSlabMeta[];
  estimatedBytes: number;
}

export interface ScoredCandidate extends VectorSlabMeta {
  score: number;
}

interface VectorRow {
  chunk_id: unknown;
  root_hash?: unknown;
  root_path?: unknown;
  file_id: unknown;
  rel_path: unknown;
  language: unknown;
  start_line: unknown;
  end_line: unknown;
  chunk_kind: unknown;
  body: unknown;
  embedding: Buffer | Uint8Array;
  symbol_name?: string;
  content_kind?: string;
  content_hash?: string;
  parser_version?: string;
  metrics_json?: string;
}

export interface VectorCacheStatementLike {
  all: (...params: unknown[]) => Record<string, unknown>[];
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
}

export interface VectorCacheConnLike {
  prepare: (sql: string) => VectorCacheStatementLike;
}

export interface ExcludeSetLike {
  has: (value: unknown) => boolean;
}

export interface VectorSearchOptions {
  maxRoots?: number;
  maxChunksPerRoot?: number;
  maxCacheBytes?: number;
  pageSize?: number;
  excludeFileIds?: ExcludeSetLike | null;
  contentKind?: string | null;
  model?: unknown;
  limit?: number;
  [key: string]: unknown;
}

const vectorSlabs = new Map<string, VectorSlab>();

function invalidateVectorSlab(rootHash: string | null = null): void {
  if (rootHash) vectorSlabs.delete(rootHash);
  else vectorSlabs.clear();
}

function toUnitFloat32(raw: ArrayLike<number> | Float32Array): Float32Array {
  const vec = raw instanceof Float32Array ? raw : new Float32Array(raw);
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) normSq += vec[i] * vec[i];
  if (Math.abs(normSq - 1) <= 1e-3 || normSq <= 0) return vec;
  const inv = 1 / Math.sqrt(normSq);
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] * inv;
  return out;
}

function totalCachedBytes(): number {
  let sum = 0;
  for (const s of vectorSlabs.values()) sum += s.estimatedBytes || 0;
  return sum;
}

function evictIfNeeded(incomingBytes: number, maxRoots: number, maxBytes: number): void {
  while (vectorSlabs.size > 0 && (vectorSlabs.size >= maxRoots || totalCachedBytes() + incomingBytes > maxBytes)) {
    const oldestKey = vectorSlabs.keys().next().value;
    if (oldestKey !== undefined) vectorSlabs.delete(oldestKey);
  }
}

function toVectorRow(r: Record<string, unknown>): VectorRow | null {
  const emb = r.embedding;
  if (!(emb instanceof Uint8Array)) return null;
  return {
    chunk_id: r.chunk_id,
    root_hash: r.root_hash,
    root_path: r.root_path,
    file_id: r.file_id,
    rel_path: r.rel_path,
    language: r.language,
    start_line: r.start_line,
    end_line: r.end_line,
    chunk_kind: r.chunk_kind,
    body: r.body,
    embedding: emb,
    symbol_name: typeof r.symbol_name === 'string' ? r.symbol_name : undefined,
    content_kind: typeof r.content_kind === 'string' ? r.content_kind : undefined,
    content_hash: typeof r.content_hash === 'string' ? r.content_hash : undefined,
    parser_version: typeof r.parser_version === 'string' ? r.parser_version : undefined,
    metrics_json: typeof r.metrics_json === 'string' ? r.metrics_json : undefined
  };
}

function buildSlabFromRows(rows: Record<string, unknown>[], model: unknown): VectorSlab {
  const valid: VectorRow[] = [];
  let dim = 0;
  for (const rawRow of rows) {
    const r = toVectorRow(rawRow);
    if (!r) continue;
    const byteLen = r.embedding.byteLength;
    if (byteLen < 16 || byteLen % 4 !== 0) continue;
    const rowDim = byteLen / 4;
    if (dim === 0) dim = rowDim;
    if (rowDim !== dim) continue;
    valid.push(r);
  }
  const vectors = new Float32Array(valid.length * dim);
  let metaBytes = 0;
  const meta = valid.map((r, i) => {
    const buf = r.embedding;
    const rawVec = buf.byteOffset % 4 === 0
      ? new Float32Array(buf.buffer, buf.byteOffset, dim)
      : (() => {
          const aligned = new Uint8Array(buf.byteLength);
          aligned.set(buf);
          return new Float32Array(aligned.buffer, 0, dim);
        })();
    vectors.set(toUnitFloat32(rawVec), i * dim);
    metaBytes += 256 + (r.body ? String(r.body).length * 2 : 0);
    return {
      chunkId: r.chunk_id,
      rootHash: typeof r.root_hash === 'string' ? r.root_hash : (r.root_hash ? String(r.root_hash) : ''),
      rootPath: typeof r.root_path === 'string' ? r.root_path : (r.root_path ? String(r.root_path) : ''),
      fileId: r.file_id,
      relPath: r.rel_path,
      language: r.language,
      startLine: r.start_line,
      endLine: r.end_line,
      chunkKind: r.chunk_kind,
      contentKind: r.content_kind || 'code',
      symbolName: r.symbol_name || '',
      contentHash: r.content_hash || '',
      parserVersion: r.parser_version || '',
      metricsJson: r.metrics_json || '{}',
      body: r.body
    };
  });
  return {
    model,
    dim,
    count: meta.length,
    vectors,
    meta,
    estimatedBytes: vectors.byteLength + metaBytes
  };
}

function buildVectorChunkSelectSql(paged: boolean): string {
  return `
    SELECT c.id AS chunk_id, c.root_hash, COALESCE(r.root_path, '') AS root_path,
           c.file_id, c.rel_path, c.language, c.start_line, c.end_line,
           c.chunk_kind, c.body, c.embedding, s.name AS symbol_name,
           COALESCE(f.content_kind, 'code') AS content_kind,
           COALESCE(f.content_hash, '') AS content_hash,
           COALESCE(f.parser_version, '') AS parser_version,
           COALESCE(f.metrics_json, '{}') AS metrics_json
    FROM code_chunks c
    LEFT JOIN code_files f ON f.id = c.file_id
    LEFT JOIN code_index_roots r ON r.root_hash = c.root_hash
    LEFT JOIN code_symbols s ON s.id = c.symbol_id
    WHERE c.root_hash = ? AND c.embedding IS NOT NULL AND c.embedding_model = ?${paged ? ' AND c.id > ?' : ''}
    ORDER BY c.id ASC
    ${paged ? 'LIMIT ?' : ''}
  `;
}

function getVectorSlab(
  conn: VectorCacheConnLike,
  rootHash: string | null,
  model: unknown,
  options: VectorSearchOptions = {}
): VectorSlab | null {
  if (!rootHash || !model) return null;
  const maxRoots = Math.max(1, Number(options.maxRoots) || VECTOR_SLAB_MAX_ROOTS);
  const maxChunks = Math.max(1, Number(options.maxChunksPerRoot) || VECTOR_SLAB_MAX_CHUNKS_PER_ROOT);
  const maxBytes = Math.max(1024, Number(options.maxCacheBytes) || VECTOR_SLAB_MAX_BYTES);

  const cached = vectorSlabs.get(rootHash);
  if (cached && cached.model === model) {
    vectorSlabs.delete(rootHash);
    vectorSlabs.set(rootHash, cached);
    return cached;
  }

  const countRow = conn.prepare(`
    SELECT COUNT(*) AS n
    FROM code_chunks
    WHERE root_hash = ? AND embedding IS NOT NULL AND embedding_model = ?
  `).get(rootHash, model);
  const rowCount = countRow ? Number(countRow.n) : 0;
  if (rowCount > maxChunks) return null;

  const rows = conn.prepare(buildVectorChunkSelectSql(false)).all(rootHash, model);

  const slab = buildSlabFromRows(rows, model);
  if (slab.estimatedBytes <= maxBytes) {
    if (vectorSlabs.has(rootHash)) vectorSlabs.delete(rootHash);
    evictIfNeeded(slab.estimatedBytes, maxRoots, maxBytes);
    vectorSlabs.set(rootHash, slab);
  }
  return slab;
}

function pushTopCandidate(scored: ScoredCandidate[], item: ScoredCandidate, cap: number): void {
  if (scored.length < cap) {
    scored.push(item);
    if (scored.length === cap) scored.sort((a, b) => b.score - a.score);
    return;
  }
  if (item.score <= scored[cap - 1].score) return;
  scored[cap - 1] = item;
  scored.sort((a, b) => b.score - a.score);
}

function scoreSlabHits(
  slab: VectorSlab | null,
  unitQuery: Float32Array,
  options: VectorSearchOptions,
  out: ScoredCandidate[],
  cap: number
): void {
  if (!slab || slab.count === 0 || slab.dim !== unitQuery.length) return;
  const { dim, vectors, meta, count } = slab;
  const excludeFileIds = options.excludeFileIds || null;
  const contentKind = options.contentKind || null;
  for (let i = 0; i < count; i++) {
    const m = meta[i];
    if (excludeFileIds && excludeFileIds.has(m.fileId)) continue;
    if (contentKind && m.contentKind !== contentKind) continue;
    const base = i * dim;
    let dot = 0;
    for (let d = 0; d < dim; d++) dot += unitQuery[d] * vectors[base + d];
    pushTopCandidate(out, { ...m, score: dot }, cap);
  }
}

function _scorePagedRow(
  r: Record<string, unknown>,
  unitQuery: Float32Array,
  excludeFileIds: ExcludeSetLike | null,
  contentKind: string | null,
  out: ScoredCandidate[],
  cap: number
): void {
  const fid = r.file_id;
  const ck = typeof r.content_kind === 'string' && r.content_kind ? r.content_kind : 'code';
  if (excludeFileIds && excludeFileIds.has(fid)) return;
  if (contentKind && ck !== contentKind) return;
  const buf = r.embedding;
  if (!(buf instanceof Uint8Array) || buf.byteLength !== unitQuery.length * 4) return;
  const unitVec = toUnitFloat32(new Float32Array(buf.buffer, buf.byteOffset, unitQuery.length));
  let dot = 0;
  for (let d = 0; d < unitQuery.length; d++) dot += unitQuery[d] * unitVec[d];
  pushTopCandidate(out, {
    chunkId: r.chunk_id,
    rootHash: typeof r.root_hash === 'string' ? r.root_hash : (r.root_hash ? String(r.root_hash) : ''),
    rootPath: typeof r.root_path === 'string' ? r.root_path : (r.root_path ? String(r.root_path) : ''),
    fileId: fid,
    relPath: r.rel_path,
    language: r.language,
    startLine: r.start_line,
    endLine: r.end_line,
    chunkKind: r.chunk_kind,
    contentKind: ck,
    symbolName: typeof r.symbol_name === 'string' ? r.symbol_name : '',
    contentHash: typeof r.content_hash === 'string' ? r.content_hash : '',
    parserVersion: typeof r.parser_version === 'string' ? r.parser_version : '',
    metricsJson: typeof r.metrics_json === 'string' ? r.metrics_json : '{}',
    body: r.body,
    score: dot
  }, cap);
}

function searchPagedRoot({
  conn,
  rootHash,
  model,
  unitQuery,
  options,
  out,
  cap
}: {
  conn: VectorCacheConnLike;
  rootHash: string;
  model: unknown;
  unitQuery: Float32Array;
  options: VectorSearchOptions;
  out: ScoredCandidate[];
  cap: number;
}): void {
  const pageSize = Math.max(1, Number(options.pageSize) || VECTOR_SCAN_PAGE_SIZE);
  const excludeFileIds = options.excludeFileIds || null;
  const contentKind = options.contentKind || null;
  const stmt = conn.prepare(buildVectorChunkSelectSql(true));

  let cursor = 0;
  for (;;) {
    const rows = stmt.all(rootHash, model, cursor, pageSize);
    if (rows.length === 0) break;
    cursor = Number(rows[rows.length - 1].chunk_id);
    for (const r of rows) {
      _scorePagedRow(r, unitQuery, excludeFileIds, contentKind, out, cap);
    }
    if (rows.length < pageSize) break;
  }
}

function searchVectorCandidates(
  conn: VectorCacheConnLike,
  rootHash: string | null,
  queryVec: ArrayLike<number> | null,
  options: VectorSearchOptions = {},
  listRootsFn: ((c: unknown) => { root_hash: string }[]) | null = null
): ScoredCandidate[] {
  if (!queryVec || !queryVec.length || !options.model) return [];
  const unitQuery = toUnitFloat32(queryVec);
  const limit = Math.max(1, Number(options.limit) || 40);
  let roots: string[];
  if (rootHash) {
    roots = [rootHash];
  } else if (typeof listRootsFn === 'function') {
    roots = listRootsFn(conn).map((r) => r.root_hash);
  } else {
    roots = conn
      .prepare('SELECT root_hash FROM code_index_roots ORDER BY updated_at DESC')
      .all()
      .map((r) => String(r.root_hash || ''));
  }

  const scored: ScoredCandidate[] = [];
  for (const rh of roots) {
    const slab = getVectorSlab(conn, rh, options.model, options);
    if (slab) {
      scoreSlabHits(slab, unitQuery, options, scored, limit);
    } else {
      searchPagedRoot({ conn, rootHash: rh, model: options.model, unitQuery, options, out: scored, cap: limit });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

export {
  VECTOR_SLAB_MAX_ROOTS,
  VECTOR_SLAB_MAX_CHUNKS_PER_ROOT,
  VECTOR_SLAB_MAX_BYTES,
  VECTOR_SCAN_PAGE_SIZE,
  vectorSlabs as _vectorSlabs,
  invalidateVectorSlab,
  getVectorSlab,
  searchVectorCandidates
};
