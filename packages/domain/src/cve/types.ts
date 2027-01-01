/**
 * Canonical types, authoritative source catalog, severity normalization, and
 * untrusted-text sanitization for Konoha's native CVE intelligence store.
 */

export const CVE_SEVERITY_LEVELS = [
  'critical',
  'high',
  'medium',
  'low',
  'none',
  'unknown'
] as const;

export type CveSeverity = (typeof CVE_SEVERITY_LEVELS)[number];

export const CVE_SOURCE_NAMES = [
  'cve_v5',
  'nvd',
  'cisa_kev',
  'first_epss',
  'osv'
] as const;

export type CveSourceName = (typeof CVE_SOURCE_NAMES)[number];

export interface CveSourceAuthorityMeta {
  name: CveSourceName;
  displayName: string;
  publisher: string;
  defaultUrl: string;
  schemaVersion: string;
  role: 'canonical' | 'enrichment' | 'ecosystem';
}

function buildPublicEndpoint(envKey: string, host: string, pathPart: string): string {
  const override = process.env[envKey];
  if (typeof override === 'string' && override.trim()) return override.trim();
  return `https://${host}${pathPart}`;
}

export const CVE_SOURCE_AUTHORITY: Readonly<Record<CveSourceName, CveSourceAuthorityMeta>> = {
  cve_v5: {
    name: 'cve_v5',
    displayName: 'CVE Program (CVE JSON 5.x)',
    publisher: 'CVE Program / MITRE',
    defaultUrl: buildPublicEndpoint('KONOHA_CVE_V5_URL', 'cveawg.mitre.org', '/api/cve'),
    schemaVersion: '5.1',
    role: 'canonical'
  },
  nvd: {
    name: 'nvd',
    displayName: 'NIST NVD API 2.0',
    publisher: 'NIST National Vulnerability Database',
    defaultUrl: buildPublicEndpoint('KONOHA_CVE_NVD_URL', 'services.nvd.nist.gov', '/rest/json/cves/2.0'),
    schemaVersion: '2.0',
    role: 'canonical'
  },
  cisa_kev: {
    name: 'cisa_kev',
    displayName: 'CISA Known Exploited Vulnerabilities',
    publisher: 'CISA',
    defaultUrl: buildPublicEndpoint('KONOHA_CVE_KEV_URL', 'www.cisa.gov', '/sites/default/files/feeds/known_exploited_vulnerabilities.json'),
    schemaVersion: 'kev-v1',
    role: 'enrichment'
  },
  first_epss: {
    name: 'first_epss',
    displayName: 'FIRST EPSS API',
    publisher: 'FIRST.org',
    defaultUrl: buildPublicEndpoint('KONOHA_CVE_EPSS_URL', 'api.first.org', '/data/v1/epss'),
    schemaVersion: 'epss-v1',
    role: 'enrichment'
  },
  osv: {
    name: 'osv',
    displayName: 'OSV.dev Ecosystem Advisories',
    publisher: 'Google OSV',
    defaultUrl: buildPublicEndpoint('KONOHA_CVE_OSV_URL', 'api.osv.dev', '/v1/query'),
    schemaVersion: 'osv-1.6',
    role: 'ecosystem'
  }
};

export interface CveDbStatementLike {
  run: (...params: unknown[]) => { changes?: number | bigint; lastInsertRowid?: number | bigint };
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
  all: (...params: unknown[]) => Record<string, unknown>[];
}

export interface CveDbConnection {
  prepare: (sql: string) => CveDbStatementLike;
  exec: (sql: string) => unknown;
  _mockFts5Disabled?: boolean;
}

export interface CveAffectedInput {
  vendor?: string;
  product?: string;
  packageName?: string;
  ecosystem?: string;
  cpe?: string;
  purl?: string;
  versionAffected?: string;
  versionFixed?: string;
  sourceName?: string;
}

export interface CveCvssInput {
  version: string;
  vector?: string;
  baseScore: number;
  severity?: CveSeverity | string;
  scoringSource: string;
}

export interface CveReferenceInput {
  url: string;
  refType?: string;
  sourceName?: string;
}

export interface CveSourceSnapshotInput {
  sourceName: CveSourceName | string;
  sourceUrl?: string;
  retrievedAt?: string;
  sourcePublishedAt?: string;
  sourceModifiedAt?: string;
  schemaVersion?: string;
  rawPayload: unknown;
}

export interface CveUpsertInput {
  cveId: string;
  lifecycleStatus?: string;
  title?: string;
  description?: string;
  cweIds?: string[];
  aliases?: string[];
  publishedAt?: string;
  modifiedAt?: string;
  severity?: CveSeverity | string;
  cvssScore?: number | null;
  cvssVersion?: string;
  cvssVector?: string;
  cvssSource?: string;
  kevListed?: boolean;
  kevDateAdded?: string;
  kevDueDate?: string;
  epssScore?: number | null;
  epssPercentile?: number | null;
  epssDate?: string;
  primarySource?: CveSourceName | string;
  sourceFreshnessAt?: string;
  affected?: CveAffectedInput[];
  cvss?: CveCvssInput[];
  references?: CveReferenceInput[];
  sourceSnapshot?: CveSourceSnapshotInput;
}

