'use strict';

/**
 * Asset file serving + live staging streams for the 3D maker. Extracted from
 * model_3d_controller.js to keep the controller under the 700-line lint ceiling.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { IncomingMessage, ServerResponse } from 'http';
import dbModule = require('../../db');
import db3dSchema = require('../../mcp/three_asset/db_3d_schema');
import storageManager = require('../../mcp/three_asset/storage_manager');
import configAccess = require('../../config_access');
import common = require('./common');

const { getConnection } = dbModule;
const { getJobById } = db3dSchema;
const { resolveSafeAssetDownloadPath } = storageManager;
const { sendJson, sendSafeError } = common;

interface AssetFileRoleMap {
  [format: string]: string;
}

function _pipeFileStream(res: ServerResponse, absPath: string): void {
  const stream = fs.createReadStream(absPath);
  stream.on('error', (err) => {
    require('../../swallowed_error').swallow(err, 'model3d_assets#stream');
    if (!res.writableEnded) {
      try { res.end(); } catch (_) { /* socket closed */ }
    }
  });
  stream.pipe(res);
}

function _handleDownloadAssetFile(res: ServerResponse, assetId: string, format: string): boolean {
  try {
    const conn = getConnection();
    let resolved: ReturnType<typeof resolveSafeAssetDownloadPath>;
    try {
      const roleMap: AssetFileRoleMap = {
        glb: 'primary_glb',
        primary_glb: 'primary_glb',
        preview: 'preview_png',
        png: 'preview_png',
        gltf: 'export_gltf',
        export_gltf: 'export_gltf',
        usdz: 'usdz',
        obj: 'export_obj',
        export_obj: 'export_obj',
        stl: 'export_stl',
        export_stl: 'export_stl',
        ply: 'ply'
      };

      const targetRole = roleMap[format.toLowerCase()] || format;
      resolved = resolveSafeAssetDownloadPath(assetId, targetRole, conn);
    } finally {
      conn.close();
    }

    if (!resolved || !fs.existsSync(resolved.absPath)) {
      return sendJson(res, 404, { success: false, error: `File for format '${format}' not found on asset '${assetId}'` });
    }

    const filename = path.basename(resolved.absPath);
    res.writeHead(200, {
      'Content-Type': resolved.mimeType || 'application/octet-stream',
      'Content-Length': resolved.byteSize || fs.statSync(resolved.absPath).size,
      'Content-Disposition': `${(format === 'preview' || format === 'glb') ? 'inline' : 'attachment'}; filename="${filename}"`
    });

    _pipeFileStream(res, resolved.absPath);
    return true;
  } catch (err) {
    // The file row exists but the artifact is gone from disk: this is a missing
    // resource, not a server fault. Security-alert throws deliberately stay 500.
    if (String((err as Error).message || '').startsWith('Asset file missing from disk at ')) {
      return sendJson(res, 404, { success: false, error: `File for format '${format}' not found on asset '${assetId}'` });
    }
    // A thrown storage/DB error carries absolute paths; keep the detail internal.
    return sendSafeError(res, err, 'model3d_assets#download');
  }
}

const ACTIVE_JOB_STAGES = new Set([
  'pending', 'synthesizing_spec', 'parsing_dsl', 'building_base_mesh',
  'validating_base_mesh', 'refining_blender', 'validating_final_asset',
  'generating_previews', 'promoting_asset', 'recovering'
]);

const LIVE_GLB_POLL_INTERVAL_MS = 150;
const { getConfigValue } = configAccess;

