/**
 * Web REST API Controller for Konoha Native CVE Intelligence (`/api/v1/cve/*`).
 *
 * Security & durability invariants:
 *  - All routes sit behind `verifyApiAuthentication` (session/token auth + CSRF on POST).
 *  - Mutating indexer routes enforce a concurrent-job guard (`409 Conflict`).
 *  - Never exposes raw upstream source payloads, tokens, env vars, or sensitive host paths.
 */

'use strict';

import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
  CveDetailApiResponse,
  CveIndexerActionApiResponse,
  CveIndexerStatusApiResponse,
  CveSearchApiResponse,
  CveSeverityLevel,
  CveSourceKind,
  CveStatusApiResponse
} from '@konoha/contracts';
import { applyCveSchema, dbFacade } from '@konoha/kernel';
import { cve as cveDomain } from '@konoha/domain';
import type { CveDbConnection, CveEmbedFn, CveFetchFn, CveSeverity, CveSourceName } from '@konoha/domain/cve';
import type { ApiAuthMode, ApiAuthSession } from '../api_auth.js';
import { BodyParseError, sendSafeError } from './safety.js';

const common = require('./common') as typeof import('./common');
const { sendJson, parseBody } = common;

export interface CveControllerDeps {
  dbPath?: string | null;
  fetchFn?: CveFetchFn;
  embedFn?: CveEmbedFn;
}

export interface CveControllerContext {
  authSession?: ApiAuthSession | null;
  authMode?: ApiAuthMode;
  broadcastEvent?: (type: string, data: unknown) => void;
  cveDeps?: CveControllerDeps;
  [key: string]: unknown;
}

const VALID_SEVERITIES = new Set<string>([...cveDomain.CVE_SEVERITY_LEVELS, 'all']);
const VALID_SOURCES = new Set<string>(cveDomain.CVE_SOURCE_NAMES);
const activeMutations = new Set<string>();

