/**
 * Isolated hybrid FTS5 + semantic vector CVE indexer reusing Konoha's existing
 * `@konoha/kernel` embedding runtime (zero new embedding runtime or GPU deps).
 *
 * Guarantees:
 *  - Provider capability + inference viability probe with automatic CPU fallback.
 *  - Atomic per-batch commits so OOM/offline/corrupt-model errors never corrupt
 *    canonical `cve_records` or lose earlier committed batches.
 *  - Resumable checkpoints & job locking via `cve_indexer_jobs`.
 */

import * as crypto from 'node:crypto';
import {
  EMBED_DIM,
  EMBED_MODEL_REPO,
  cosineSimilarity,
  embedBatch,
  embedDiagnostics,
  getRuntimeStatus,
  type ExecutionProviderStatus
} from '@konoha/kernel';
import {
  createIndexerJob,
  getCveDatasetStatus,
  hasActiveIndexerJob,
  hasCveFtsTable,
  listIndexerJobs,
  rebuildCveFtsIndex,
  rowToCanonicalRecord,
  updateIndexerJob
} from './store.js';
import {
  normalizeSeverity,
  type CveDbConnection,
  type CveEmbedFn,
  type CveFilterOptions,
  type CveIndexBuildOptions,
  type CveIndexBuildResult,
  type CveIndexerDoctorReport,
  type CveIndexerJobRecord,
  type CveProviderProbeResult,
  type CveSearchHit
} from './types.js';

const DEFAULT_BATCH_SIZE = 16;

function encodeFloat32Vector(vec: Float32Array | number[]): Buffer {
  const arr = vec instanceof Float32Array ? vec : new Float32Array(vec);
  return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
}

function decodeFloat32Vector(raw: unknown): Float32Array | null {
  if (!raw) return null;
  if (raw instanceof Float32Array) return raw;
  if (raw instanceof Uint8Array || Buffer.isBuffer(raw)) {
    if (raw.byteLength === 0 || raw.byteLength % 4 !== 0) return null;
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    return new Float32Array(copy.buffer);
  }
  return null;
}

/**
 * Probe embedding execution providers and verify inference viability,
 * falling back cleanly to `cpu` when an accelerated provider fails or OOMs.
 */
