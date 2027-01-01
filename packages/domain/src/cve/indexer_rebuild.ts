/**
 * Atomic staged rebuild for derived CVE vector embeddings (`cve_chunk_embeddings`).
 *
 * Never deletes active embeddings before provider readiness and full replacement
 * validation succeed. Replacement vectors are written into an isolated SQLite
 * temporary staging table, validated for count & vector integrity, and swapped
 * atomically via SAVEPOINT; any failure or interruption leaves the active index untouched.
 */

import * as crypto from 'node:crypto';
import { embedBatch, embedDiagnostics } from '@konoha/kernel';
import {
  createIndexerJob,
  hasActiveIndexerJob,
  rebuildCveFtsIndex,
  updateIndexerJob
} from './store.js';
import {
  normalizeSeverity,
  type CveDbConnection,
  type CveEmbedFn,
  type CveIndexBuildOptions,
  type CveIndexBuildResult,
  type CveIndexerJobRecord,
  type CveProviderProbeResult
} from './types.js';

type LevelFilter = NonNullable<CveIndexBuildOptions['levelFilter']>;

const DEFAULT_REBUILD_BATCH_SIZE = 16;

interface ChunkRow {
  id: string;
  cve_id: string;
  chunk_text: string;
}

interface StagingSummary {
  processed: number;
  failed: number;
  skipped: number;
  activeProvider: string;
  attempted: string[];
  fallbackReason: string;
  errorSummary: string;
}

function encodeVector(vec: Float32Array | number[]): Buffer {
  const arr = vec instanceof Float32Array ? vec : new Float32Array(vec);
  return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
}

