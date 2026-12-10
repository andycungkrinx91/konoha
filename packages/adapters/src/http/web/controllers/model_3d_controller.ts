'use strict';

/**
 * src/web/controllers/model_3d_controller.ts — Yamanaka generative 3D routes.
 *
 * Ports src/web/controllers/model_3d_controller.js: toolchain setup, hardware
 * detection, model/quality catalogs, image upload, async 3D generation jobs
 * with SSE streaming, and asset/telemetry queries under /api/v1/3d.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import type { IncomingMessage, ServerResponse } from 'http';
import { getConnection, gpuTelemetry } from '@konoha/kernel';
import { requireHostModule } from '../../../host_bridges.js';
const common = require('./common');
const model3dIntake = require('./model3d_image_intake');
const model3dAssets = require('./model3d_assets');

const { getGpuTelemetry } = gpuTelemetry;
const db3dSchema = requireHostModule<any>('mcp/three_asset/db_3d_schema');
const computeSelector = requireHostModule<any>('mcp/three_asset/compute_selector');
const specSchema = requireHostModule<any>('mcp/three_asset/spec_schema');
const styleProfile = requireHostModule<any>('mcp/three_asset/style_profile');
const qualityLevels = requireHostModule<any>('mcp/three_asset/quality_levels');
const formaEngine = requireHostModule<any>('mcp/three_asset/forma_engine');
const formaInstaller = requireHostModule<any>('forma_installer');
const doctor3d = requireHostModule<any>('doctor_3d');
const modelRouter = requireHostModule<any>('mcp/three_asset/model_router');
const storageManager = requireHostModule<any>('mcp/three_asset/storage_manager');
const outputSize = requireHostModule<any>('mcp/three_asset/output_size');
const imageRelief = requireHostModule<any>('mcp/three_asset/image_relief');
const rasterDecoder = requireHostModule<any>('mcp/three_asset/raster_decoder');
const yamanakaGraph = requireHostModule<any>('workflow/yamanaka/graph');

const { sendSafeError, sendJson, parseBody } = common;
const {
  getJobById,
  getAssetById,
  get3DTokenTelemetry
} = db3dSchema;
const {
  COMPUTE_MODES,
  detectComputeHardware,
  normalizeGpuBackend,
  resolveStageCompute
} = computeSelector;
const { ARCHETYPES } = specSchema;
const { GENERATION_PROFILES, QUALITY_PRESETS } = styleProfile;
const {
  LEVEL_ORDER,
  listQualityLevels,
  resolveQualityLevel,
  expandLevelOptions
} = qualityLevels;
const { getFormaStatus } = formaEngine;
const { ensureFormaInstalled } = formaInstaller;
const { get3DStatus } = doctor3d;
const {
  discoverAll3DModels
} = modelRouter;
const { runYamanaka3DGraph } = yamanakaGraph;
const { getOutputRoot } = storageManager;
const {
  ORIENTATIONS,
  ASPECT_PRESETS,
  LONG_EDGE_PRESETS,
  resolveOutputSize,
  clampOutputSizeForVram,
  withWarningSuffix
} = outputSize;
const { parsePngPixels } = imageRelief;
const { decodeRasterToPixels } = rasterDecoder;
const { parseBody: parseJsonBody, sendJson: sendJsonResponse } = common;
const {
  IMAGE_UPLOAD_MAX_BYTES,
  normalizeOutputSizeInput,
  downsampleRgba,
  encodeRgbaPng,
  sniffImage
} = model3dIntake;
const { handleDownloadAssetFile, handleLiveStagingGlb, handleLiveStagingPng } = model3dAssets;

type AnyRec = Record<string, unknown>;

interface GenJobCtx {
  nonce: string;
  prompt: string;
  body: AnyRec;
  levelOptions: { quality_preset: string; target_polycount: number };
  clampedOutputSize: AnyRec;
  gpuVramTotalBytes: number;
}

const activeJobEmitters = new Map<string, Set<ServerResponse>>();

function _registerJobClient(jobId: string, res: ServerResponse): void {
  if (!activeJobEmitters.has(jobId)) {
    activeJobEmitters.set(jobId, new Set());
  }
  activeJobEmitters.get(jobId)!.add(res);

  res.on('close', () => {
    const clients = activeJobEmitters.get(jobId);
    if (clients) {
      clients.delete(res);
      if (clients.size === 0) {
        activeJobEmitters.delete(jobId);
      }
    }
  });
}

function _broadcastJobEvent(jobId: string, eventData: AnyRec): void {
  const clients = activeJobEmitters.get(jobId);
  if (!clients || clients.size === 0) return;

  const payload = `data: ${JSON.stringify(eventData)}\n\n`;
  for (const client of clients) {
    try {
      client.write(payload);
    } catch { /* intentional best-effort fallback: response already committed */ }
  }
}