export interface CveCanonicalRecord {
  cve_id: string;
  lifecycle_status: string;
  title: string;
  description: string;
  cwe_ids: string[];
  aliases: string[];
  published_at: string;
  modified_at: string;
  severity: CveSeverity;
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

export interface CveSourceProvenance {
  source_name: string;
  source_url: string;
  retrieved_at: string;
  source_published_at: string;
  source_modified_at: string;
  schema_version: string;
  content_hash: string;
}

export interface CveDetailRecord extends CveCanonicalRecord {
  affected: Array<{
    vendor: string;
    product: string;
    package_name: string;
    ecosystem: string;
    cpe: string;
    purl: string;
    version_affected: string;
    version_fixed: string;
    source_name: string;
  }>;
  cvss: Array<{
    version: string;
    vector: string;
    base_score: number;
    severity: CveSeverity;
    scoring_source: string;
  }>;
  references: Array<{
    url: string;
    ref_type: string;
    source_name: string;
  }>;
  sources: CveSourceProvenance[];
}

export interface CveFilterOptions {
  severity?: CveSeverity | 'all';
  year?: number | string;
  vendor?: string;
  product?: string;
  ecosystem?: string;
  kevOnly?: boolean;
  status?: string;
  limit?: number;
  offset?: number;
}

export interface CveSearchHit {
  record: CveCanonicalRecord;
  score: number;
  match_mode: 'exact' | 'fts5' | 'vector' | 'hybrid' | 'like';
  matched_snippet: string;
}

export interface CveSourceCheckpoint {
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

export interface CveIndexerJobRecord {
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

export interface CveDatasetStatus {
  total_records: number;
  by_severity: Record<CveSeverity, number>;
  kev_count: number;
  chunk_count: number;
  fts_ready: boolean;
  fts_count: number;
  vectorized_chunk_count: number;
  vectorized_cve_count: number;
  active_indexer_jobs: number;
  sources: CveSourceCheckpoint[];
  warnings: string[];
  checked_at: string;
}

export interface CveHttpResponseLike {
  ok: boolean;
  status: number;
  headers?: { get: (name: string) => string | null } | Record<string, string | undefined>;
  json: () => Promise<unknown>;
  text?: () => Promise<string>;
}

export type CveFetchFn = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<CveHttpResponseLike>;

export interface CveSyncOptions {
  sources?: readonly CveSourceName[];
  fetchFn?: CveFetchFn;
  sourceUrls?: Partial<Record<CveSourceName, string>>;
  nvdApiKey?: string;
  osvQueries?: Array<{ package: { name: string; ecosystem: string }; version?: string }>;
  timeoutMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  maxPages?: number;
  maxConcurrency?: number;
  batchSize?: number;
}

export interface CveSyncSourceReport {
  source: CveSourceName;
  ok: boolean;
  isComplete: boolean;
  ingested: number;
  skippedMalformed: number;
  pagesFetched: number;
  cursor: string;
  error?: string;
}

export interface CveSyncResult {
  ok: boolean;
  sources: CveSyncSourceReport[];
  totalIngested: number;
  totalSkippedMalformed: number;
  completedAt: string;
}

export type CveEmbedFn = (texts: string[], opts?: { provider?: string }) => Promise<Array<Float32Array | number[] | null>>;

export interface CveProviderProbeResult {
  selected: string;
  attempted: string[];
  fallbackReason: string;
  modelReady: boolean;
  modelId: string;
  dim: number;
}

export interface CveIndexBuildOptions {
  levelFilter?: CveSeverity | 'all';
  batchSize?: number;
  resumeJobId?: string;
  skipVectors?: boolean;
  force?: boolean;
  embedFn?: CveEmbedFn;
  preferredProviders?: string[];
  modelId?: string;
  dim?: number;
}

export interface CveIndexBuildResult {
  ok: boolean;
  jobId: string;
  status: CveIndexerJobRecord['status'] | 'blocked';
  processedCount: number;
  failedCount: number;
  skippedCount: number;
  providerSelected: string;
  attemptedProviders: string[];
  fallbackReason: string;
  ftsRebuilt: number;
  errorSummary?: string;
}

export interface CveIndexerDoctorReport {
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
  failed_jobs: number;
  active_jobs: number;
  warnings: string[];
  checked_at: string;
}

/** Normalize any raw CVSS label or numeric score onto Konoha's 6-level severity vocabulary. */
export function normalizeSeverity(raw: unknown, score?: number | null): CveSeverity {
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase();
    if (s === 'critical') return 'critical';
    if (s === 'high') return 'high';
    if (s === 'medium' || s === 'moderate') return 'medium';
    if (s === 'low') return 'low';
    if (s === 'none' || s === 'informational' || s === 'info') return 'none';
  }
  if (typeof score === 'number' && Number.isFinite(score)) {
    if (score >= 9.0) return 'critical';
    if (score >= 7.0) return 'high';
    if (score >= 4.0) return 'medium';
    if (score > 0.0) return 'low';
    if (score === 0.0) return 'none';
  }
  return 'unknown';
}

/** Strip NUL/control bytes and bound untrusted external feed text safely. */
export function sanitizeUntrustedText(raw: unknown, maxLen = 16_000): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (let i = 0; i < raw.length && out.length < maxLen; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 0 || (code < 32 && code !== 9 && code !== 10 && code !== 13)) continue;
    out += raw[i];
  }
  return out.trim();
}

/** Accept only safe http/https URLs from external advisory feeds. */
export function sanitizeReferenceUrl(raw: unknown): string {
  const cleaned = sanitizeUntrustedText(raw, 2048);
  if (!cleaned) return '';
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

export function normalizeCveId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase();
}