function selectAllChunksForRebuild(
  conn: CveDbConnection,
  levelFilter: LevelFilter
): ChunkRow[] {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (levelFilter !== 'all') {
    clauses.push('r.severity = ?');
    params.push(normalizeSeverity(levelFilter));
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  return conn.prepare(`
    SELECT c.id, c.cve_id, c.chunk_text
    FROM cve_chunks c
    JOIN cve_records r ON r.cve_id = c.cve_id
    ${where}
    ORDER BY c.id ASC
  `).all(...params).map((row) => ({
    id: String(row.id || ''),
    cve_id: String(row.cve_id || ''),
    chunk_text: String(row.chunk_text || '')
  }));
}

export async function embedCveBatchWithCpuFallback(params: {
  texts: string[];
  embedFn: CveEmbedFn;
  activeProvider: string;
  attempted: string[];
  fallbackReason: string;
  failureSuffix?: string;
}): Promise<{
  ok: boolean;
  vectors: Array<Float32Array | number[] | null>;
  activeProvider: string;
  fallbackReason: string;
  errorSummary: string;
}> {
  const suffix = params.failureSuffix ? `; ${params.failureSuffix}` : '';
  try {
    const vectors = await params.embedFn(params.texts, { provider: params.activeProvider });
    return { ok: true, vectors, activeProvider: params.activeProvider, fallbackReason: params.fallbackReason, errorSummary: '' };
  } catch (batchErr) {
    const msg = batchErr instanceof Error ? batchErr.message : String(batchErr);
    if (params.activeProvider !== 'cpu') {
      try {
        if (!params.attempted.includes('cpu')) params.attempted.push('cpu');
        const nextFallback = [params.fallbackReason, `${params.activeProvider} batch failed (${msg}); fell back to cpu`].filter(Boolean).join('; ');
        const vectors = await params.embedFn(params.texts, { provider: 'cpu' });
        return { ok: true, vectors, activeProvider: 'cpu', fallbackReason: nextFallback, errorSummary: '' };
      } catch (cpuErr) {
        const cpuMsg = cpuErr instanceof Error ? cpuErr.message : String(cpuErr);
        return {
          ok: false,
          vectors: [],
          activeProvider: 'cpu',
          fallbackReason: params.fallbackReason,
          errorSummary: `${embedDiagnostics.classifyEmbedFailure(cpuErr).summary} (${cpuMsg}${suffix})`
        };
      }
    }
    return {
      ok: false,
      vectors: [],
      activeProvider: params.activeProvider,
      fallbackReason: params.fallbackReason,
      errorSummary: `${embedDiagnostics.classifyEmbedFailure(batchErr).summary} (${msg}${suffix})`
    };
  }
}

async function populateStagingTable(
  conn: CveDbConnection,
  targetChunks: readonly ChunkRow[],
  probe: CveProviderProbeResult,
  embedFn: CveEmbedFn,
  batchSize: number
): Promise<StagingSummary> {
  let processed = 0;
  let failed = 0;
  let skipped = 0;
  let activeProvider = probe.selected;
  let fallbackReason = probe.fallbackReason;
  const attempted = [...probe.attempted];
  let errorSummary = '';
  let expectedDim = 0;

  for (let i = 0; i < targetChunks.length; i += batchSize) {
    const batch = targetChunks.slice(i, i + batchSize);
    const batchRes = await embedCveBatchWithCpuFallback({
      texts: batch.map((c) => c.chunk_text),
      embedFn,
      activeProvider,
      attempted,
      fallbackReason,
      failureSuffix: 'previous active embeddings retained'
    });
    activeProvider = batchRes.activeProvider;
    fallbackReason = batchRes.fallbackReason;
    if (!batchRes.ok) {
      failed += batch.length;
      errorSummary = batchRes.errorSummary;
      break;
    }
    const vectors = batchRes.vectors;

    if (!Array.isArray(vectors) || vectors.length !== batch.length) {
      failed += batch.length;
      errorSummary = `Incomplete embedding batch (${Array.isArray(vectors) ? vectors.length : 0}/${batch.length}; previous active embeddings retained)`;
      break;
    }

    const nowIso = new Date().toISOString();
    for (let j = 0; j < batch.length; j += 1) {
      const chunk = batch[j];
      const vec = vectors[j];
      if (!vec || vec.length === 0) {
        failed += 1;
        skipped += 1;
        errorSummary = `Invalid or empty replacement vector for ${chunk.id} (previous active embeddings retained)`;
        break;
      }
      if (expectedDim === 0) expectedDim = vec.length;
      if (vec.length !== expectedDim) {
        failed += 1;
        errorSummary = `Replacement vector dimension mismatch for ${chunk.id} (${vec.length} vs ${expectedDim}; previous active embeddings retained)`;
        break;
      }
      conn.prepare(`
        INSERT OR REPLACE INTO temp.cve_chunk_embeddings_staging
          (chunk_id, cve_id, model_id, dim, vector, provider, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(chunk.id, chunk.cve_id, probe.modelId, vec.length, encodeVector(vec), activeProvider, nowIso);
      processed += 1;
    }
    if (failed > 0) break;
  }

  return { processed, failed, skipped, activeProvider, attempted, fallbackReason, errorSummary };
}

function swapStagedEmbeddingsAtomically(
  conn: CveDbConnection,
  levelFilter: LevelFilter
): string | null {
  conn.exec('SAVEPOINT konoha_cve_vec_atomic_swap');
  try {
    if (levelFilter === 'all') {
      conn.exec('DELETE FROM cve_chunk_embeddings');
    } else {
      conn.prepare(`
        DELETE FROM cve_chunk_embeddings
        WHERE cve_id IN (SELECT cve_id FROM cve_records WHERE severity = ?)
      `).run(normalizeSeverity(levelFilter));
    }
    conn.exec(`
      INSERT INTO cve_chunk_embeddings (chunk_id, cve_id, model_id, dim, vector, provider, updated_at)
      SELECT chunk_id, cve_id, model_id, dim, vector, provider, updated_at
      FROM temp.cve_chunk_embeddings_staging
    `);
    conn.exec('RELEASE konoha_cve_vec_atomic_swap');
    return null;
  } catch (swapErr) {
    try { conn.exec('ROLLBACK TO konoha_cve_vec_atomic_swap; RELEASE konoha_cve_vec_atomic_swap;'); } catch { /* ignore */ }
    return `Atomic vector index swap failed (${swapErr instanceof Error ? swapErr.message : String(swapErr)}; previous active embeddings retained)`;
  }
}

export async function runStagedCveDerivedRebuild(
  conn: CveDbConnection,
  probeFn: (opts: { embedFn?: CveEmbedFn; preferredProviders?: string[]; modelId?: string; dim?: number }) => Promise<CveProviderProbeResult>,
  options: CveIndexBuildOptions = {}
): Promise<CveIndexBuildResult> {
  const levelFilter = options.levelFilter || 'all';
  if (!options.force && hasActiveIndexerJob(conn)) {
    return {
      ok: false, jobId: '', status: 'blocked', processedCount: 0, failedCount: 0, skippedCount: 0,
      providerSelected: '', attemptedProviders: [], fallbackReason: '', ftsRebuilt: 0,
      errorSummary: 'ACTIVE_INDEXER_JOB_EXISTS: Another CVE indexer job is currently running.'
    };
  }

  const jobId = `cve_reb_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  createIndexerJob(conn, { jobId, jobType: 'rebuild', levelFilter });
  const ftsRes = rebuildCveFtsIndex(conn);

  if (options.skipVectors) {
    updateIndexerJob(conn, jobId, {
      status: 'completed', finishedAt: new Date().toISOString(), processedCount: ftsRes.chunksRebuilt,
      providerSelected: 'fts5-only', attemptedProviders: ['fts5-only']
    });
    return {
      ok: true, jobId, status: 'completed', processedCount: ftsRes.chunksRebuilt, failedCount: 0, skippedCount: 0,
      providerSelected: 'fts5-only', attemptedProviders: ['fts5-only'], fallbackReason: '', ftsRebuilt: ftsRes.cvesRebuilt
    };
  }

  const probe = await probeFn({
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
    const summary = `${classified.summary} (${probe.fallbackReason || 'no viable provider'}; previous active embeddings retained)`;
    updateIndexerJob(conn, jobId, { status: 'failed', finishedAt: new Date().toISOString(), errorSummary: summary });
    return {
      ok: false, jobId, status: 'failed', processedCount: 0, failedCount: 0, skippedCount: 0,
      providerSelected: probe.selected, attemptedProviders: probe.attempted, fallbackReason: probe.fallbackReason,
      ftsRebuilt: ftsRes.cvesRebuilt, errorSummary: summary
    };
  }

  const embedFn: CveEmbedFn = options.embedFn || ((texts) => embedBatch(texts));
  const batchSize = Math.max(1, Math.min(64, Number(options.batchSize || DEFAULT_REBUILD_BATCH_SIZE)));
  const targetChunks = selectAllChunksForRebuild(conn, levelFilter);

  conn.exec(`
    DROP TABLE IF EXISTS temp.cve_chunk_embeddings_staging;
    CREATE TEMP TABLE cve_chunk_embeddings_staging (
      chunk_id TEXT PRIMARY KEY,
      cve_id TEXT NOT NULL,
      model_id TEXT NOT NULL,
      dim INTEGER NOT NULL,
      vector BLOB NOT NULL,
      provider TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  let summary: StagingSummary;
  try {
    summary = await populateStagingTable(conn, targetChunks, probe, embedFn, batchSize);
    const stagedCount = Number(conn.prepare('SELECT COUNT(*) AS c FROM temp.cve_chunk_embeddings_staging').get()?.c || 0);
    if (summary.failed === 0 && stagedCount !== targetChunks.length) {
      summary.failed = Math.max(1, targetChunks.length - stagedCount);
      summary.errorSummary = `Staged replacement count mismatch (${stagedCount}/${targetChunks.length}; previous active embeddings retained)`;
    }
    if (summary.failed === 0) {
      const swapErr = swapStagedEmbeddingsAtomically(conn, levelFilter);
      if (swapErr) {
        summary.failed = Math.max(1, targetChunks.length);
        summary.errorSummary = swapErr;
      }
    }
  } finally {
    try { conn.exec('DROP TABLE IF EXISTS temp.cve_chunk_embeddings_staging'); } catch { /* ignore */ }
  }

  const finalStatus: CveIndexerJobRecord['status'] = summary.failed === 0 ? 'completed' : 'failed';
  const finalProcessed = finalStatus === 'completed' ? summary.processed : 0;
  updateIndexerJob(conn, jobId, {
    status: finalStatus,
    finishedAt: new Date().toISOString(),
    processedCount: finalProcessed,
    failedCount: summary.failed,
    skippedCount: summary.skipped,
    providerSelected: summary.activeProvider,
    attemptedProviders: summary.attempted,
    fallbackReason: summary.fallbackReason,
    errorSummary: summary.errorSummary
  });

  return {
    ok: finalStatus === 'completed',
    jobId,
    status: finalStatus,
    processedCount: finalProcessed,
    failedCount: summary.failed,
    skippedCount: summary.skipped,
    providerSelected: summary.activeProvider,
    attemptedProviders: summary.attempted,
    fallbackReason: summary.fallbackReason,
    ftsRebuilt: ftsRes.cvesRebuilt,
    ...(summary.errorSummary ? { errorSummary: summary.errorSummary } : {})
  };
}
