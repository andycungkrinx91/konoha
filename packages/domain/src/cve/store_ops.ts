/**
 * Checkpoint, indexer job state, and dataset freshness/status persistence
 * helpers for Konoha's native CVE store.
 */

import {
  CVE_SEVERITY_LEVELS,
  normalizeSeverity,
  sanitizeUntrustedText,
  type CveDatasetStatus,
  type CveDbConnection,
  type CveIndexerJobRecord,
  type CveSeverity,
  type CveSourceCheckpoint
} from './types.js';

const STALE_SOURCE_THRESHOLD_MS = 7 * 24 * 60 * 60 * 1000;

export function parseJsonStringArray(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0) : [];
  } catch {
    return [];
  }
}

export function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function hasCveFtsTable(conn: CveDbConnection): boolean {
  if (conn._mockFts5Disabled) return false;
  try {
    const row = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'cve_fts'").get();
    return Boolean(row && row.name === 'cve_fts');
  } catch {
    return false;
  }
}

export function upsertSourceCheckpoint(
  conn: CveDbConnection,
  update: {
    sourceName: string;
    cursor?: string;
    lastAttemptAt?: string;
    lastSuccessAt?: string;
    lastCompleteSyncAt?: string;
    isComplete?: boolean;
    recordCount?: number;
    lastError?: string;
    schemaVersion?: string;
  }
): void {
  const nowIso = new Date().toISOString();
  const prev = conn.prepare('SELECT * FROM cve_source_checkpoints WHERE source_name = ?').get(update.sourceName);
  const isComplete = update.isComplete !== undefined ? (update.isComplete ? 1 : 0) : Number(prev?.is_complete || 0);
  const lastComplete = update.isComplete
    ? (update.lastCompleteSyncAt || nowIso)
    : (update.lastCompleteSyncAt || String(prev?.last_complete_sync_at || ''));

  conn.prepare(`
    INSERT INTO cve_source_checkpoints (
      source_name, cursor, last_attempt_at, last_success_at, last_complete_sync_at,
      is_complete, record_count, last_error, schema_version, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(source_name) DO UPDATE SET
      cursor = excluded.cursor,
      last_attempt_at = excluded.last_attempt_at,
      last_success_at = excluded.last_success_at,
      last_complete_sync_at = excluded.last_complete_sync_at,
      is_complete = excluded.is_complete,
      record_count = excluded.record_count,
      last_error = excluded.last_error,
      schema_version = excluded.schema_version,
      updated_at = excluded.updated_at
  `).run(
    update.sourceName,
    update.cursor !== undefined ? update.cursor : String(prev?.cursor || ''),
    update.lastAttemptAt || nowIso,
    update.lastSuccessAt !== undefined ? update.lastSuccessAt : String(prev?.last_success_at || ''),
    lastComplete,
    isComplete,
    update.recordCount !== undefined ? update.recordCount : Number(prev?.record_count || 0),
    update.lastError !== undefined ? sanitizeUntrustedText(update.lastError, 1000) : String(prev?.last_error || ''),
    update.schemaVersion || String(prev?.schema_version || ''),
    nowIso
  );
}

export function listSourceCheckpoints(conn: CveDbConnection): CveSourceCheckpoint[] {
  return conn.prepare('SELECT * FROM cve_source_checkpoints ORDER BY source_name').all().map((r) => ({
    source_name: String(r.source_name || ''),
    cursor: String(r.cursor || ''),
    last_attempt_at: String(r.last_attempt_at || ''),
    last_success_at: String(r.last_success_at || ''),
    last_complete_sync_at: String(r.last_complete_sync_at || ''),
    is_complete: Number(r.is_complete || 0) === 1,
    record_count: Number(r.record_count || 0),
    last_error: String(r.last_error || ''),
    schema_version: String(r.schema_version || ''),
    updated_at: String(r.updated_at || '')
  }));
}

export function createIndexerJob(
  conn: CveDbConnection,
  job: { jobId: string; jobType: string; levelFilter: string; providerSelected?: string; attemptedProviders?: string[] }
): void {
  conn.prepare(`
    INSERT INTO cve_indexer_jobs (
      job_id, job_type, level_filter, status, started_at, finished_at,
      processed_count, failed_count, skipped_count, provider_selected,
      attempted_providers_json, fallback_reason, error_summary, checkpoint_json
    ) VALUES (?, ?, ?, 'running', ?, '', 0, 0, 0, ?, ?, '', '', '{}')
  `).run(
    job.jobId,
    job.jobType,
    job.levelFilter,
    new Date().toISOString(),
    job.providerSelected || '',
    JSON.stringify(job.attemptedProviders || [])
  );
}

