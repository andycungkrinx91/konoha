'use strict';

/**
 * Pure-script 2D/3D Creative Studio HTTP routes (/api/v1/yamanaka/creative/*).
 * Serves all 4 unlocked creative targets (2d_image, 2d_video, 3d_image, 3d_video)
 * with zero Blender dependency and strict path confinement.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import common = require('./common');
import { requireHostModule } from '../../../host_bridges.js';

const { sendSafeError, sendJson, parseBody } = common;
const JOB_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/;

const ARTIFACT_SPECS: Record<string, { files: string[]; contentType: string }> = {
  image: { files: ['artwork.png', 'poster.png', 'render_3d.png'], contentType: 'image/png' },
  svg: { files: ['artwork.svg'], contentType: 'image/svg+xml; charset=utf-8' },
  video: { files: ['video.mp4', 'turntable_3d.mp4'], contentType: 'video/mp4' },
  script: { files: ['creative_script.json'], contentType: 'application/json; charset=utf-8' }
};

function _resolveCreativeRoot(): string {
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  const konohaHome = process.env.KONOHA_HOME ? path.resolve(process.env.KONOHA_HOME) : path.join(home, '.konoha');
  return path.join(konohaHome, 'yamanaka-creative');
}

function _loadCreativeWorkflows(): {
  runYamanakaCreativeStudio: (opts: Record<string, unknown>) => Promise<Record<string, unknown>>;
  CREATIVE_ART_STYLES: Record<string, Record<string, unknown>>;
  CREATIVE_OUTPUT_TYPES: readonly string[];
} {
  return requireHostModule('workflow/yamanaka/workflows');
}

export async function handleYamanakaCreativeRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  method: string
): Promise<boolean> {
  if (!pathname.startsWith('/api/v1/yamanaka/creative')) return false;

  if (pathname === '/api/v1/yamanaka/creative/styles' && method === 'GET') {
    try {
      const wf = _loadCreativeWorkflows();
      return sendJson(res, 200, {
        success: true,
        blender_removed: true,
        engine: 'forma_3d_headless_and_pure_script_2d',
        output_types: [...wf.CREATIVE_OUTPUT_TYPES],
        styles: Object.values(wf.CREATIVE_ART_STYLES)
      });
    } catch (err) {
      return sendSafeError(res, err, 'yamanaka_creative#styles', { success: false });
    }
  }

  if (pathname === '/api/v1/yamanaka/creative/generate' && method === 'POST') {
    try {
      const body = (await parseBody(req)) as Record<string, unknown> | null;
      const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
      if (!prompt) {
        return sendJson(res, 400, { success: false, error: 'prompt is required' });
      }
      const wf = _loadCreativeWorkflows();
      const result = await wf.runYamanakaCreativeStudio({
        ...body,
        prompt
      });
      const jobId = String(result.job_id || '');
      return sendJson(res, 200, {
        ...result,
        image_url: result.image_path ? `/api/v1/yamanaka/creative/${encodeURIComponent(jobId)}/image` : null,
        svg_url: result.svg_path ? `/api/v1/yamanaka/creative/${encodeURIComponent(jobId)}/svg` : null,
        video_url: result.video_path ? `/api/v1/yamanaka/creative/${encodeURIComponent(jobId)}/video` : null,
        script_url: `/api/v1/yamanaka/creative/${encodeURIComponent(jobId)}/script`
      });
    } catch (err) {
      return sendSafeError(res, err, 'yamanaka_creative#generate', { success: false });
    }
  }

  if (method === 'GET' && pathname.startsWith('/api/v1/yamanaka/creative/')) {
    const rest = pathname.slice('/api/v1/yamanaka/creative/'.length).split('/');
    if (rest.length !== 2) return false;
    let jobId: string;
    let kind: string;
    try {
      jobId = decodeURIComponent(rest[0]);
      kind = decodeURIComponent(rest[1]).toLowerCase();
    } catch {
      return sendJson(res, 400, { success: false, error: 'Invalid creative URL encoding' });
    }
    if (!JOB_ID_RE.test(jobId) || !ARTIFACT_SPECS[kind]) {
      return sendJson(res, 400, { success: false, error: 'Invalid creative job ID or artifact kind' });
    }
    const root = path.resolve(_resolveCreativeRoot());
    const jobDir = path.resolve(root, jobId);
    if (!jobDir.startsWith(root + path.sep) || !fs.existsSync(jobDir)) {
      return sendJson(res, 404, { success: false, error: `Creative job '${jobId}' not found` });
    }
    const spec = ARTIFACT_SPECS[kind];
    let targetPath: string | null = null;
    for (const fileName of spec.files) {
      const candidate = path.resolve(jobDir, fileName);
      if (candidate.startsWith(jobDir + path.sep) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        targetPath = candidate;
        break;
      }
    }
    if (!targetPath && kind === 'image') {
      const scriptFile = path.resolve(jobDir, 'creative_script.json');
      if (fs.existsSync(scriptFile)) {
        try {
          const meta = JSON.parse(fs.readFileSync(scriptFile, 'utf8')) as { image_path?: string };
          if (meta.image_path && fs.existsSync(meta.image_path) && fs.statSync(meta.image_path).isFile()) {
            const realMetaPath = fs.realpathSync(meta.image_path);
            const homeReal = fs.realpathSync(os.homedir());
            if (realMetaPath.startsWith(homeReal + path.sep)) targetPath = realMetaPath;
          }
        } catch { /* fallback to 404 */ }
      }
    }
    if (!targetPath) {
      return sendJson(res, 404, { success: false, error: `Artifact '${kind}' not found for job '${jobId}'` });
    }
    const buf = fs.readFileSync(targetPath);
    res.writeHead(200, {
      'Content-Type': spec.contentType,
      'Content-Length': buf.length,
      'Cache-Control': 'no-store'
    });
    res.end(buf);
    return true;
  }

  return false;
}