function _buildFormaToolchainSummary(): AnyRec {
  const forma = getFormaStatus();
  const status3d = get3DStatus();
  return {
    engine: 'forma_3d_headless',
    blender_removed: true,
    ready: Boolean(forma?.available || (status3d?.threeVer && status3d?.manifoldVer)),
    components: {
      forma_3d: forma,
      three: { installed: Boolean(status3d?.threeVer), version: status3d?.threeVer || null, ready_state: status3d?.threeVer ? `Ready (${status3d.threeVer})` : 'Missing' },
      manifold_3d: { installed: Boolean(status3d?.manifoldVer), version: status3d?.manifoldVer || null, ready_state: status3d?.manifoldVer ? `Ready (${status3d.manifoldVer})` : 'Missing' }
    }
  };
}

async function _handleGetSetupStatus(res: ServerResponse): Promise<unknown> {
  try {
    const conn = getConnection();
    try {
      const hardware = detectComputeHardware();
      const toolchain = _buildFormaToolchainSummary();
      const telemetry = get3DTokenTelemetry(conn, 'all');

      return sendJson(res, 200, {
        success: true,
        engine: 'forma_3d_headless',
        blender_removed: true,
        hardware,
        toolchain,
        live_session: { running: false, removed: true, mode: 'forma_3d_headless' },
        telemetry
      });
    } finally {
      conn.close();
    }
  } catch (err) {
    return sendSafeError(res, err, 'model3d#fail');
  }
}

async function _handleInstallTools(_req: IncomingMessage, res: ServerResponse): Promise<unknown> {
  try {
    const logs: string[] = ['Checking headless Forma 3D (forma-3d / forma-mcp) managed toolchain...'];
    const installRes = (await ensureFormaInstalled()) as AnyRec;
    logs.push(`Forma 3D installer result: ${String(installRes.mode || 'checked')} (${String(installRes.reason || 'ok')})`);
    const updatedStatus = _buildFormaToolchainSummary();
    const errors = installRes.ok ? [] : [String(installRes.error || installRes.reason || 'Forma 3D install warning')];

    return sendJson(res, 200, {
      success: Boolean(installRes.ok || updatedStatus.ready),
      engine: 'forma_3d_headless',
      components: updatedStatus.components,
      updated_status: updatedStatus,
      errors,
      logs
    });
  } catch (err) {
    return sendSafeError(res, err, 'model3d#fail');
  }
}

async function _handleGetModels(res: ServerResponse): Promise<unknown> {
  try {
    const modelsCatalog = (await discoverAll3DModels()) as AnyRec;
    const gpuTelemetry = getGpuTelemetry();
    const catalogModels = (modelsCatalog.models as AnyRec[] | undefined) || [];
    return sendJson(res, 200, {
      success: true,
      client_default_model: modelsCatalog.client_default_model || (catalogModels[0] ? (catalogModels[0] as AnyRec).id : null) || null,
      preferred_models: modelsCatalog.preferred_models || [],
      catalogs: {
        archetypes: [...(ARCHETYPES as readonly string[])],
        profiles: Object.keys(GENERATION_PROFILES || {}),
        quality_presets: Object.keys(QUALITY_PRESETS || {}),
        quality_levels: listQualityLevels(),
        compute_modes: [...COMPUTE_MODES]
      },
      output_size_presets: {
        orientations: [...ORIENTATIONS],
        aspects: Object.keys(ASPECT_PRESETS),
        long_edges: [...LONG_EDGE_PRESETS]
      },
      gpu_vram_total_bytes: (gpuTelemetry as AnyRec | null)?.vram_total_bytes || null,
      ...modelsCatalog
    });
  } catch (err) {
    return sendSafeError(res, err, 'model3d#fail');
  }
}

