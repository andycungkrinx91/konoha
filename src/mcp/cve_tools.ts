/**
 * Agent-safe read-only MCP tool for local CVE intelligence retrieval (`cve_lookup`).
 *
 * Security & correctness invariants:
 *  - Strictly read-only against local SQLite v13 CVE tables (zero network or shell access).
 *  - Never returns raw upstream source payloads, tokens, env vars, or host filesystem paths.
 *  - Marks every response `evidence_only: true` with an explicit notice that retrieved CVE
 *    intelligence is NOT an applicability verdict.
 */

'use strict';

import type { CveLookupToolParams, CveLookupToolResponse, CveSeverityLevel } from '@konoha/contracts';
import { applyCveSchema, dbFacade } from '@konoha/kernel';
import { cve as cveDomain } from '@konoha/domain';
import type { CveDbConnection, CveEmbedFn, CveSeverity } from '@konoha/domain/cve';

const VALID_SEVERITIES = new Set<string>([...cveDomain.CVE_SEVERITY_LEVELS, 'all']);
const VALID_MODES = new Set<string>(['exact', 'fts', 'hybrid']);

const APPLICABILITY_NOTICE =
  'Local CVE intelligence is evidence only and NOT an applicability verdict. ' +
  'Verify installed version, distro backports, and reachability per akatsuki-skill/blue-team/cve-applicability-analysis.';

export interface CveToolDeps {
  conn?: CveDbConnection | null;
  dbPath?: string | null;
  embedFn?: CveEmbedFn;
}

