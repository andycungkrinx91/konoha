'use strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
const { swallow } = require('@konoha/kernel');

/**
 * 3D Asset Refine (fork) Controller for the Yamanaka Generative 3D Subsystem.
 *
 * POST /api/v1/3d/assets/:assetId/refine forks a brand-new job + asset from an existing
 * asset using a user edit prompt. The parent's spec, photos and promoted files are read
 * only: the child job carries the parent lineage and runs the graph from validate_pre,
 * skipping object_brief and synthesize_dsl.
 *
 * Failure contract: an empty instruction is a 4xx, and an instruction that cannot be
 * expressed on the parent spec fails the child job with an explicit error code before any
 * synthesis happens. Nothing is ever "recorded and ignored".
 */

const crypto = require('crypto');
const {
  sendSafeError,
  sendJson,
  parseBody
} = require('./common');
const { dbFacade: { getConnection } } = require('@konoha/kernel');
const { requireHostModule } = require('../../../host_bridges.js');
const { getJobById, getAssetById } = requireHostModule('mcp/three_asset/db_3d_schema');
const { resolveQualityLevel, expandLevelOptions, LEVEL_ORDER } = requireHostModule('mcp/three_asset/quality_levels');
const { runYamanaka3DGraph } = requireHostModule('workflow/yamanaka/graph');
const { validateRefineParent, resolveParentSpec, applyRefineIntent } = requireHostModule('workflow/yamanaka/refine_stage');

const REFINE_ROUTE_PATTERN = /^\/api\/v1\/3d\/assets\/([^/]+)\/refine\/?$/;
const MAX_INSTRUCTION_LENGTH = 500;

/** A parent job or asset row as read from the 3D tables; only the fields this controller uses. */
interface RefineRow {
  job_id?: string;
  asset_id?: string;
  prompt?: string;
  domain_archetype?: string;
  profile?: string;
  requested_compute_mode?: string;
  requested_gpu_backend?: string | null;
  [key: string]: unknown;
}

interface RefineRoutingContext {
  routeArgs: string[];
}

interface RefineForkContext {
  nonce: string;
  parentJob: RefineRow;
  parentAsset: RefineRow;
  instruction: string;
  body: Record<string, unknown>;
  levelOptions: { quality_preset?: string; target_polycount?: number };
}

const activeRefineStreams = new Map<string, Set<ServerResponse>>();

function _registerRefineClient(jobId: string, res: ServerResponse): void {
  if (!activeRefineStreams.has(jobId)) activeRefineStreams.set(jobId, new Set());
  activeRefineStreams.get(jobId)!.add(res);
  res.on('close', () => {
    const clients = activeRefineStreams.get(jobId);
    if (!clients) return;
    clients.delete(res);
    if (clients.size === 0) activeRefineStreams.delete(jobId);
  });
}

function _broadcastRefineEvent(jobId: string, eventData: Record<string, unknown>): void {
  const clients = activeRefineStreams.get(jobId);
  if (!clients || clients.size === 0) return;
  const payload = `data: ${JSON.stringify(eventData)}\n\n`;
  for (const client of clients) {
    try {
      client.write(payload);
    } catch { /* intentional best-effort fallback: response already committed */ }
  }
}

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch (_) {
    return null;
  }
}

/**
 * Resolves the parent asset + job and validates that a fork is possible. Returns either
 * `{ statusCode, body }` for an HTTP rejection or `{ asset, job }` for a valid parent.
 */
type RefineParentResult =
  | { ok: false; statusCode: number; body: Record<string, unknown> }
  | { ok: true; asset: RefineRow; job: RefineRow };

function loadRefineParent(conn: unknown, assetId: string): RefineParentResult {
  const asset = getAssetById(conn, assetId);
  const job = asset ? getJobById(conn, asset.job_id) : null;
  const parentError = validateRefineParent(job, asset, assetId);
  if (parentError) {
    const statusCode = parentError.error_code === 'PARENT_ASSET_NOT_FOUND' ? 404 : 409;
    return { ok: false, statusCode, body: { success: false, error: parentError.error, error_code: parentError.error_code } };
  }
  return { ok: true, asset, job };
}

/** Validates the instruction against the parent spec without synthesizing anything. */
type RefinePreflightResult =
  | { ok: false; statusCode: number; body: Record<string, unknown> }
  | { ok: true; parentSpec: unknown; intent: { targets: unknown; tokens: unknown; scaleFactor: unknown } };