export async function probeCveEmbeddingProvider(options: {
  embedFn?: CveEmbedFn;
  preferredProviders?: string[];
  modelId?: string;
  dim?: number;
} = {}): Promise<CveProviderProbeResult> {
  const modelId = options.modelId || EMBED_MODEL_REPO;
  const expectedDim = options.dim || EMBED_DIM;
  const embedFn: CveEmbedFn = options.embedFn || ((texts) => embedBatch(texts));
  const attempted: string[] = [];
  const reasons: string[] = [];

  let candidates: string[];
  if (Array.isArray(options.preferredProviders) && options.preferredProviders.length > 0) {
    candidates = Array.from(new Set([...options.preferredProviders, 'cpu']));
  } else {
    let runtimeSelected: string | null = null;
    try {
      const rt = getRuntimeStatus() as { executionProvider?: Partial<ExecutionProviderStatus> };
      runtimeSelected = rt.executionProvider?.embed?.selected || rt.executionProvider?.selected || null;
    } catch {
      runtimeSelected = null;
    }
    candidates = runtimeSelected && runtimeSelected !== 'cpu' && runtimeSelected !== 'mixed'
      ? [runtimeSelected, 'cpu']
      : ['cpu'];
  }

  for (const provider of candidates) {
    attempted.push(provider);
    try {
      const probeOut = await embedFn(['konoha cve provider viability probe'], { provider });
      const first = Array.isArray(probeOut) ? probeOut[0] : null;
      if (!first || first.length === 0) {
        throw new Error(`Provider "${provider}" returned empty embedding vector`);
      }
      return {
        selected: provider,
        attempted,
        fallbackReason: reasons.join('; '),
        modelReady: true,
        modelId,
        dim: first.length || expectedDim
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      reasons.push(`${provider}: ${msg}`);
    }
  }

  return {
    selected: 'none',
    attempted,
    fallbackReason: reasons.join('; '),
    modelReady: false,
    modelId,
    dim: expectedDim
  };
}

function selectPendingChunks(
  conn: CveDbConnection,
  levelFilter: string,
  afterChunkId: string
): Array<{ id: string; cve_id: string; chunk_text: string }> {
  const params: unknown[] = [];
  const clauses: string[] = ['e.chunk_id IS NULL'];
  if (levelFilter && levelFilter !== 'all') {
    clauses.push('r.severity = ?');
    params.push(normalizeSeverity(levelFilter));
  }
  if (afterChunkId) {
    clauses.push('c.id > ?');
    params.push(afterChunkId);
  }
  return conn.prepare(`
    SELECT c.id, c.cve_id, c.chunk_text
    FROM cve_chunks c
    JOIN cve_records r ON r.cve_id = c.cve_id
    LEFT JOIN cve_chunk_embeddings e ON e.chunk_id = c.id
    WHERE ${clauses.join(' AND ')}
    ORDER BY c.id ASC
  `).all(...params).map((row) => ({
    id: String(row.id || ''),
    cve_id: String(row.cve_id || ''),
    chunk_text: String(row.chunk_text || '')
  }));
}

/** Build or incrementally update isolated CVE FTS5 and semantic vector indexes. */
export async function buildCveIndex(
  conn: CveDbConnection,
  options: CveIndexBuildOptions = {}
): Promise<CveIndexBuildResult> {
  const levelFilter = options.levelFilter || 'all';
  if (!options.force && hasActiveIndexerJob(conn)) {
    return {
      ok: false,
      jobId: '',
      status: 'blocked',
      processedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      providerSelected: '',
      attemptedProviders: [],
      fallbackReason: '',
      ftsRebuilt: 0,
      errorSummary: 'ACTIVE_INDEXER_JOB_EXISTS: Another CVE indexer job is currently running.'
    };
  }

  let resumeCursor = '';
  let jobId = `cve_idx_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  if (options.resumeJobId) {
    const existing = listIndexerJobs(conn, 100).find((j) => j.job_id === options.resumeJobId);
    if (existing) {
      jobId = existing.job_id;
      resumeCursor = typeof existing.checkpoint.lastChunkId === 'string' ? existing.checkpoint.lastChunkId : '';
      updateIndexerJob(conn, jobId, { status: 'running', finishedAt: '', errorSummary: '' });
    } else {
      createIndexerJob(conn, { jobId, jobType: 'build', levelFilter });
    }
  } else {
    createIndexerJob(conn, { jobId, jobType: 'build', levelFilter });
  }

  const ftsRes = rebuildCveFtsIndex(conn);
  if (options.skipVectors) {
    const doneAt = new Date().toISOString();
    updateIndexerJob(conn, jobId, {
      status: 'completed',
      finishedAt: doneAt,
      processedCount: ftsRes.chunksRebuilt,
      providerSelected: 'fts5-only',
      attemptedProviders: ['fts5-only']
    });
    return {
      ok: true,
      jobId,
      status: 'completed',
      processedCount: ftsRes.chunksRebuilt,
      failedCount: 0,
      skippedCount: 0,
      providerSelected: 'fts5-only',
      attemptedProviders: ['fts5-only'],
      fallbackReason: '',
      ftsRebuilt: ftsRes.cvesRebuilt
    };
  }

  const probe = await probeCveEmbeddingProvider({
    embedFn: options.embedFn,
    preferredProviders: options.preferredProviders,
    modelId: options.modelId,
    dim: options.dim
  });
  updateIndexerJob(conn, jobId, {
    providerSelected: probe.selected,
    attemptedProviders: probe.attempted,
    fallbackReason: probe.fallbackReason
  });

  if (!probe.modelReady) {
    const classified = embedDiagnostics.classifyEmbedFailure(new Error(probe.fallbackReason || 'Embedding runtime unavailable'));
    const summary = `${classified.summary} (${probe.fallbackReason || 'no viable provider'})`;
    updateIndexerJob(conn, jobId, {
      status: 'failed',
      finishedAt: new Date().toISOString(),
      errorSummary: summary,
      checkpoint: { lastChunkId: resumeCursor }
    });
    return {
      ok: false,
      jobId,
      status: 'failed',
      processedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      providerSelected: probe.selected,
      attemptedProviders: probe.attempted,
      fallbackReason: probe.fallbackReason,
      ftsRebuilt: ftsRes.cvesRebuilt,
      errorSummary: summary
    };
  }

  const embedFn: CveEmbedFn = options.embedFn || ((texts) => embedBatch(texts));
  const batchSize = Math.max(1, Math.min(64, Number(options.batchSize || DEFAULT_BATCH_SIZE)));
  const pending = selectPendingChunks(conn, levelFilter, resumeCursor);
  let processed = 0;
  let failed = 0;
  let skipped = 0;
  let lastCommittedChunkId = resumeCursor;
  let activeProvider = probe.selected;
  let fallbackReason = probe.fallbackReason;
  const attempted = [...probe.attempted];
  let errorSummary = '';

  for (let i = 0; i < pending.length; i += batchSize) {
    const batch = pending.slice(i, i + batchSize);
    let vectors: Array<Float32Array | number[] | null>;
    try {
      vectors = await embedFn(batch.map((c) => c.chunk_text), { provider: activeProvider });
    } catch (batchErr) {
      const msg = batchErr instanceof Error ? batchErr.message : String(batchErr);
      if (activeProvider !== 'cpu') {
        try {
          if (!attempted.includes('cpu')) attempted.push('cpu');
          fallbackReason = [fallbackReason, `${activeProvider} batch failed (${msg}); fell back to cpu`].filter(Boolean).join('; ');
          activeProvider = 'cpu';
          vectors = await embedFn(batch.map((c) => c.chunk_text), { provider: 'cpu' });
        } catch (cpuErr) {
          const cpuMsg = cpuErr instanceof Error ? cpuErr.message : String(cpuErr);
          failed += batch.length;
          errorSummary = embedDiagnostics.classifyEmbedFailure(cpuErr).summary + ` (${cpuMsg})`;
          break;
        }
      } else {
        failed += batch.length;
        errorSummary = embedDiagnostics.classifyEmbedFailure(batchErr).summary + ` (${msg})`;
        break;
      }
    }

    const nowIso = new Date().toISOString();
    conn.exec('SAVEPOINT konoha_cve_vec_batch');
    try {
      for (let j = 0; j < batch.length; j += 1) {
        const chunk = batch[j];
        const vec = vectors[j];
        if (!vec || vec.length === 0) {
          skipped += 1;
          continue;
        }
        const blob = encodeFloat32Vector(vec);
        conn.prepare(`
          INSERT INTO cve_chunk_embeddings (chunk_id, cve_id, model_id, dim, vector, provider, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(chunk_id) DO UPDATE SET
            model_id = excluded.model_id,
            dim = excluded.dim,
            vector = excluded.vector,
            provider = excluded.provider,
            updated_at = excluded.updated_at
        `).run(chunk.id, chunk.cve_id, probe.modelId, vec.length, blob, activeProvider, nowIso);
        processed += 1;
        lastCommittedChunkId = chunk.id;
      }
      conn.exec('RELEASE konoha_cve_vec_batch');
      updateIndexerJob(conn, jobId, {
        processedCount: processed,
        failedCount: failed,
        skippedCount: skipped,
        providerSelected: activeProvider,
        attemptedProviders: attempted,
        fallbackReason,
        checkpoint: { lastChunkId: lastCommittedChunkId }
      });
    } catch (txErr) {
      try { conn.exec('ROLLBACK TO konoha_cve_vec_batch; RELEASE konoha_cve_vec_batch;'); } catch { /* ignore */ }
      failed += batch.length;
      errorSummary = txErr instanceof Error ? txErr.message : String(txErr);
      break;
    }
  }

  const finalStatus: CveIndexerJobRecord['status'] = failed === 0
    ? 'completed'
    : (processed > 0 ? 'partial' : 'failed');
  updateIndexerJob(conn, jobId, {
    status: finalStatus,
    finishedAt: new Date().toISOString(),
    processedCount: processed,
    failedCount: failed,
    skippedCount: skipped,
    providerSelected: activeProvider,
    attemptedProviders: attempted,
    fallbackReason,
    errorSummary,
    checkpoint: { lastChunkId: lastCommittedChunkId }
  });

  return {
    ok: finalStatus === 'completed',
    jobId,
    status: finalStatus,
    processedCount: processed,
    failedCount: failed,
    skippedCount: skipped,
    providerSelected: activeProvider,
    attemptedProviders: attempted,
    fallbackReason,
    ftsRebuilt: ftsRes.cvesRebuilt,
    ...(errorSummary ? { errorSummary } : {})
  };
}

/** Clear and rebuild ONLY derived CVE indexes (`cve_chunks`, `cve_fts`, `cve_chunk_embeddings`), never canonical rows or unrelated tables. */
export async function rebuildCveDerivedIndexes(
  conn: CveDbConnection,
  options: CveIndexBuildOptions = {}
): Promise<CveIndexBuildResult> {
  conn.exec('DELETE FROM cve_chunk_embeddings');
  return buildCveIndex(conn, options);
}

/** Retry the most recent failed/partial CVE indexer job (or a specific jobId) from its saved checkpoint. */
export async function retryFailedCveIndexJobs(
  conn: CveDbConnection,
  options: CveIndexBuildOptions & { jobId?: string } = {}
): Promise<CveIndexBuildResult> {
  const jobs = listIndexerJobs(conn, 50);
  const target = options.jobId
    ? jobs.find((j) => j.job_id === options.jobId)
    : jobs.find((j) => j.status === 'failed' || j.status === 'partial');
  if (!target) {
    return buildCveIndex(conn, options);
  }
  return buildCveIndex(conn, {
    ...options,
    levelFilter: (options.levelFilter || target.level_filter || 'all') as CveIndexBuildOptions['levelFilter'],
    resumeJobId: target.job_id
  });
}

/** Semantic vector similarity search strictly scoped to `cve_chunk_embeddings` + `cve_records`. */
export function searchCveVectors(
  conn: CveDbConnection,
  queryVector: Float32Array | number[],
  filters: CveFilterOptions = {}
): CveSearchHit[] {
  const qVec = queryVector instanceof Float32Array ? queryVector : new Float32Array(queryVector);
  if (qVec.length === 0) return [];

  const clauses: string[] = ['e.dim = ?'];
  const params: unknown[] = [qVec.length];
  if (filters.severity && filters.severity !== 'all') {
    clauses.push('r.severity = ?');
    params.push(normalizeSeverity(filters.severity));
  }
  if (filters.kevOnly) clauses.push('r.kev_listed = 1');
  if (filters.year !== undefined && String(filters.year).trim()) {
    const yr = String(filters.year).trim().replace(/[^0-9]/g, '');
    if (yr.length === 4) {
      clauses.push('(r.published_at LIKE ? OR r.cve_id LIKE ?)');
      params.push(`${yr}%`, `CVE-${yr}-%`);
    }
  }
  if (filters.status && filters.status.trim()) {
    clauses.push('LOWER(r.lifecycle_status) = ?');
    params.push(filters.status.trim().toLowerCase());
  }

  const rows = conn.prepare(`
    SELECT e.cve_id, e.vector, c.chunk_text, r.*
    FROM cve_chunk_embeddings e
    JOIN cve_chunks c ON c.id = e.chunk_id
    JOIN cve_records r ON r.cve_id = e.cve_id
    WHERE ${clauses.join(' AND ')}
  `).all(...params);

  const bestByCve = new Map<string, CveSearchHit>();
  for (const row of rows) {
    const vec = decodeFloat32Vector(row.vector);
    if (!vec || vec.length !== qVec.length) continue;
    const sim = cosineSimilarity(qVec, vec);
    if (!Number.isFinite(sim)) continue;
    const cveId = String(row.cve_id || '');
    const prev = bestByCve.get(cveId);
    if (!prev || sim > prev.score) {
      bestByCve.set(cveId, {
        record: rowToCanonicalRecord(row),
        score: Number(sim.toFixed(4)),
        match_mode: 'vector',
        matched_snippet: String(row.chunk_text || '').slice(0, 220)
      });
    }
  }

  const limit = Math.max(1, Math.min(100, Number(filters.limit || 20)));
  const offset = Math.max(0, Number(filters.offset || 0));
  return Array.from(bestByCve.values())
    .sort((a, b) => b.score - a.score)
    .slice(offset, offset + limit);
}

/** Report honest CVE indexer diagnostics (provider, fallback reason, FTS/vector readiness, job counts). */
export async function getCveIndexerDoctor(
  conn: CveDbConnection,
  options: { embedFn?: CveEmbedFn; preferredProviders?: string[]; probeRuntime?: boolean } = {}
): Promise<CveIndexerDoctorReport> {
  const checkedAt = new Date().toISOString();
  const status = getCveDatasetStatus(conn);
  const jobs = listIndexerJobs(conn, 25);
  const latestJob = jobs[0];
  const failedJobs = jobs.filter((j) => j.status === 'failed' || j.status === 'partial').length;
  const activeJobs = jobs.filter((j) => j.status === 'running').length;

  let providerSelected = latestJob?.provider_selected || 'cpu';
  let attemptedProviders = latestJob?.attempted_providers || [];
  let fallbackReason = latestJob?.fallback_reason || '';
  let modelReady = false;

  if (options.probeRuntime !== false) {
    const probe = await probeCveEmbeddingProvider({
      embedFn: options.embedFn,
      preferredProviders: options.preferredProviders
    });
    providerSelected = probe.selected;
    attemptedProviders = probe.attempted;
    fallbackReason = probe.fallbackReason;
    modelReady = probe.modelReady;
  } else {
    try {
      const rt = getRuntimeStatus() as { semanticCapable?: boolean; executionProvider?: Partial<ExecutionProviderStatus> };
      modelReady = Boolean(rt.semanticCapable);
      providerSelected = rt.executionProvider?.embed?.selected || rt.executionProvider?.selected || providerSelected;
      attemptedProviders = rt.executionProvider?.embed?.attempted || attemptedProviders;
    } catch {
      modelReady = false;
    }
  }

  const ftsReady = hasCveFtsTable(conn);
  const vectorReady = status.vectorized_chunk_count > 0;
  const warnings = [...status.warnings];
  if (!modelReady) {
    warnings.push(`embedding_unavailable: ${fallbackReason || 'Embedding runtime unavailable; exact & FTS5 CVE queries remain operational.'}`);
  }
  if (failedJobs > 0) {
    warnings.push(`failed_indexer_jobs:${failedJobs}: Run \`konoha cve index --retry\` to resume from checkpoints.`);
  }

  return {
    ok: ftsReady && (status.total_records === 0 || modelReady || vectorReady),
    provider_selected: providerSelected,
    attempted_providers: attemptedProviders,
    fallback_reason: fallbackReason,
    model_ready: modelReady,
    fts_ready: ftsReady,
    vector_ready: vectorReady,
    canonical_count: status.total_records,
    chunk_count: status.chunk_count,
    vectorized_count: status.vectorized_chunk_count,
    failed_jobs: failedJobs,
    active_jobs: activeJobs,
    warnings,
    checked_at: checkedAt
  };
}
