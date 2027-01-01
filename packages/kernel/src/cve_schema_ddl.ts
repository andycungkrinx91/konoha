/**
 * Schema v13 DDL — Native Isolated CVE Intelligence Store (`cve_*` tables).
 *
 * Strictly additive: creates isolated CVE canonical, provenance, affected, CVSS,
 * references, chunk, FTS5, vector, checkpoint, and indexer-job tables without
 * altering or rebuilding any existing skill/code-intel/memory/vault table.
 */

'use strict';

import type { SqliteExecConnectionLike } from './chunin_knowledge_ddl.js';

export interface CveSchemaConnLike extends SqliteExecConnectionLike {
  _mockFts5Disabled?: boolean;
}

export const CVE_BASE_SCHEMA_TABLES = [
  'cve_records',
  'cve_source_records',
  'cve_affected',
  'cve_cvss',
  'cve_references',
  'cve_chunks',
  'cve_chunk_embeddings',
  'cve_source_checkpoints',
  'cve_indexer_jobs'
] as const;

export const CVE_SCHEMA_TABLES = [
  ...CVE_BASE_SCHEMA_TABLES,
  'cve_fts'
] as const;

export const CVE_V13_DDL = `
  CREATE TABLE IF NOT EXISTS cve_records (
    cve_id TEXT PRIMARY KEY,
    lifecycle_status TEXT NOT NULL DEFAULT 'published',
    title TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    cwe_ids_json TEXT NOT NULL DEFAULT '[]',
    aliases_json TEXT NOT NULL DEFAULT '[]',
    published_at TEXT NOT NULL DEFAULT '',
    modified_at TEXT NOT NULL DEFAULT '',
    severity TEXT NOT NULL DEFAULT 'unknown' CHECK(severity IN ('critical','high','medium','low','none','unknown')),
    cvss_score REAL,
    cvss_version TEXT NOT NULL DEFAULT '',
    cvss_vector TEXT NOT NULL DEFAULT '',
    cvss_source TEXT NOT NULL DEFAULT '',
    kev_listed INTEGER NOT NULL DEFAULT 0,
    kev_date_added TEXT NOT NULL DEFAULT '',
    kev_due_date TEXT NOT NULL DEFAULT '',
    epss_score REAL,
    epss_percentile REAL,
    epss_date TEXT NOT NULL DEFAULT '',
    primary_source TEXT NOT NULL DEFAULT '',
    source_freshness_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_cve_records_severity
    ON cve_records(severity, cvss_score DESC);
  CREATE INDEX IF NOT EXISTS idx_cve_records_published
    ON cve_records(published_at DESC);
  CREATE INDEX IF NOT EXISTS idx_cve_records_kev
    ON cve_records(kev_listed, severity);
  CREATE INDEX IF NOT EXISTS idx_cve_records_status
    ON cve_records(lifecycle_status);

  CREATE TABLE IF NOT EXISTS cve_source_records (
    id TEXT PRIMARY KEY,
    cve_id TEXT NOT NULL REFERENCES cve_records(cve_id) ON DELETE CASCADE,
    source_name TEXT NOT NULL,
    source_url TEXT NOT NULL DEFAULT '',
    retrieved_at TEXT NOT NULL,
    source_published_at TEXT NOT NULL DEFAULT '',
    source_modified_at TEXT NOT NULL DEFAULT '',
    schema_version TEXT NOT NULL DEFAULT '',
    content_hash TEXT NOT NULL,
    raw_payload_json TEXT NOT NULL DEFAULT '{}',
    UNIQUE(cve_id, source_name)
  );

  CREATE INDEX IF NOT EXISTS idx_cve_source_records_source
    ON cve_source_records(source_name, retrieved_at DESC);

  CREATE TABLE IF NOT EXISTS cve_affected (
    id TEXT PRIMARY KEY,
    cve_id TEXT NOT NULL REFERENCES cve_records(cve_id) ON DELETE CASCADE,
    vendor TEXT NOT NULL DEFAULT '',
    product TEXT NOT NULL DEFAULT '',
    package_name TEXT NOT NULL DEFAULT '',
    ecosystem TEXT NOT NULL DEFAULT '',
    cpe TEXT NOT NULL DEFAULT '',
    purl TEXT NOT NULL DEFAULT '',
    version_affected TEXT NOT NULL DEFAULT '',
    version_fixed TEXT NOT NULL DEFAULT '',
    source_name TEXT NOT NULL DEFAULT ''
  );

  CREATE INDEX IF NOT EXISTS idx_cve_affected_cve
    ON cve_affected(cve_id);
  CREATE INDEX IF NOT EXISTS idx_cve_affected_vendor_product
    ON cve_affected(vendor, product);
  CREATE INDEX IF NOT EXISTS idx_cve_affected_ecosystem_pkg
    ON cve_affected(ecosystem, package_name);

  CREATE TABLE IF NOT EXISTS cve_cvss (
    id TEXT PRIMARY KEY,
    cve_id TEXT NOT NULL REFERENCES cve_records(cve_id) ON DELETE CASCADE,
    version TEXT NOT NULL,
    vector TEXT NOT NULL DEFAULT '',
    base_score REAL NOT NULL,
    severity TEXT NOT NULL DEFAULT 'unknown',
    scoring_source TEXT NOT NULL DEFAULT '',
    UNIQUE(cve_id, version, scoring_source)
  );

  CREATE INDEX IF NOT EXISTS idx_cve_cvss_cve
    ON cve_cvss(cve_id);

  CREATE TABLE IF NOT EXISTS cve_references (
    id TEXT PRIMARY KEY,
    cve_id TEXT NOT NULL REFERENCES cve_records(cve_id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    ref_type TEXT NOT NULL DEFAULT 'advisory',
    source_name TEXT NOT NULL DEFAULT '',
    UNIQUE(cve_id, url)
  );

  CREATE INDEX IF NOT EXISTS idx_cve_references_cve
    ON cve_references(cve_id);

  CREATE TABLE IF NOT EXISTS cve_chunks (
    id TEXT PRIMARY KEY,
    cve_id TEXT NOT NULL REFERENCES cve_records(cve_id) ON DELETE CASCADE,
    chunk_index INTEGER NOT NULL,
    chunk_text TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(cve_id, chunk_index)
  );

  CREATE INDEX IF NOT EXISTS idx_cve_chunks_cve
    ON cve_chunks(cve_id);

  CREATE TABLE IF NOT EXISTS cve_chunk_embeddings (
    chunk_id TEXT PRIMARY KEY REFERENCES cve_chunks(id) ON DELETE CASCADE,
    cve_id TEXT NOT NULL REFERENCES cve_records(cve_id) ON DELETE CASCADE,
    model_id TEXT NOT NULL,
    dim INTEGER NOT NULL,
    vector BLOB NOT NULL,
    provider TEXT NOT NULL DEFAULT 'cpu',
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_cve_chunk_embeddings_cve
    ON cve_chunk_embeddings(cve_id);

  CREATE TABLE IF NOT EXISTS cve_source_checkpoints (
    source_name TEXT PRIMARY KEY,
    cursor TEXT NOT NULL DEFAULT '',
    last_attempt_at TEXT NOT NULL DEFAULT '',
    last_success_at TEXT NOT NULL DEFAULT '',
    last_complete_sync_at TEXT NOT NULL DEFAULT '',
    is_complete INTEGER NOT NULL DEFAULT 0,
    record_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT NOT NULL DEFAULT '',
    schema_version TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS cve_indexer_jobs (
    job_id TEXT PRIMARY KEY,
    job_type TEXT NOT NULL,
    level_filter TEXT NOT NULL DEFAULT 'all',
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT NOT NULL DEFAULT '',
    processed_count INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    skipped_count INTEGER NOT NULL DEFAULT 0,
    provider_selected TEXT NOT NULL DEFAULT '',
    attempted_providers_json TEXT NOT NULL DEFAULT '[]',
    fallback_reason TEXT NOT NULL DEFAULT '',
    error_summary TEXT NOT NULL DEFAULT '',
    checkpoint_json TEXT NOT NULL DEFAULT '{}'
  );

  CREATE INDEX IF NOT EXISTS idx_cve_indexer_jobs_status
    ON cve_indexer_jobs(status, started_at DESC);
`;

export const CVE_V13_FTS_DDL = `
  CREATE VIRTUAL TABLE IF NOT EXISTS cve_fts USING fts5(
    cve_id,
    aliases,
    affected,
    cwe,
    description,
    refs
  );
`;

export function applyCveSchema(conn: CveSchemaConnLike, ftsSupported = true): void {
  conn.exec(CVE_V13_DDL);
  if (ftsSupported && !conn._mockFts5Disabled) {
    try {
      conn.exec(CVE_V13_FTS_DDL);
    } catch {
      // Gracefully skip FTS5 virtual table creation when SQLite lacks FTS5.
    }
  }
}