function preflightRefineInstruction(parentJob: RefineRow, parentAsset: RefineRow, instruction: string): RefinePreflightResult {
  const { spec } = resolveParentSpec(parentJob, parentAsset);
  if (!spec) {
    return {
      ok: false,
      statusCode: 409,
      body: {
        success: false,
        error_code: 'PARENT_SPEC_MISSING',
        error: `Parent job '${parentJob.job_id}' has no persisted scene spec to refine`
      }
    };
  }
  const applied = applyRefineIntent(instruction, spec);
  if (applied.error_code) {
    return {
      ok: false,
      statusCode: 422,
      body: { success: false, error_code: applied.error_code, error: applied.error }
    };
  }
  return { ok: true, parentSpec: spec, intent: applied.intent };
}

type RefineLevelResult =
  | { error: string; allowed: string[] }
  | { levelOptions: { quality_preset?: string; target_polycount?: number } };

function _resolveLevelOptions(body: Record<string, unknown>): RefineLevelResult {
  const quality = resolveQualityLevel(body.quality_preset);
  if (body.quality_preset !== undefined && body.quality_preset !== null && body.quality_preset !== ''
    && !quality.known) {
    return { error: `Unknown quality_preset "${body.quality_preset}"`, allowed: [...LEVEL_ORDER] };
  }
  return { levelOptions: expandLevelOptions(quality.id, { target_polycount: body.target_polycount }) };
}

function _dispatchRefineFork(jobId: string, ctx: RefineForkContext): void {
  const { nonce, parentJob, parentAsset, instruction, body, levelOptions } = ctx;
  setImmediate(async () => {
    try {
      _broadcastRefineEvent(jobId, {
        event: 'refine_started',
        job_id: jobId,
        parent_job_id: parentJob.job_id,
        parent_asset_id: parentAsset.asset_id,
        timestamp: new Date().toISOString()
      });
      const graphResult = await runYamanaka3DGraph(
        {
          job_id: jobId,
          nonce,
          refine_mode: true,
          parent_job_id: parentJob.job_id,
          parent_asset_id: parentAsset.asset_id,
          refine_instruction: instruction,
          parent_job: parentJob,
          parent_asset: parentAsset,
          prompt: parentJob.prompt || '',
          archetype: parentJob.domain_archetype || 'auto',
          profile: parentJob.profile || 'production_pbr',
          quality_preset: levelOptions.quality_preset,
          requested_compute_mode: body.requested_compute_mode || parentJob.requested_compute_mode || 'auto',
          requested_gpu_backend: body.requested_gpu_backend || parentJob.requested_gpu_backend || null,
          target_polycount: levelOptions.target_polycount,
          model: body.model || null
        },
        { configurable: { onAction: (action: Record<string, unknown>) => _broadcastRefineEvent(jobId, action) } }
      );
      _broadcastRefineEvent(jobId, {
        event: 'refine_completed',
        job_id: jobId,
        asset_id: graphResult.asset_id,
        parent_asset_id: parentAsset.asset_id,
        status: graphResult.status,
        refine_diff: graphResult.refine_diff,
        timestamp: new Date().toISOString()
      });
    } catch (err) {
      swallow(err, 'model3d_refine#streamFailure', { fatal: true });
      _broadcastRefineEvent(jobId, {
        event: 'refine_failed',
        job_id: jobId,
        error_code: (err as { code?: string } | null)?.code || 'REFINE_FAILED',
        // The stream reaches the browser; the raw message can carry a path.
        error: 'Refinement failed',
        timestamp: new Date().toISOString()
      });
    }
  });
}

