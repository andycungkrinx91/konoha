import { embedBatch } from '@konoha/kernel';
import { searchCveVectors } from './indexer.js';
import {
  getCveById,
  getCveDatasetStatus,
  listCvesByLevel,
  searchCvesFts
} from './store.js';
import {
  normalizeCveId,
  sanitizeUntrustedText,
  type CveCanonicalRecord,
  type CveDbConnection,
  type CveDetailRecord,
  type CveEmbedFn,
  type CveFilterOptions,
  type CveSearchHit,
  type CveSeverity
} from './types.js';

export {
  syncAuthoritativeCveSources as syncCveSources
} from './sources.js';
export {
  buildCveIndex as buildCveIndexService,
  rebuildCveDerivedIndexes as rebuildCveIndex,
  retryFailedCveIndexJobs as retryCveIndex,
  getCveIndexerDoctor as getCveIndexerDiagnostics
} from './indexer.js';
export {
  getCveDatasetStatus as getCveDatasetStatusService
} from './store.js';

export interface CveHybridSearchOptions {
  embedFn?: CveEmbedFn;
  enableVector?: boolean;
}

export interface CveHybridSearchResponse {
  query: string;
  items: CveSearchHit[];
  total: number;
  mode: 'exact' | 'hybrid' | 'fts5' | 'like' | 'empty';
  warnings: string[];
  dataset: {
    total_records: number;
    fts_ready: boolean;
    vectorized_cve_count: number;
  };
}

export interface CveLookupResponse {
  found: boolean;
  query: string;
  record: CveDetailRecord | null;
  warnings: string[];
}

export interface CveListLevelResponse {
  level: CveSeverity | 'all';
  items: CveCanonicalRecord[];
  total: number;
  warnings: string[];
}

const EXACT_CVE_OR_GHSA_RE = /^(?:CVE-\d{4}-\d{4,}|GHSA-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})$/i;
const RRF_K = 60;

/** Exact structured lookup by canonical CVE ID or alias (never vector-only). */
export function lookupCve(conn: CveDbConnection, idOrAlias: string): CveLookupResponse {
  const clean = normalizeCveId(idOrAlias);
  const status = getCveDatasetStatus(conn);
  const record = clean ? getCveById(conn, clean) : null;
  const warnings = [...status.warnings];
  if (!record && status.total_records > 0 && clean) {
    warnings.push(`not_found:${clean}: No canonical CVE or alias matching "${clean}" in local store.`);
  }
  return { found: Boolean(record), query: clean, record, warnings };
}

/** List canonical CVEs for a severity level (`critical`..`unknown` or `all`) with dataset warnings. */
export function listCvesByLevelService(
  conn: CveDbConnection,
  level: CveSeverity | 'all',
  options: Omit<CveFilterOptions, 'severity'> = {}
): CveListLevelResponse {
  const status = getCveDatasetStatus(conn);
  const res = listCvesByLevel(conn, level, options);
  return {
    level,
    items: res.items,
    total: res.total,
    warnings: status.warnings
  };
}

function fuseRrfHits(ftsHits: CveSearchHit[], vecHits: CveSearchHit[], limit: number): CveSearchHit[] {
  const scores = new Map<string, { hit: CveSearchHit; rrf: number; modes: Set<string> }>();

  const addList = (list: CveSearchHit[], mode: string): void => {
    for (let i = 0; i < list.length; i += 1) {
      const hit = list[i];
      const id = hit.record.cve_id;
      const inc = 1 / (RRF_K + i + 1);
      const prev = scores.get(id);
      if (prev) {
        prev.rrf += inc;
        prev.modes.add(mode);
      } else {
        scores.set(id, { hit, rrf: inc, modes: new Set([mode]) });
      }
    }
  };

  addList(ftsHits, 'fts5');
  addList(vecHits, 'vector');

  return Array.from(scores.values())
    .sort((a, b) => b.rrf - a.rrf)
    .slice(0, limit)
    .map((entry) => ({
      ...entry.hit,
      score: Number(entry.rrf.toFixed(5)),
      match_mode: entry.modes.size > 1 ? 'hybrid' : (entry.modes.has('vector') ? 'vector' : entry.hit.match_mode)
    }));
}

/**
 * Hybrid CVE search combining exact ID/alias lookup, isolated FTS5, and
 * optional semantic vector search (RRF), gracefully degrading when unindexed.
 */
export async function searchCveHybrid(
  conn: CveDbConnection,
  query: string,
  filters: CveFilterOptions = {},
  options: CveHybridSearchOptions = {}
): Promise<CveHybridSearchResponse> {
  const cleanQuery = sanitizeUntrustedText(query, 512);
  const status = getCveDatasetStatus(conn);
  const warnings = [...status.warnings];
  const dataset = {
    total_records: status.total_records,
    fts_ready: status.fts_ready,
    vectorized_cve_count: status.vectorized_cve_count
  };

  if (status.total_records === 0) {
    return { query: cleanQuery, items: [], total: 0, mode: 'empty', warnings, dataset };
  }

  if (EXACT_CVE_OR_GHSA_RE.test(cleanQuery)) {
    const exact = getCveById(conn, cleanQuery);
    if (exact) {
      return {
        query: cleanQuery,
        items: [{
          record: exact,
          score: 1.0,
          match_mode: 'exact',
          matched_snippet: exact.title || exact.description.slice(0, 220)
        }],
        total: 1,
        mode: 'exact',
        warnings,
        dataset
      };
    }
  }

  const limit = Math.max(1, Math.min(100, Number(filters.limit || 20)));
  const ftsHits = searchCvesFts(conn, cleanQuery, { ...filters, limit: Math.min(100, limit * 2) });

  let vecHits: CveSearchHit[] = [];
  if (options.enableVector !== false && cleanQuery && status.vectorized_chunk_count > 0) {
    try {
      const embedFn: CveEmbedFn = options.embedFn || ((texts) => embedBatch(texts));
      const embedded = await embedFn([cleanQuery]);
      const qVec = Array.isArray(embedded) ? embedded[0] : null;
      if (qVec && qVec.length > 0) {
        vecHits = searchCveVectors(conn, qVec, { ...filters, limit: Math.min(100, limit * 2) });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      warnings.push(`vector_search_degraded: Semantic query skipped (${msg}); returning FTS5 results.`);
    }
  }

  if (vecHits.length > 0) {
    const fused = fuseRrfHits(ftsHits, vecHits, limit);
    return { query: cleanQuery, items: fused, total: fused.length, mode: 'hybrid', warnings, dataset };
  }

  const trimmed = ftsHits.slice(0, limit);
  const mode: CveHybridSearchResponse['mode'] = trimmed[0]?.match_mode === 'like'
    ? 'like'
    : (trimmed[0]?.match_mode === 'exact' ? 'exact' : 'fts5');
  return { query: cleanQuery, items: trimmed, total: trimmed.length, mode, warnings, dataset };
}