const LIVE_GLB_POLL_TIMEOUT_MS = Number(getConfigValue('live_glb_poll_timeout_ms')) || 120000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function _probeStagingGlbTick(
  jobId: string,
  injectedConn: db3dSchema.SqliteDbConnection | null | undefined
): { done: boolean; resolved: storageManager.ResolvedAssetDownloadPath | null } {
  const ownConn = !injectedConn;
  const conn = injectedConn || getConnection();
  try {
    const resolved = resolveSafeAssetDownloadPath(jobId, 'live_staging_glb', conn);
    if (resolved && fs.existsSync(resolved.absPath)) return { done: true, resolved };
    let job: Record<string, unknown> | undefined = undefined;
    try {
      job = getJobById(conn as db3dSchema.SqliteDbConnection, jobId);
    } catch {
      job = undefined;
    }
    if (!job) return { done: true, resolved: null };
    if (job.status === 'failed' || job.status === 'completed') {
      const settled = resolveSafeAssetDownloadPath(jobId, 'live_staging_glb', conn);
      return { done: true, resolved: settled && fs.existsSync(settled.absPath) ? settled : null };
    }
    if (!ACTIVE_JOB_STAGES.has(String(job.status))) return { done: true, resolved: null };
    return { done: false, resolved: null };
  } finally {
    if (ownConn) {
      const closable = (conn as { close?: () => void });
      try { if (typeof closable.close === 'function') closable.close(); } catch (_) { /* ignore close error */ }
    }
  }
}

async function awaitLiveStagingGlb(
  jobId: string,
  conn?: db3dSchema.SqliteDbConnection | null,
  signal?: AbortSignal
): Promise<storageManager.ResolvedAssetDownloadPath | null> {
  const deadline = Date.now() + LIVE_GLB_POLL_TIMEOUT_MS;
  for (;;) {
    if (signal?.aborted) return null;
    const tick = _probeStagingGlbTick(jobId, conn);
    if (tick.done) return tick.resolved;
    if (Date.now() >= deadline) return null;
    await delay(LIVE_GLB_POLL_INTERVAL_MS);
  }
}

async function _handleLiveStagingGlb(res: ServerResponse, jobId: string, req?: IncomingMessage): Promise<boolean> {
  const ac = new AbortController();
  const onDisconnect = (): void => {
    if (!res.writableEnded) ac.abort();
  };
  if (typeof res.on === 'function') res.on('close', onDisconnect);
  if (req && typeof req.on === 'function') req.on('close', onDisconnect);
  try {
    const resolved = await awaitLiveStagingGlb(jobId, null, ac.signal);
    if (ac.signal.aborted || res.writableEnded) return true;

    if (!resolved) {
      return sendJson(res, 404, { success: false, error: `Live staging GLB not ready for job '${jobId}'` });
    }

    res.writeHead(200, {
      'Content-Type': 'model/gltf-binary',
      'Content-Length': fs.statSync(resolved.absPath).size,
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Pragma': 'no-cache'
    });

    _pipeFileStream(res, resolved.absPath);
    return true;
  } catch (err) {
    return sendSafeError(res, err, 'model3d_assets#fail');
  } finally {
    if (typeof res.removeListener === 'function') res.removeListener('close', onDisconnect);
    if (req && typeof req.removeListener === 'function') req.removeListener('close', onDisconnect);
  }
}

async function _handleLiveStagingPng(res: ServerResponse, jobId: string): Promise<boolean> {
  try {
    const conn = getConnection();
    let resolved: ReturnType<typeof resolveSafeAssetDownloadPath>;
    try {
      resolved = resolveSafeAssetDownloadPath(jobId, 'live_staging_png', conn);
    } finally {
      conn.close();
    }
    if (!resolved || !fs.existsSync(resolved.absPath)) {
      return sendJson(res, 404, { success: false, error: `Live Blender render not ready for job '${jobId}'` });
    }
    res.writeHead(200, {
      'Content-Type': 'image/png',
      'Content-Length': fs.statSync(resolved.absPath).size,
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Pragma': 'no-cache'
    });
    _pipeFileStream(res, resolved.absPath);
    return true;
  } catch (err) {
    return sendSafeError(res, err, 'model3d_assets#fail');
  }
}

export = {
  handleDownloadAssetFile: _handleDownloadAssetFile,
  handleLiveStagingGlb: _handleLiveStagingGlb,
  handleLiveStagingPng: _handleLiveStagingPng,
  awaitLiveStagingGlb
};