function sanitizePublicError(raw: unknown): string {
  const msg = raw instanceof Error ? raw.message : String(raw || 'Unexpected error');
  return msg
    .replace(/\/(?:home|Users|root|tmp|var|etc|opt|srv)\/[^\s'"]+/gi, '<path>')
    .replace(/[A-Za-z]:\\[^\s'"]+/g, '<path>')
    .slice(0, 300);
}

function sanitizeSourceCheckpoint<T extends { last_error: string }>(src: T): T {
  return {
    ...src,
    last_error: src.last_error ? sanitizePublicError(src.last_error) : ''
  };
}

function sanitizeJob<T extends { error_summary: string; fallback_reason: string }>(job: T): T {
  return {
    ...job,
    error_summary: job.error_summary ? sanitizePublicError(job.error_summary) : '',
    fallback_reason: job.fallback_reason ? sanitizePublicError(job.fallback_reason) : ''
  };
}

function withCveConn<T>(ctx: CveControllerContext, fn: (conn: CveDbConnection) => T): T {
  const conn = dbFacade.getConnection(ctx.cveDeps?.dbPath ?? null, false);
  try {
    applyCveSchema(conn);
    return fn(conn as CveDbConnection);
  } finally {
    conn.close();
  }
}

async function withCveConnAsync<T>(ctx: CveControllerContext, fn: (conn: CveDbConnection) => Promise<T>): Promise<T> {
  const conn = dbFacade.getConnection(ctx.cveDeps?.dbPath ?? null, false);
  try {
    applyCveSchema(conn);
    return await fn(conn as CveDbConnection);
  } finally {
    conn.close();
  }
}

function lockKeyFor(ctx: CveControllerContext): string {
  return ctx.cveDeps?.dbPath || '__default_cve_db__';
}

function parseBoolParam(val: string | null): boolean {
  if (!val) return false;
  const norm = val.trim().toLowerCase();
  return norm === '1' || norm === 'true' || norm === 'yes';
}

function parseBoundedInt(val: string | null, fallback: number, min: number, max: number): number {
  if (!val) return fallback;
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function broadcastCveUpdate(ctx: CveControllerContext, action: string, detail?: Record<string, unknown>): void {
  if (typeof ctx.broadcastEvent !== 'function') return;
  ctx.broadcastEvent('cve_updated', {
    action,
    ...detail,
    timestamp: new Date().toISOString()
  });
}

function handleGetStatus(res: ServerResponse, ctx: CveControllerContext): boolean {
  const status = withCveConn(ctx, (conn) => cveDomain.getCveDatasetStatusService(conn));
  const payload: CveStatusApiResponse = {
    ok: true,
    ...status,
    sources: status.sources.map(sanitizeSourceCheckpoint)
  };
  return sendJson(res, 200, payload);
}

async function handleGetSearch(res: ServerResponse, ctx: CveControllerContext, parsedUrl: URL): Promise<boolean> {
  const sp = parsedUrl.searchParams;
  const query = (sp.get('q') || sp.get('query') || '').trim();
  const rawSev = (sp.get('severity') || '').trim().toLowerCase();
  if (rawSev && !VALID_SEVERITIES.has(rawSev)) {
    return sendJson(res, 400, {
      ok: false,
      error: `Invalid severity filter "${rawSev}".`
    });
  }
  const limit = parseBoundedInt(sp.get('limit'), 25, 1, 100);
  const offset = parseBoundedInt(sp.get('offset'), 0, 0, 10000);
  const enableVector = parseBoolParam(sp.get('semantic')) || sp.get('mode') === 'hybrid';
  const result = await withCveConnAsync(ctx, (conn) =>
    cveDomain.searchCveHybrid(
      conn,
      query,
      {
        severity: rawSev ? (rawSev as CveSeverity | 'all') : undefined,
        year: sp.get('year')?.trim() || undefined,
        vendor: sp.get('vendor')?.trim() || undefined,
        product: sp.get('product')?.trim() || undefined,
        ecosystem: sp.get('ecosystem')?.trim() || undefined,
        kevOnly: parseBoolParam(sp.get('kev') || sp.get('kev_only')),
        limit,
        offset
      },
      {
        enableVector,
        embedFn: ctx.cveDeps?.embedFn
      }
    )
  );
  const payload: CveSearchApiResponse = {
    ok: true,
    ...result,
    limit,
    offset
  };
  return sendJson(res, 200, payload);
}

async function handleGetIndexerStatus(res: ServerResponse, ctx: CveControllerContext, parsedUrl: URL): Promise<boolean> {
  const probeRuntime = parseBoolParam(parsedUrl.searchParams.get('probe'));
  const data = await withCveConnAsync(ctx, async (conn) => {
    const doctor = await cveDomain.getCveIndexerDiagnostics(conn, {
      probeRuntime,
      embedFn: ctx.cveDeps?.embedFn
    });
    const status = cveDomain.getCveDatasetStatusService(conn);
    const recentJobs = cveDomain.listIndexerJobs(conn, 15);
    return { doctor, status, recentJobs };
  });
  const failedJobs = data.recentJobs.filter((j) => j.status === 'failed' || j.status === 'partial');
  const payload: CveIndexerStatusApiResponse = {
    ...data.doctor,
    ok: true,
    fallback_reason: data.doctor.fallback_reason ? sanitizePublicError(data.doctor.fallback_reason) : '',
    failed_jobs: failedJobs.map(sanitizeJob),
    recent_jobs: data.recentJobs.map(sanitizeJob),
    sources: data.status.sources.map(sanitizeSourceCheckpoint),
    warnings: data.status.warnings
  };
  return sendJson(res, 200, payload);
}

function handleGetDetail(res: ServerResponse, ctx: CveControllerContext, rawId: string): boolean {
  let decoded = '';
  try {
    decoded = decodeURIComponent(rawId).trim();
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Malformed CVE identifier encoding.' });
  }
  if (!decoded || decoded.length > 64 || !/^[A-Za-z0-9._-]+$/.test(decoded)) {
    return sendJson(res, 400, { ok: false, error: 'Invalid CVE identifier format.' });
  }
  const resLookup = withCveConn(ctx, (conn) => cveDomain.lookupCve(conn, decoded));
  const payload: CveDetailApiResponse = {
    ok: resLookup.found,
    found: resLookup.found,
    query: resLookup.query,
    record: resLookup.record,
    warnings: resLookup.warnings
  };
  return sendJson(res, resLookup.found ? 200 : 404, payload);
}

async function runGuardedMutation(
  res: ServerResponse,
  ctx: CveControllerContext,
  action: 'sync' | 'rebuild' | 'retry',
  runner: (conn: CveDbConnection) => Promise<CveIndexerActionApiResponse>
): Promise<boolean> {
  const key = lockKeyFor(ctx);
  if (activeMutations.has(key)) {
    return sendJson(res, 409, {
      ok: false,
      action,
      error: 'A CVE sync or indexer job is already running. Wait for it to finish before starting another.'
    });
  }
  const dbBusy = withCveConn(ctx, (conn) => cveDomain.hasActiveIndexerJob(conn));
  if (dbBusy) {
    return sendJson(res, 409, {
      ok: false,
      action,
      error: 'An active CVE indexer job is already recorded in SQLite (`status = running`).'
    });
  }

  activeMutations.add(key);
  try {
    const payload = await withCveConnAsync(ctx, runner);
    broadcastCveUpdate(ctx, action, { ok: payload.ok, status: payload.status });
    return sendJson(res, payload.ok ? 200 : 500, payload);
  } finally {
    activeMutations.delete(key);
  }
}

async function handlePostSync(req: IncomingMessage, res: ServerResponse, ctx: CveControllerContext): Promise<boolean> {
  const body = (await parseBody(req)) as Record<string, unknown>;
  let sources: CveSourceName[] | undefined;
  if (Array.isArray(body.sources) && body.sources.length > 0) {
    const cleaned = body.sources.map((s) => String(s).trim().toLowerCase()).filter(Boolean);
    const invalid = cleaned.filter((s) => !VALID_SOURCES.has(s));
    if (invalid.length > 0) {
      return sendJson(res, 400, { ok: false, action: 'sync', error: `Invalid CVE source(s): ${invalid.join(', ')}` });
    }
    sources = cleaned as CveSourceName[];
  } else if (typeof body.source === 'string' && body.source.trim() && body.source.trim().toLowerCase() !== 'all') {
    const cleaned = body.source.trim().toLowerCase();
    if (!VALID_SOURCES.has(cleaned)) {
      return sendJson(res, 400, { ok: false, action: 'sync', error: `Invalid CVE source "${cleaned}".` });
    }
    sources = [cleaned as CveSourceName];
  }
  const maxPages = typeof body.max_pages === 'number' && Number.isFinite(body.max_pages)
    ? Math.max(1, Math.min(200, Math.floor(body.max_pages)))
    : undefined;

  return runGuardedMutation(res, ctx, 'sync', async (conn) => {
    const result = await cveDomain.syncCveSources(conn, {
      sources,
      maxPages,
      fetchFn: ctx.cveDeps?.fetchFn
    });
    return {
      ok: result.ok,
      action: 'sync',
      status: result.ok ? 'completed' : 'partial',
      total_ingested: result.totalIngested,
      skipped_malformed: result.totalSkippedMalformed,
      sources: result.sources.map((s) => ({
        source: s.source as CveSourceKind,
        ok: s.ok,
        is_complete: s.isComplete,
        ingested: s.ingested,
        skipped_malformed: s.skippedMalformed,
        pages_fetched: s.pagesFetched,
        ...(s.error ? { error: sanitizePublicError(s.error) } : {})
      }))
    };
  });
}

function formatIndexerJobActionResponse(
  action: 'rebuild' | 'retry',
  result: Awaited<ReturnType<typeof cveDomain.rebuildCveIndex>>,
  includeFtsRebuilt = false
): CveIndexerActionApiResponse {
  return {
    ok: result.ok,
    action,
    job_id: result.jobId,
    status: result.status,
    processed: result.processedCount,
    failed: result.failedCount,
    skipped: result.skippedCount,
    ...(includeFtsRebuilt ? { fts_rebuilt: result.ftsRebuilt } : {}),
    provider_selected: result.providerSelected,
    fallback_reason: result.fallbackReason ? sanitizePublicError(result.fallbackReason) : '',
    ...(result.errorSummary ? { error: sanitizePublicError(result.errorSummary) } : {})
  };
}

async function handlePostRebuild(req: IncomingMessage, res: ServerResponse, ctx: CveControllerContext): Promise<boolean> {
  const body = (await parseBody(req)) as Record<string, unknown>;
  const rebuildVectors = Boolean(body.vectors ?? body.rebuild_vectors);
  const rawLevel = typeof body.level === 'string' ? body.level.trim().toLowerCase() : 'all';
  if (rawLevel && !VALID_SEVERITIES.has(rawLevel)) {
    return sendJson(res, 400, { ok: false, action: 'rebuild', error: `Invalid level "${rawLevel}".` });
  }
  return runGuardedMutation(res, ctx, 'rebuild', async (conn) => {
    const result = await cveDomain.rebuildCveIndex(conn, {
      skipVectors: !rebuildVectors,
      levelFilter: (rawLevel || 'all') as CveSeverityLevel | 'all',
      embedFn: ctx.cveDeps?.embedFn
    });
    return formatIndexerJobActionResponse('rebuild', result, true);
  });
}

async function handlePostRetry(req: IncomingMessage, res: ServerResponse, ctx: CveControllerContext): Promise<boolean> {
  const body = (await parseBody(req)) as Record<string, unknown>;
  const jobId = typeof body.job_id === 'string' && body.job_id.trim() ? body.job_id.trim() : undefined;
  return runGuardedMutation(res, ctx, 'retry', async (conn) => {
    const result = await cveDomain.retryCveIndex(conn, {
      jobId,
      embedFn: ctx.cveDeps?.embedFn
    });
    return formatIndexerJobActionResponse('retry', result, false);
  });
}

/** Route handler for `/api/v1/cve/*` endpoints. */
export async function handleCveRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: CveControllerContext,
  parsedUrl: URL,
  pathname: string,
  method: string
): Promise<boolean> {
  if (!pathname.startsWith('/api/v1/cve')) return false;

  try {
    if (pathname === '/api/v1/cve/status' && method === 'GET') {
      return handleGetStatus(res, ctx);
    }
    if (pathname === '/api/v1/cve/search' && method === 'GET') {
      return await handleGetSearch(res, ctx, parsedUrl);
    }
    if (pathname === '/api/v1/cve/indexer/status' && method === 'GET') {
      return await handleGetIndexerStatus(res, ctx, parsedUrl);
    }
    if (pathname === '/api/v1/cve/indexer/sync' && method === 'POST') {
      return await handlePostSync(req, res, ctx);
    }
    if (pathname === '/api/v1/cve/indexer/rebuild' && method === 'POST') {
      return await handlePostRebuild(req, res, ctx);
    }
    if (pathname === '/api/v1/cve/indexer/retry' && method === 'POST') {
      return await handlePostRetry(req, res, ctx);
    }

    const detailMatch = /^\/api\/v1\/cve\/([^/]+)$/.exec(pathname);
    if (detailMatch && method === 'GET') {
      return handleGetDetail(res, ctx, detailMatch[1]);
    }
    return false;
  } catch (err) {
    if (err instanceof BodyParseError) {
      return sendJson(res, err.statusCode, { ok: false, error: err.message });
    }
    return sendSafeError(res, err, 'cve_controller');
  }
}