export function updateIndexerJob(
  conn: CveDbConnection,
  jobId: string,
  patch: Partial<{
    status: CveIndexerJobRecord['status'];
    finishedAt: string;
    processedCount: number;
    failedCount: number;
    skippedCount: number;
    providerSelected: string;
    attemptedProviders: string[];
    fallbackReason: string;
    errorSummary: string;
    checkpoint: Record<string, unknown>;
  }>
): void {
  const prev = conn.prepare('SELECT * FROM cve_indexer_jobs WHERE job_id = ?').get(jobId);
  if (!prev) return;
  conn.prepare(`
    UPDATE cve_indexer_jobs SET
      status = ?, finished_at = ?, processed_count = ?, failed_count = ?, skipped_count = ?,
      provider_selected = ?, attempted_providers_json = ?, fallback_reason = ?,
      error_summary = ?, checkpoint_json = ?
    WHERE job_id = ?
  `).run(
    patch.status ?? String(prev.status),
    patch.finishedAt !== undefined ? patch.finishedAt : String(prev.finished_at || ''),
    patch.processedCount !== undefined ? patch.processedCount : Number(prev.processed_count || 0),
    patch.failedCount !== undefined ? patch.failedCount : Number(prev.failed_count || 0),
    patch.skippedCount !== undefined ? patch.skippedCount : Number(prev.skipped_count || 0),
    patch.providerSelected !== undefined ? patch.providerSelected : String(prev.provider_selected || ''),
    patch.attemptedProviders !== undefined ? JSON.stringify(patch.attemptedProviders) : String(prev.attempted_providers_json || '[]'),
    patch.fallbackReason !== undefined ? sanitizeUntrustedText(patch.fallbackReason, 500) : String(prev.fallback_reason || ''),
    patch.errorSummary !== undefined ? sanitizeUntrustedText(patch.errorSummary, 1000) : String(prev.error_summary || ''),
    patch.checkpoint !== undefined ? JSON.stringify(patch.checkpoint) : String(prev.checkpoint_json || '{}'),
    jobId
  );
}

export function listIndexerJobs(conn: CveDbConnection, limit = 20): CveIndexerJobRecord[] {
  return conn.prepare('SELECT * FROM cve_indexer_jobs ORDER BY started_at DESC LIMIT ?').all(limit).map((r) => ({
    job_id: String(r.job_id || ''),
    job_type: String(r.job_type || ''),
    level_filter: String(r.level_filter || 'all'),
    status: (String(r.status || 'failed') as CveIndexerJobRecord['status']),
    started_at: String(r.started_at || ''),
    finished_at: String(r.finished_at || ''),
    processed_count: Number(r.processed_count || 0),
    failed_count: Number(r.failed_count || 0),
    skipped_count: Number(r.skipped_count || 0),
    provider_selected: String(r.provider_selected || ''),
    attempted_providers: parseJsonStringArray(r.attempted_providers_json),
    fallback_reason: String(r.fallback_reason || ''),
    error_summary: String(r.error_summary || ''),
    checkpoint: parseJsonObject(r.checkpoint_json)
  }));
}

export function hasActiveIndexerJob(conn: CveDbConnection): boolean {
  const row = conn.prepare("SELECT COUNT(*) AS cnt FROM cve_indexer_jobs WHERE status = 'running'").get();
  return Number(row?.cnt || 0) > 0;
}

export function getCveDatasetStatus(conn: CveDbConnection): CveDatasetStatus {
  const checkedAt = new Date().toISOString();
  const bySeverity: Record<CveSeverity, number> = {
    critical: 0, high: 0, medium: 0, low: 0, none: 0, unknown: 0
  };
  let total = 0;
  for (const row of conn.prepare('SELECT severity, COUNT(*) AS cnt FROM cve_records GROUP BY severity').all()) {
    const sev = normalizeSeverity(row.severity);
    const cnt = Number(row.cnt || 0);
    if (CVE_SEVERITY_LEVELS.includes(sev)) bySeverity[sev] += cnt;
    total += cnt;
  }

  const kevCount = Number(conn.prepare('SELECT COUNT(*) AS cnt FROM cve_records WHERE kev_listed = 1').get()?.cnt || 0);
  const chunkCount = Number(conn.prepare('SELECT COUNT(*) AS cnt FROM cve_chunks').get()?.cnt || 0);
  const ftsReady = hasCveFtsTable(conn);
  const ftsCount = ftsReady ? Number(conn.prepare('SELECT COUNT(*) AS cnt FROM cve_fts').get()?.cnt || 0) : 0;
  const vecChunkCount = Number(conn.prepare('SELECT COUNT(*) AS cnt FROM cve_chunk_embeddings').get()?.cnt || 0);
  const vecCveCount = Number(conn.prepare('SELECT COUNT(DISTINCT cve_id) AS cnt FROM cve_chunk_embeddings').get()?.cnt || 0);
  const activeJobs = Number(conn.prepare("SELECT COUNT(*) AS cnt FROM cve_indexer_jobs WHERE status = 'running'").get()?.cnt || 0);
  const sources = listSourceCheckpoints(conn);

  const warnings: string[] = [];
  if (total === 0) warnings.push('dataset_empty: No local CVE records ingested yet. Run `konoha cve sync`.');
  if (!ftsReady) warnings.push('fts5_unavailable: SQLite FTS5 is unavailable; searches fall back to LIKE.');
  if (total > 0 && vecCveCount === 0) warnings.push('vectors_not_built: Semantic CVE vectors have not been built yet; FTS5 & exact lookup remain available.');

  const nowMs = Date.now();
  for (const src of sources) {
    if (!src.is_complete) {
      warnings.push(`source_incomplete:${src.source_name}: Last sync did not complete full pagination.`);
    }
    if (src.last_success_at) {
      const parsed = Date.parse(src.last_success_at);
      if (Number.isFinite(parsed) && (nowMs - parsed) > STALE_SOURCE_THRESHOLD_MS) {
        warnings.push(`source_stale:${src.source_name}: Last successful sync was older than 7 days.`);
      }
    }
  }

  return {
    total_records: total,
    by_severity: bySeverity,
    kev_count: kevCount,
    chunk_count: chunkCount,
    fts_ready: ftsReady,
    fts_count: ftsCount,
    vectorized_chunk_count: vecChunkCount,
    vectorized_cve_count: vecCveCount,
    active_indexer_jobs: activeJobs,
    sources,
    warnings,
    checked_at: checkedAt
  };
}
