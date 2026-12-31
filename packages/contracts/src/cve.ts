/**
 * Shared type-only contract for Konoha's native CVE Intelligence surface
 * across CLI, MCP (`cve_lookup`), HTTP Web API (`/api/v1/cve/*`), and Web UI.
 *
 * Types only: zero runtime statements, I/O, or side effects.
 */

export type CveSeverityLevel = 'critical' | 'high' | 'medium' | 'low' | 'none' | 'unknown';

export type CveSourceKind = 'cve_v5' | 'nvd' | 'cisa_kev' | 'first_epss' | 'osv';

export type CveSearchMatchMode = 'exact' | 'fts5' | 'vector' | 'hybrid' | 'like';

export interface CveRecordSummary {
  cve_id: string;
  lifecycle_status: string;
  title: string;
  description: string;
  cwe_ids: string[];
  aliases: string[];
  published_at: string;
  modified_at: string;
  severity: CveSeverityLevel;
  cvss_score: number | null;
  cvss_version: string;
  cvss_vector: string;
  cvss_source: string;
  kev_listed: boolean;
  kev_date_added: string;
  kev_due_date: string;
  epss_score: number | null;
  epss_percentile: number | null;
  epss_date: string;
  primary_source: string;
  source_freshness_at: string;
  created_at: string;
  updated_at: string;
}

export interface CveAffectedItem {
  vendor: string;
  product: string;
  package_name: string;
  ecosystem: string;
  cpe: string;
  purl: string;
  version_affected: string;
  version_fixed: string;
  source_name: string;
}

export interface CveCvssMetric {
  version: string;
  vector: string;
  base_score: number;
  severity: CveSeverityLevel;
  scoring_source: string;
}

export interface CveReferenceItem {
  url: string;
  ref_type: string;
  source_name: string;
}

export interface CveProvenanceRecord {
  source_name: string;
  source_url: string;
  retrieved_at: string;
  source_published_at: string;
  source_modified_at: string;
  schema_version: string;
  content_hash: string;
}

export interface CveRecordDetail extends CveRecordSummary {
  affected: CveAffectedItem[];
  cvss: CveCvssMetric[];
  references: CveReferenceItem[];
  sources: CveProvenanceRecord[];
}

export interface CveSearchResultItem {
  record: CveRecordSummary;
  score: number;
  match_mode: CveSearchMatchMode;
  matched_snippet: string;
}

export interface CveSourceCheckpointView {
  source_name: string;
  cursor: string;
  last_attempt_at: string;
  last_success_at: string;
  last_complete_sync_at: string;
  is_complete: boolean;
  record_count: number;
  last_error: string;
  schema_version: string;
  updated_at: string;
}

export interface CveIndexerJobView {
  job_id: string;
  job_type: string;
  level_filter: string;
  status: 'running' | 'completed' | 'partial' | 'failed';
  started_at: string;
  finished_at: string;
  processed_count: number;
  failed_count: number;
  skipped_count: number;
  provider_selected: string;
  attempted_providers: string[];
  fallback_reason: string;
  error_summary: string;
  checkpoint: Record<string, unknown>;
}

export interface CveStatusApiResponse {
  ok: boolean;
  total_records: number;
  by_severity: Record<CveSeverityLevel, number>;
  kev_count: number;
  chunk_count: number;
  fts_ready: boolean;
  fts_count: number;
  vectorized_chunk_count: number;
  vectorized_cve_count: number;
  active_indexer_jobs: number;
  sources: CveSourceCheckpointView[];
  warnings: string[];
  checked_at: string;
}

export interface CveSearchApiResponse {
  ok: boolean;
  query: string;
  items: CveSearchResultItem[];
  total: number;
  limit: number;
  offset: number;
  mode: 'exact' | 'hybrid' | 'fts5' | 'like' | 'empty';
  warnings: string[];
  dataset: {
    total_records: number;
    fts_ready: boolean;
    vectorized_cve_count: number;
  };
}

export interface CveDetailApiResponse {
  ok: boolean;
  found: boolean;
  query: string;
  record: CveRecordDetail | null;
  warnings: string[];
}

export interface CveIndexerStatusApiResponse {
  ok: boolean;
  provider_selected: string;
  attempted_providers: string[];
  fallback_reason: string;
  model_ready: boolean;
  fts_ready: boolean;
  vector_ready: boolean;
  canonical_count: number;
  chunk_count: number;
  vectorized_count: number;
  active_jobs: number;
  failed_jobs: CveIndexerJobView[];
  recent_jobs: CveIndexerJobView[];
  sources: CveSourceCheckpointView[];
  warnings: string[];
}

export interface CveIndexerActionApiResponse {
  ok: boolean;
  action: 'sync' | 'rebuild' | 'retry';
  job_id?: string;
  status?: string;
  processed?: number;
  failed?: number;
  skipped?: number;
  fts_rebuilt?: number;
  provider_selected?: string;
  fallback_reason?: string;
  total_ingested?: number;
  skipped_malformed?: number;
  sources?: Array<{
    source: CveSourceKind;
    ok: boolean;
    is_complete: boolean;
    ingested: number;
    skipped_malformed: number;
    pages_fetched: number;
    error?: string;
  }>;
  error?: string;
}

export interface CveLookupToolParams {
  cve_id?: string;
  query?: string;
  severity?: CveSeverityLevel | 'all';
  year?: number | string;
  vendor?: string;
  product?: string;
  ecosystem?: string;
  kev_only?: boolean;
  mode?: 'exact' | 'fts' | 'hybrid';
  limit?: number;
}

export interface CveLookupToolResponse {
  ok: boolean;
  evidence_only: true;
  applicability_notice: string;
  mode: 'exact' | 'hybrid' | 'fts5' | 'like' | 'empty';
  query: string;
  found?: boolean;
  record?: CveRecordDetail | null;
  items?: CveSearchResultItem[];
  total: number;
  provenance: {
    store: 'local_sqlite_cve_v13';
    total_records: number;
    fts_ready: boolean;
    vectorized_cve_count: number;
    sources: Array<{
      source_name: string;
      is_complete: boolean;
      last_success_at: string;
      record_count: number;
    }>;
  };
  warnings: string[];
  error?: string;
}