function _inputsDir(): string {
  const dir = path.join(getOutputRoot(), 'inputs');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Accept a reference image for image-to-3D generation. The payload is validated
 * by magic bytes rather than the declared MIME type, stored under the 3D output
 * inputs directory, and the returned path is what /generate expects.
 */
async function _resizeNonPngBuffer(buf: Buffer, ext: string, maxTargetEdge: number): Promise<{ finalBuf: Buffer; finalExt: string }> {
  const tempPath = path.join(_inputsDir(), `temp_${Date.now()}_${Math.random().toString(16).slice(2)}.${ext}`);
  try {
    fs.writeFileSync(tempPath, buf);
    const decoded = await decodeRasterToPixels(tempPath);
    if (decoded && (decoded.width > maxTargetEdge || decoded.height > maxTargetEdge)) {
      const down = downsampleRgba(decoded.rgba, decoded.width, decoded.height, maxTargetEdge);
      return { finalBuf: encodeRgbaPng(down.width, down.height, down.rgba), finalExt: 'png' };
    }
  } finally {
    if (fs.existsSync(tempPath)) {
      try { fs.unlinkSync(tempPath); } catch (_) { /* best-effort temp cleanup */ }
    }
  }
  return { finalBuf: buf, finalExt: ext };
}

async function _resizeUploadedImageBuffer(buf: Buffer, ext: string, maxTargetEdge: number): Promise<{ finalBuf: Buffer; finalExt: string }> {
  if (!maxTargetEdge || maxTargetEdge <= 0) return { finalBuf: buf, finalExt: ext };
  try {
    if (ext === 'png') {
      const png = parsePngPixels(buf);
      if (png && (png.width > maxTargetEdge || png.height > maxTargetEdge)) {
        const down = downsampleRgba(png.data, png.width, png.height, maxTargetEdge);
        return { finalBuf: encodeRgbaPng(down.width, down.height, down.rgba), finalExt: ext };
      }
      return { finalBuf: buf, finalExt: ext };
    }
    return await _resizeNonPngBuffer(buf, ext, maxTargetEdge);
  } catch (_) {
    return { finalBuf: buf, finalExt: ext };
  }
}

function _parsePageParams(parsedUrl: URL): { limit: number; offset: number } {
  const rawLimit = parseInt(parsedUrl.searchParams.get('limit') || '50', 10);
  const rawOffset = parseInt(parsedUrl.searchParams.get('offset') || '0', 10);
  return {
    limit: Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 500) : 50,
    offset: Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : 0
  };
}

function _safeDecodeSeg(raw: string, res: ServerResponse): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    sendJson(res, 400, { success: false, error: 'Malformed URL encoding' });
    return null;
  }
}