function toTrimmedStr(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function buildProvenance(status: ReturnType<typeof cveDomain.getCveDatasetStatusService>) {
  return {
    store: 'local_sqlite_cve_v13' as const,
    total_records: status.total_records,
    fts_ready: status.fts_ready,
    vectorized_cve_count: status.vectorized_cve_count,
    sources: status.sources.map((s) => ({
      source_name: s.source_name,
      is_complete: s.is_complete,
      last_success_at: s.last_success_at,
      record_count: s.record_count
    }))
  };
}

function parseLookupInput(rawArgs: Record<string, unknown>): {
  ok: true;
  cveId: string;
  query: string;
  severity?: CveSeverityLevel | 'all';
  year?: string;
  vendor?: string;
  product?: string;
  ecosystem?: string;
  kevOnly: boolean;
  mode: 'exact' | 'fts' | 'hybrid';
  limit: number;
} | { ok: false; error: string } {
  const args = rawArgs as CveLookupToolParams & Record<string, unknown>;
  const cveId = toTrimmedStr(args.cve_id);
  const query = toTrimmedStr(args.query);
  const rawSev = toTrimmedStr(args.severity).toLowerCase();
  if (rawSev && !VALID_SEVERITIES.has(rawSev)) {
    return { ok: false, error: `Invalid severity "${rawSev}". Expected one of: ${Array.from(VALID_SEVERITIES).join(', ')}.` };
  }
  const rawMode = toTrimmedStr(args.mode).toLowerCase();
  if (rawMode && !VALID_MODES.has(rawMode)) {
    return { ok: false, error: `Invalid mode "${rawMode}". Expected one of: exact, fts, hybrid.` };
  }
  const mode: 'exact' | 'fts' | 'hybrid' = (rawMode as 'exact' | 'fts' | 'hybrid') || (cveId ? 'exact' : 'fts');
  const year = args.year !== undefined && args.year !== null ? String(args.year).trim() : '';
  const limitRaw = typeof args.limit === 'number' && Number.isFinite(args.limit) ? args.limit : 10;
  const limit = Math.max(1, Math.min(50, Math.floor(limitRaw)));
  return {
    ok: true,
    cveId,
    query,
    severity: rawSev ? (rawSev as CveSeverityLevel | 'all') : undefined,
    year: year || undefined,
    vendor: toTrimmedStr(args.vendor) || undefined,
    product: toTrimmedStr(args.product) || undefined,
    ecosystem: toTrimmedStr(args.ecosystem) || undefined,
    kevOnly: Boolean(args.kev_only),
    mode,
    limit
  };
}

function errorResponse(error: string): CveLookupToolResponse {
  return {
    ok: false,
    evidence_only: true,
    applicability_notice: APPLICABILITY_NOTICE,
    mode: 'empty',
    query: '',
    total: 0,
    provenance: {
      store: 'local_sqlite_cve_v13',
      total_records: 0,
      fts_ready: false,
      vectorized_cve_count: 0,
      sources: []
    },
    warnings: [],
    error
  };
}

/** Synchronous local CVE lookup (supports exact ID/alias lookup and FTS5/filter queries). */
export function handleCveLookupSync(
  rawArgs: Record<string, unknown> = {},
  deps: CveToolDeps = {}
): CveLookupToolResponse {
  const parsed = parseLookupInput(rawArgs);
  if (!parsed.ok) return errorResponse(parsed.error);

  const ownedConn = deps.conn ? null : dbFacade.getConnection(deps.dbPath ?? null, false);
  const conn = (deps.conn ?? ownedConn!) as CveDbConnection;
  try {
    applyCveSchema(conn);
    const status = cveDomain.getCveDatasetStatusService(conn);
    const provenance = buildProvenance(status);

    if (parsed.cveId || (parsed.mode === 'exact' && parsed.query)) {
      const target = parsed.cveId || parsed.query;
      const res = cveDomain.lookupCve(conn, target);
      return {
        ok: true,
        evidence_only: true,
        applicability_notice: APPLICABILITY_NOTICE,
        mode: status.total_records === 0 ? 'empty' : 'exact',
        query: res.query,
        found: res.found,
        record: res.record,
        total: res.found ? 1 : 0,
        provenance,
        warnings: res.warnings
      };
    }

    const hits = cveDomain.searchCvesFts(conn, parsed.query, {
      severity: parsed.severity as CveSeverity | 'all' | undefined,
      year: parsed.year,
      vendor: parsed.vendor,
      product: parsed.product,
      ecosystem: parsed.ecosystem,
      kevOnly: parsed.kevOnly,
      limit: parsed.limit
    });
    const mode: CveLookupToolResponse['mode'] = status.total_records === 0
      ? 'empty'
      : (hits[0]?.match_mode === 'like' ? 'like' : (hits[0]?.match_mode === 'exact' ? 'exact' : 'fts5'));

    return {
      ok: true,
      evidence_only: true,
      applicability_notice: APPLICABILITY_NOTICE,
      mode,
      query: parsed.query,
      items: hits,
      total: hits.length,
      provenance,
      warnings: status.warnings
    };
  } finally {
    if (ownedConn) ownedConn.close();
  }
}

/** Async local CVE lookup supporting `exact`, `fts`, and `hybrid` (FTS5 + vector RRF) retrieval. */
export async function handleCveLookup(
  rawArgs: Record<string, unknown> = {},
  deps: CveToolDeps = {}
): Promise<CveLookupToolResponse> {
  const parsed = parseLookupInput(rawArgs);
  if (!parsed.ok) return errorResponse(parsed.error);
  if (parsed.mode !== 'hybrid' || parsed.cveId) {
    return handleCveLookupSync(rawArgs, deps);
  }

  const ownedConn = deps.conn ? null : dbFacade.getConnection(deps.dbPath ?? null, false);
  const conn = (deps.conn ?? ownedConn!) as CveDbConnection;
  try {
    applyCveSchema(conn);
    const status = cveDomain.getCveDatasetStatusService(conn);
    const res = await cveDomain.searchCveHybrid(
      conn,
      parsed.query,
      {
        severity: parsed.severity as CveSeverity | 'all' | undefined,
        year: parsed.year,
        vendor: parsed.vendor,
        product: parsed.product,
        ecosystem: parsed.ecosystem,
        kevOnly: parsed.kevOnly,
        limit: parsed.limit
      },
      { enableVector: true, embedFn: deps.embedFn }
    );
    return {
      ok: true,
      evidence_only: true,
      applicability_notice: APPLICABILITY_NOTICE,
      mode: res.mode,
      query: res.query,
      items: res.items,
      total: res.total,
      provenance: buildProvenance(status),
      warnings: res.warnings
    };
  } finally {
    if (ownedConn) ownedConn.close();
  }
}

module.exports = { handleCveLookup, handleCveLookupSync };