async function handleRefineAsset(req: IncomingMessage, res: ServerResponse, ctx: RefineRoutingContext): Promise<boolean> {
  const [assetId] = ctx.routeArgs;
  try {
    const body = await parseBody(req, res);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.writableEnded ? true : sendJson(res, 400, { success: false, error: 'JSON object body is required' });
    }

    const instruction = typeof body.instruction === 'string' ? body.instruction.trim() : '';
    if (!instruction) {
      return sendJson(res, 400, { success: false, error_code: 'REFINE_INSTRUCTION_REQUIRED', error: 'instruction is required' });
    }
    if (instruction.length > MAX_INSTRUCTION_LENGTH) {
      return sendJson(res, 400, {
        success: false,
        error_code: 'REFINE_INSTRUCTION_TOO_LONG',
        error: `instruction must be ${MAX_INSTRUCTION_LENGTH} characters or fewer`
      });
    }

    const level = _resolveLevelOptions(body);
    if ('error' in level) {
      return sendJson(res, 400, { success: false, error: level.error, allowed_quality_levels: level.allowed });
    }

    if (!assetId) {
      return sendJson(res, 400, { success: false, error_code: 'REFINE_ASSET_ID_REQUIRED', error: 'assetId is required' });
    }
    const conn = getConnection();
    let parent: ReturnType<typeof loadRefineParent>;
    try {
      parent = loadRefineParent(conn, assetId);
    } finally {
      conn.close();
    }
    if (!parent.ok) return sendJson(res, parent.statusCode, parent.body);

    const preflight = preflightRefineInstruction(parent.job, parent.asset, instruction);
    if (!preflight.ok) return sendJson(res, preflight.statusCode, preflight.body);

    const jobId = `job_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const nonce = crypto.randomBytes(8).toString('hex');
    sendJson(res, 202, {
      success: true,
      job_id: jobId,
      nonce,
      status: 'pending',
      parent_job_id: parent.job.job_id,
      parent_asset_id: parent.asset.asset_id,
      refine_instruction: instruction,
      refine_plan: {
        targets: preflight.intent.targets,
        tokens: preflight.intent.tokens,
        scale_factor: preflight.intent.scaleFactor,
        skipped_stages: ['object_brief', 'synthesize_dsl']
      },
      stream_url: `/api/v1/3d/generate/${jobId}/stream`,
      live_glb_url: `/api/v1/3d/staging/${jobId}/live.glb`,
      live_png_url: `/api/v1/3d/staging/${jobId}/live.png`
    });

    _dispatchRefineFork(jobId, {
      nonce,
      parentJob: parent.job,
      parentAsset: parent.asset,
      instruction,
      body,
      levelOptions: level.levelOptions
    });
    return true;
  } catch (err) {
    return sendSafeError(res, err, 'model3d_refine_controller#fail');
  }
}

/** GET /api/v1/3d/assets/:assetId/refine/stream — fork progress for a refine job. */
function handleRefineStream(_req: IncomingMessage, res: ServerResponse, ctx: RefineRoutingContext): boolean {
  const [, jobId] = ctx.routeArgs;
  const conn = getConnection();
  let job: unknown;
  try {
    job = getJobById(conn, jobId);
  } finally {
    conn.close();
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write(`data: ${JSON.stringify({ event: 'connected', job_id: jobId, job })}\n\n`);
  _registerRefineClient(jobId, res);
  return true;
}

async function routeRefineForkRequests(req: IncomingMessage, res: ServerResponse, _ctx: unknown, ...routeArgs: [string, string]): Promise<boolean> {
  const [pathname, method] = routeArgs;
  if (!pathname || !pathname.startsWith('/api/v1/3d/assets/')) return false;

  const streamMatch = String(pathname).match(/^\/api\/v1\/3d\/assets\/([^/]+)\/refine\/stream\/?$/);
  if (streamMatch) {
    if (method !== 'GET') {
      return sendJson(res, 405, { success: false, error_code: 'METHOD_NOT_ALLOWED', error: 'Use GET to stream a refine job' });
    }
    const decodedAssetId = safeDecode(streamMatch[1]);
    if (decodedAssetId === null) {
      return sendJson(res, 400, { success: false, error_code: 'INVALID_ASSET_ID', error: 'Malformed URL encoding in assetId' });
    }
    return handleRefineStream(req, res, { routeArgs: [decodedAssetId] });
  }

  const refineMatch = String(pathname).match(REFINE_ROUTE_PATTERN);
  if (!refineMatch) return false;
  if (method !== 'POST') {
    return sendJson(res, 405, { success: false, error_code: 'METHOD_NOT_ALLOWED', error: 'Use POST to refine an asset' });
  }
  const assetId = safeDecode(refineMatch[1]);
  if (assetId === null) {
    return sendJson(res, 400, { success: false, error_code: 'INVALID_ASSET_ID', error: 'Malformed URL encoding in assetId' });
  }
  return handleRefineAsset(req, res, { routeArgs: [assetId] });
}

export { routeRefineForkRequests, loadRefineParent, preflightRefineInstruction };