async function _handleUploadImage(req: IncomingMessage & { _res?: ServerResponse | null }, res: ServerResponse): Promise<unknown> {
  try {
    const body = await parseJsonBody(req, res, IMAGE_UPLOAD_MAX_BYTES * 2);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.writableEnded ? true : sendJsonResponse(res, 400, { success: false, error: 'JSON object body is required' });
    }
    const { data_base64: dataBase64, filename, output_size: rawOutputSize } = body as AnyRec;
    if (!dataBase64 || typeof dataBase64 !== 'string') {
      return sendJsonResponse(res, 400, { success: false, error: 'data_base64 is required' });
    }
    const cleaned = dataBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
    let buf: Buffer;
    try {
      buf = Buffer.from(cleaned, 'base64');
    } catch (_) {
      return sendJsonResponse(res, 400, { success: false, error: 'data_base64 is not valid base64' });
    }
    if (!buf || buf.length === 0) {
      return sendJsonResponse(res, 400, { success: false, error: 'decoded image is empty' });
    }
    if (buf.length > IMAGE_UPLOAD_MAX_BYTES) {
      return sendJsonResponse(res, 413, {
        success: false,
        error: `image exceeds ${Math.round(IMAGE_UPLOAD_MAX_BYTES / (1024 * 1024))} MB limit`,
        size_bytes: buf.length
      });
    }
    const ext = sniffImage(buf);
    if (!ext) {
      return sendJsonResponse(res, 415, {
        success: false,
        error: 'unsupported image format: expected PNG, JPEG, or WebP'
      });
    }

    const resolvedSize = resolveOutputSize(normalizeOutputSizeInput(rawOutputSize) as Record<string, unknown>);
    const maxTargetEdge = Math.max(Number(resolvedSize.width), Number(resolvedSize.height));
    const { finalBuf, finalExt } = await _resizeUploadedImageBuffer(buf, ext as string, maxTargetEdge);

    const safeStem = String(filename || 'reference')
      .replace(/\.[^.]*$/, '')
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 48) || 'reference';
    const storedName = `${safeStem}_${Date.now()}_${Math.random().toString(16).slice(2, 8)}.${finalExt}`;
    const destPath = path.join(_inputsDir(), storedName);
    fs.writeFileSync(destPath, finalBuf);
    return sendJsonResponse(res, 200, {
      success: true,
      image_path: destPath,
      format: finalExt,
      size_bytes: finalBuf.length,
      filename: storedName
    });
  } catch (err) {
    return sendSafeError(res, err, 'model_3d#fail', { success: false });
  }
}

function _validateUploadedImagePath(imagePath: unknown): string | null {
  if (!imagePath) return null;
  const inputsRoot = path.resolve(_inputsDir());
  const resolved = path.resolve(String(imagePath));
  const withinInputs = resolved === inputsRoot || resolved.startsWith(inputsRoot + path.sep);
  if (!withinInputs) {
    return 'image_path must reference a file previously uploaded via /api/v1/3d/upload-image';
  }
  if (!fs.existsSync(resolved)) {
    return 'image_path does not exist on disk';
  }
  return null;
}

function _dispatchAsyncGenerationJob(jobId: string, ctx: GenJobCtx): void {
  const { nonce, prompt, body, levelOptions, clampedOutputSize, gpuVramTotalBytes } = ctx;
  setImmediate(async () => {
    try {
      _broadcastJobEvent(jobId, {
        event: 'stage_started',
        job_id: jobId,
        stage: 'synthesizing_spec',
        timestamp: new Date().toISOString()
      });

      const graphResult = await runYamanaka3DGraph(
        {
          job_id: jobId,
          nonce,
          prompt,
          negative_prompt: body.negative_prompt,
          image_path: body.image_path,
          source_mode: body.image_path ? 'image_to_3d' : (body.source_mode || 'text_to_3d'),
          archetype: body.archetype || 'game-prop',
          profile: body.profile || 'production_pbr',
          quality_preset: levelOptions.quality_preset,
          requested_compute_mode: body.requested_compute_mode || 'auto',
          requested_gpu_backend: normalizeGpuBackend(body.preferred_backend ?? body.preferredBackend),
          target_polycount: levelOptions.target_polycount,
          texture_resolution: body.texture_resolution,
          output_size: clampedOutputSize,
          gpu_vram_total_bytes: gpuVramTotalBytes,
          enable_pbr: body.enable_pbr !== false,
          model: body.model || null,
          dsl: body.dsl || null
        },
        {
          configurable: {
            onAction: (action: object) => _broadcastJobEvent(jobId, action as AnyRec)
          }
        }
      );

      _broadcastJobEvent(jobId, {
        event: 'job_completed',
        job_id: jobId,
        asset_id: (graphResult as AnyRec).asset_id,
        status: (graphResult as AnyRec).status,
        geometry_engine: (graphResult as AnyRec).geometry_engine,
        refinement_backend: (graphResult as AnyRec).refinement_backend,
        triangle_count: (graphResult as AnyRec).triangle_count,
        vertex_count: (graphResult as AnyRec).vertex_count,
        mesh_count: (graphResult as AnyRec).mesh_count,
        part_names: Array.isArray(((graphResult as AnyRec).spec as AnyRec | undefined)?.nodes)
          ? (((graphResult as AnyRec).spec as AnyRec).nodes as Array<{ name?: string }>).map((n) => n?.name).filter(Boolean)
          : [],
        output_path: (graphResult as AnyRec).output_path,
        tokens: (graphResult as AnyRec).tokens,
        timestamp: new Date().toISOString()
      });
    } catch (genErr) {
      _broadcastJobEvent(jobId, {
        event: 'job_failed',
        job_id: jobId,
        error: (genErr as Error).message,
        timestamp: new Date().toISOString()
      });
    }
  });
}

