/**
 * Same-origin Web UI API client for `/api/v1/cve/*`.
 * Client DTO shapes mirror `packages/contracts/src/cve.ts`.
 */

import { apiRequest } from '../api.ts';

export type WebCveSeverity = 'critical' | 'high' | 'medium' | 'low' | 'none' | 'unknown';
export type WebCveSource = 'cve_v5' | 'nvd' | 'cisa_kev' | 'first_epss' | 'osv';
export type WebCveMatchMode = 'exact' | 'fts5' | 'vector' | 'hybrid' | 'like';

export interface WebCveSummary {
  cve_id: string;
  lifecycle_status: string;
  title: string;
  description: string;
  cwe_ids: string[];
  aliases: string[];
  published_at: string;
  modified_at: string;
  severity: WebCveSeverity;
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

interface WebCveAffected {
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

interface WebCveCvss {
  version: string;
  vector: string;
  base_score: number;
  severity: WebCveSeverity;
  scoring_source: string;
}

interface WebCveReference {
  url: string;
  ref_type: string;
  source_name: string;
}

interface WebCveProvenance {
  source_name: string;
  source_url: string;
  retrieved_at: string;
  source_published_at: string;
  source_modified_at: string;
  schema_version: string;
  content_hash: string;
}

export interface WebCveDetail extends WebCveSummary {
  affected: WebCveAffected[];
  cvss: WebCveCvss[];
  references: WebCveReference[];
  sources: WebCveProvenance[];
}

export interface WebCveSearchHit {
  record: WebCveSummary;
  score: number;
  match_mode: WebCveMatchMode;
  matched_snippet: string;
}

interface WebCveCheckpoint {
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

interface WebCveIndexerJob {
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

export interface WebCveStatusResponse {
  ok: boolean;
  total_records: number;
  by_severity: Record<WebCveSeverity, number>;
  kev_count: number;
  chunk_count: number;
  fts_ready: boolean;
  fts_count: number;
  vectorized_chunk_count: number;
  vectorized_cve_count: number;
  active_indexer_jobs: number;
  sources: WebCveCheckpoint[];
  warnings: string[];
  checked_at: string;
}

interface WebCveSearchResponse {
  ok: boolean;
  query: string;
  items: WebCveSearchHit[];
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

interface WebCveDetailResponse {
  ok: boolean;
  found: boolean;
  query: string;
  record: WebCveDetail | null;
  warnings: string[];
}

export interface WebCveIndexerStatusResponse {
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
  failed_jobs: WebCveIndexerJob[];
  recent_jobs: WebCveIndexerJob[];
  sources: WebCveCheckpoint[];
  warnings: string[];
}

export interface WebCveIndexerActionResponse {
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
    source: WebCveSource;
    ok: boolean;
    is_complete: boolean;
    ingested: number;
    skipped_malformed: number;
    pages_fetched: number;
    error?: string;
  }>;
  error?: string;
}

export interface WebCveSearchParams {
  q?: string;
  severity?: WebCveSeverity | 'all';
  year?: string;
  vendor?: string;
  product?: string;
  ecosystem?: string;
  kev?: boolean;
  semantic?: boolean;
  limit?: number;
  offset?: number;
}

function buildSearchQuery(params: WebCveSearchParams): string {
  const sp = new URLSearchParams();
  if (params.q && params.q.trim()) sp.set('q', params.q.trim());
  if (params.severity && params.severity !== 'all') sp.set('severity', params.severity);
  if (params.year && params.year.trim()) sp.set('year', params.year.trim());
  if (params.vendor && params.vendor.trim()) sp.set('vendor', params.vendor.trim());
  if (params.product && params.product.trim()) sp.set('product', params.product.trim());
  if (params.ecosystem && params.ecosystem.trim()) sp.set('ecosystem', params.ecosystem.trim());
  if (params.kev) sp.set('kev', '1');
  if (params.semantic) sp.set('semantic', '1');
  if (typeof params.limit === 'number') sp.set('limit', String(params.limit));
  if (typeof params.offset === 'number' && params.offset > 0) sp.set('offset', String(params.offset));
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

export const cveApi = {
  status(): Promise<WebCveStatusResponse> {
    return apiRequest('/api/v1/cve/status', { method: 'GET' });
  },

  search(params: WebCveSearchParams = {}): Promise<WebCveSearchResponse> {
    return apiRequest(`/api/v1/cve/search${buildSearchQuery(params)}`, { method: 'GET' });
  },

  getById(cveId: string): Promise<WebCveDetailResponse> {
    return apiRequest(`/api/v1/cve/${encodeURIComponent(cveId.trim())}`, { method: 'GET' });
  },

  indexerStatus(probe = false): Promise<WebCveIndexerStatusResponse> {
    return apiRequest(`/api/v1/cve/indexer/status${probe ? '?probe=1' : ''}`, { method: 'GET' });
  },

  triggerSync(body: { source?: WebCveSource | 'all'; sources?: WebCveSource[]; max_pages?: number } = {}): Promise<WebCveIndexerActionResponse> {
    return apiRequest('/api/v1/cve/indexer/sync', {
      method: 'POST',
      body: JSON.stringify(body)
    });
  },

  triggerRebuild(body: { vectors?: boolean; level?: WebCveSeverity | 'all' } = {}): Promise<WebCveIndexerActionResponse> {
    return apiRequest('/api/v1/cve/indexer/rebuild', {
      method: 'POST',
      body: JSON.stringify(body)
    });
  },

  triggerRetry(body: { job_id?: string } = {}): Promise<WebCveIndexerActionResponse> {
    return apiRequest('/api/v1/cve/indexer/retry', {
      method: 'POST',
      body: JSON.stringify(body)
    });
  }
};