async function _handleGenerate(req: IncomingMessage & { _res?: ServerResponse | null }, res: ServerResponse): Promise<unknown> {
  try {
    const body = (await parseBody(req, res)) ?? {};
    if (!body) return false;

    const prompt = body.prompt ? String(body.prompt).trim() : '';
    if (!prompt && !body.dsl && !body.image_path) {
      return sendJson(res, 400, {
        success: false,
        error: 'Either prompt, dsl, or image_path is required for 3D generation'
      });
    }

    const imagePathErr = _validateUploadedImagePath(body.image_path);
    if (imagePathErr) {
      return sendJson(res, 400, { success: false, error: imagePathErr });
    }

    const jobId = `job_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const nonce = crypto.randomBytes(8).toString('hex');
    const preferredBackend = normalizeGpuBackend(body.preferred_backend ?? body.preferredBackend);
    const compute = resolveStageCompute(
      String(body.requested_compute_mode || 'auto'),
      preferredBackend ? { preferredBackend } : {}
    );

    const gpuTelemetry = getGpuTelemetry();
    const gpuVramTotalBytes = ((gpuTelemetry as AnyRec | null)?.vram_total_bytes as number) || 0;
    const rawOutputSize = resolveOutputSize(normalizeOutputSizeInput(body.output_size) as Record<string, unknown>);
    const clampedOutputSize = clampOutputSizeForVram(rawOutputSize, {
      effectiveComputeMode: compute.effectiveMode,
      vramTotalBytes: gpuVramTotalBytes
    });
    const outputSizeWarning = withWarningSuffix(clampedOutputSize);

    const quality = resolveQualityLevel(body.quality_preset);
    if (body.quality_preset !== undefined && body.quality_preset !== null && body.quality_preset !== '' && !quality.known) {
      return sendJson(res, 400, {
        success: false,
        error: `Unknown quality_preset "${body.quality_preset}"`,
        allowed_quality_levels: [...LEVEL_ORDER]
      });
    }
    const levelOptions = expandLevelOptions(quality.id, {
      target_polycount: body.target_polycount
    });

    sendJson(res, 202, {
      success: true,
      job_id: jobId,
      nonce,
      status: 'synthesizing_spec',
      effective_compute_mode: compute.effectiveMode,
      output_size: clampedOutputSize,
      output_size_warning: outputSizeWarning,
      stream_url: `/api/v1/3d/generate/${jobId}/stream`,
      live_glb_url: `/api/v1/3d/staging/${jobId}/live.glb`,
      live_png_url: `/api/v1/3d/staging/${jobId}/live.png`
    });

    _dispatchAsyncGenerationJob(jobId, {
      nonce,
      prompt,
      body: body as AnyRec,
      levelOptions,
      clampedOutputSize,
      gpuVramTotalBytes
    });
    return true;
  } catch (err) {
    return sendSafeError(res, err, 'model3d#fail');
  }
}

function _handleJobStream(req: IncomingMessage, res: ServerResponse, jobId: string): unknown {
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
  _registerJobClient(jobId, res);
  return true;
}

function _handleListJobs(res: ServerResponse, parsedUrl: URL): unknown {
  try {
    const conn = getConnection();
    try {
      const { limit, offset } = _parsePageParams(parsedUrl);

      const rows = conn.prepare(`
        SELECT job_id, source_mode, status, prompt, profile, quality_preset,
               requested_compute_mode, effective_compute_mode, model_used,
               domain_archetype, input_tokens, output_tokens, total_tokens,
               est_cost_usd, created_at, completed_at
        FROM generation_jobs
        ORDER BY created_at DESC
        LIMIT ? OFFSET ?
      `).all(limit, offset);

      const total = (conn.prepare('SELECT COUNT(*) as count FROM generation_jobs').get() as { count: number }).count;

      return sendJson(res, 200, { success: true, jobs: rows, total, limit, offset });
    } finally {
      conn.close();
    }
  } catch (err) {
    return sendSafeError(res, err, 'model3d#fail');
  }
}

function _handleGetJob(res: ServerResponse, jobId: string): unknown {
  try {
    const conn = getConnection();
    try {
      const job = getJobById(conn, jobId);
      if (!job) {
        return sendJson(res, 404, { success: false, error: `Job '${jobId}' not found` });
      }
      return sendJson(res, 200, { success: true, job });
    } finally {
      conn.close();
    }
  } catch (err) {
    return sendSafeError(res, err, 'model3d#fail');
  }
}

function _handleListAssets(res: ServerResponse, parsedUrl: URL): unknown {
  try {
    const conn = getConnection();
    try {
      const { limit, offset } = _parsePageParams(parsedUrl);

      const rows = conn.prepare(`
        SELECT asset_id, job_id, display_name, source_mode, profile, quality_preset,
               domain_archetype, refinement_backend, effective_compute_mode,
               model_used, vertex_count, triangle_count, is_watertight_manifold,
               pre_blender_score, final_score, output_width, output_height,
               output_aspect_ratio, output_orientation,
               input_tokens, output_tokens, total_tokens,
               est_cost_usd, asset_status, created_at
        FROM assets
        ORDER BY created_at DESC
        LIMIT ? OFFSET ?
      `).all(limit, offset);

      const total = (conn.prepare('SELECT COUNT(*) as count FROM assets').get() as { count: number }).count;

      return sendJson(res, 200, { success: true, assets: rows, total, limit, offset });
    } finally {
      conn.close();
    }
  } catch (err) {
    return sendSafeError(res, err, 'model3d#fail');
  }
}

function _handleGetAsset(res: ServerResponse, assetId: string): unknown {
  try {
    const conn = getConnection();
    try {
      const asset = getAssetById(conn, assetId);
      if (!asset) {
        return sendJson(res, 404, { success: false, error: `Asset '${assetId}' not found` });
      }
      return sendJson(res, 200, { success: true, asset });
    } finally {
      conn.close();
    }
  } catch (err) {
    return sendSafeError(res, err, 'model3d#fail');
  }
}

function _handleGetTelemetry(res: ServerResponse, parsedUrl: URL): unknown {
  try {
    const conn = getConnection();
    try {
      const period = parsedUrl.searchParams.get('period') || 'today';
      const telemetry = get3DTokenTelemetry(conn, period);

      return sendJson(res, 200, {
        success: true,
        period,
        ...telemetry
      });
    } finally {
      conn.close();
    }
  } catch (err) {
    return sendSafeError(res, err, 'model3d#fail');
  }
}

async function handleModel3DRoutes(req: IncomingMessage & { _res?: ServerResponse | null }, res: ServerResponse, _ctx: unknown, ...routeArgs: unknown[]): Promise<unknown> {
  const [parsedUrl, pathname, method] = routeArgs as [URL, string, string];
  if (!pathname.startsWith('/api/v1/3d')) {
    return false;
  }

  if (pathname === '/api/v1/3d/setup/status' && method === 'GET') {
    return _handleGetSetupStatus(res);
  }
  if (pathname === '/api/v1/3d/setup/install' && method === 'POST') {
    return _handleInstallTools(req, res);
  }
  if (pathname === '/api/v1/3d/setup/models' && method === 'GET') {
    return _handleGetModels(res);
  }
  if (pathname === '/api/v1/3d/setup/blender/launch' && method === 'POST') {
    return sendJson(res, 410, {
      success: false,
      removed: true,
      engine: 'forma_3d_headless',
      error: 'Blender has been removed from Yamanaka. Headless Forma 3D is active.'
    });
  }
  if (pathname === '/api/v1/3d/setup/blender/close' && method === 'POST') {
    return sendJson(res, 410, {
      success: false,
      removed: true,
      engine: 'forma_3d_headless',
      error: 'Blender has been removed from Yamanaka. Headless Forma 3D is active.'
    });
  }

  if (pathname === '/api/v1/3d/upload-image' && method === 'POST') {
    return await _handleUploadImage(req, res);
  }
  if (pathname === '/api/v1/3d/generate' && method === 'POST') {
    return _handleGenerate(req, res);
  }
  if (pathname.startsWith('/api/v1/3d/generate/') && pathname.endsWith('/stream') && method === 'GET') {
    const jobId = pathname.slice('/api/v1/3d/generate/'.length, -'/stream'.length);
    return _handleJobStream(req, res, jobId);
  }

  if (pathname.startsWith('/api/v1/3d/staging/') && pathname.endsWith('/live.glb') && method === 'GET') {
    const jobId = pathname.slice('/api/v1/3d/staging/'.length, -'/live.glb'.length);
    return (handleLiveStagingGlb as (r: ServerResponse, j: string, rq?: IncomingMessage) => Promise<boolean>)(res, jobId, req);
  }

  if (pathname.startsWith('/api/v1/3d/staging/') && pathname.endsWith('/live.png') && method === 'GET') {
    const jobId = pathname.slice('/api/v1/3d/staging/'.length, -'/live.png'.length);
    return handleLiveStagingPng(res, jobId);
  }

  if (pathname === '/api/v1/3d/jobs' && method === 'GET') {
    return _handleListJobs(res, parsedUrl);
  }
  if (pathname.startsWith('/api/v1/3d/jobs/') && method === 'GET') {
    const jobId = _safeDecodeSeg(pathname.slice('/api/v1/3d/jobs/'.length), res);
    return jobId === null ? true : _handleGetJob(res, jobId);
  }
  if (pathname === '/api/v1/3d/assets' && method === 'GET') {
    return _handleListAssets(res, parsedUrl);
  }
  if (pathname.startsWith('/api/v1/3d/assets/') && pathname.includes('/download/') && method === 'GET') {
    const [rawAssetId, rawFormat] = pathname.slice('/api/v1/3d/assets/'.length).split('/download/');
    const assetId = _safeDecodeSeg(rawAssetId, res);
    const format = assetId === null ? null : _safeDecodeSeg(rawFormat || 'glb', res);
    return format === null ? true : handleDownloadAssetFile(res, assetId as string, format);
  }
  if (pathname.startsWith('/api/v1/3d/assets/') && method === 'GET') {
    // `/refine` and `/refine/stream` belong to the refine-fork controller; matching them here
    // would answer the fork route with an asset row instead of letting its own router reply.
    if (/\/refine(\/|$)/.test(pathname)) return false;
    const assetId = _safeDecodeSeg(pathname.slice('/api/v1/3d/assets/'.length), res);
    return assetId === null ? true : _handleGetAsset(res, assetId);
  }

  if (pathname === '/api/v1/3d/telemetry' && method === 'GET') {
    return _handleGetTelemetry(res, parsedUrl);
  }

  return false;
}

export { handleModel3DRoutes };
