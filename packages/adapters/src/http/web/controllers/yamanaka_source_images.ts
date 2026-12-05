'use strict';

/**
 * Multi-image source upload, path-confined image serving, and 2D model catalog
 * for Yamanaka 2D Studio (/yamanaka). Strictly scoped to 2D workflows.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import common = require('./common');
import { requireHostModule } from '../../../host_bridges.js';

const { sendSafeError, sendJson, parseBody } = common;
const storageManager = requireHostModule<any>('mcp/three_asset/storage_manager');
const modelRouter = requireHostModule<any>('mcp/three_asset/model_router');

export const YAMANAKA_2D_MAX_IMAGES = 40;
export const YAMANAKA_2D_MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const YAMANAKA_2D_MAX_REQUEST_BODY_BYTES = 10 * 1024 * 1024;
const SAFE_IMAGE_ID_RE = /^[a-zA-Z0-9_-]{3,80}\.(?:png|jpg|webp)$/;
const SOURCE_URL_PREFIX = '/api/v1/yamanaka/source-images/';

export interface UploadedSourceImage {
  id: string;
  filename: string;
  label: string;
  format: 'png' | 'jpg' | 'webp';
  size_bytes: number;
  url: string;
}

interface TextModelCatalogEntry {
  id: string;
  model_name?: string;
  bridge?: string;
  owned_by?: string;
  source?: string;
  group?: string;
}

export function getYamanakaSourcesDir(): string {
  const root = path.resolve(storageManager.getOutputRoot());
  const dir = path.join(root, 'yamanaka_sources');
  fs.mkdirSync(dir, { recursive: true });
  return fs.realpathSync(dir);
}

export function sniffImageMagic(buf: Buffer): 'png' | 'jpg' | 'webp' | null {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return 'webp';
  }
  return null;
}

function contentTypeForExt(ext: string): string {
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  return 'image/jpeg';
}

function decodeSingleUpload(raw: unknown, sourcesDir: string): { ok: true; item: UploadedSourceImage } | { ok: false; status: number; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, status: 400, error: 'Each image entry must be an object with data_base64' };
  }
  const rec = raw as Record<string, unknown>;
  const dataBase64 = typeof rec.data_base64 === 'string' ? rec.data_base64.trim() : '';
  if (!dataBase64) {
    return { ok: false, status: 400, error: 'data_base64 is required for every image' };
  }
  const cleaned = dataBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
  let buf: Buffer;
  try {
    buf = Buffer.from(cleaned, 'base64');
  } catch {
    return { ok: false, status: 400, error: 'data_base64 is not valid base64' };
  }
  if (!buf || buf.length === 0) {
    return { ok: false, status: 400, error: 'Decoded image buffer is empty' };
  }
  if (buf.length > YAMANAKA_2D_MAX_IMAGE_BYTES) {
    return { ok: false, status: 413, error: 'Image exceeds 5 MB per-file limit' };
  }
  const ext = sniffImageMagic(buf);
  if (!ext) {
    return { ok: false, status: 415, error: 'Unsupported image format: expected PNG, JPEG, or WebP' };
  }

  const rawName = typeof rec.filename === 'string' ? rec.filename.trim() : 'product';
  const safeStem = rawName
    .replace(/\.[^.]*$/, '')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36) || 'product';
  const suffix = `${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const id = `${safeStem}_${suffix}.${ext}`;
  const realRoot = fs.realpathSync(sourcesDir);
  const destPath = path.resolve(realRoot, id);
  if (path.basename(id) !== id || !destPath.startsWith(realRoot + path.sep)) {
    return { ok: false, status: 400, error: 'Invalid upload destination path' };
  }

  fs.writeFileSync(destPath, buf, { mode: 0o644 });
  const label = rawName.replace(/\.[^.]*$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 64) || safeStem;
  return {
    ok: true,
    item: {
      id,
      filename: id,
      label,
      format: ext,
      size_bytes: buf.length,
      url: `${SOURCE_URL_PREFIX}${id}`
    }
  };
}

export async function handleUploadSourceImages(
  req: IncomingMessage & { _res?: ServerResponse | null },
  res: ServerResponse
): Promise<true> {
  try {
    const body = (await parseBody(req, res, YAMANAKA_2D_MAX_REQUEST_BODY_BYTES)) ?? {};
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return sendJson(res, 400, { success: false, error: 'JSON object body is required' });
    }
    const rawList = Array.isArray(body.images)
      ? body.images
      : (typeof body.data_base64 === 'string' ? [body] : null);
    if (!rawList || rawList.length === 0) {
      return sendJson(res, 400, {
        success: false,
        error: `Provide a data_base64 image or images array (max 5 MB per image, 10 MiB JSON per request; up to ${YAMANAKA_2D_MAX_IMAGES} images uploaded sequentially)`
      });
    }
    if (rawList.length > YAMANAKA_2D_MAX_IMAGES) {
      return sendJson(res, 400, {
        success: false,
        error: `Too many images: maximum ${YAMANAKA_2D_MAX_IMAGES} source images (max 10 MiB JSON per request)`
      });
    }

    const sourcesDir = getYamanakaSourcesDir();
    const uploaded: UploadedSourceImage[] = [];
    for (const entry of rawList) {
      const outcome = decodeSingleUpload(entry, sourcesDir);
      if (!outcome.ok) {
        return sendJson(res, outcome.status, { success: false, error: outcome.error });
      }
      uploaded.push(outcome.item);
    }

    return sendJson(res, 200, {
      success: true,
      count: uploaded.length,
      max_images: YAMANAKA_2D_MAX_IMAGES,
      images: uploaded
    });
  } catch (err) {
    return sendSafeError(res, err, 'yamanaka_source_images#upload', { success: false });
  }
}

export function handleServeSourceImage(res: ServerResponse, rawId: string): true {
  const imageId = String(rawId || '').trim();
  if (!SAFE_IMAGE_ID_RE.test(imageId)) {
    return sendJson(res, 400, { success: false, error: 'Invalid source image id' });
  }
  try {
    const sourcesDir = getYamanakaSourcesDir();
    const realRoot = fs.realpathSync(sourcesDir);
    const candidate = path.resolve(realRoot, imageId);
    if (!candidate.startsWith(realRoot + path.sep) || !fs.existsSync(candidate)) {
      return sendJson(res, 404, { success: false, error: 'Source image not found' });
    }
    const lstat = fs.lstatSync(candidate);
    if (lstat.isSymbolicLink() || !lstat.isFile()) {
      return sendJson(res, 404, { success: false, error: 'Source image not found' });
    }
    const realFile = fs.realpathSync(candidate);
    if (!realFile.startsWith(realRoot + path.sep)) {
      return sendJson(res, 404, { success: false, error: 'Source image not found' });
    }
    const ext = path.extname(realFile).slice(1).toLowerCase();
    const data = fs.readFileSync(realFile);
    res.writeHead(200, {
      'Content-Type': contentTypeForExt(ext),
      'Content-Length': data.length,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=3600'
    });
    res.end(data);
    return true;
  } catch (err) {
    return sendSafeError(res, err, 'yamanaka_source_images#serve', { success: false });
  }
}

export function validateSourceImageRefs(
  rawRefs: unknown
): { ok: true; images: Array<{ id: string; url: string; label: string }> } | { ok: false; error: string } {
  if (rawRefs === undefined || rawRefs === null) {
    return { ok: true, images: [] };
  }
  if (!Array.isArray(rawRefs)) {
    return { ok: false, error: 'sourceImages must be an array' };
  }
  if (rawRefs.length > YAMANAKA_2D_MAX_IMAGES) {
    return { ok: false, error: `sourceImages exceeds maximum of ${YAMANAKA_2D_MAX_IMAGES} images` };
  }
  const sourcesDir = getYamanakaSourcesDir();
  const realRoot = fs.realpathSync(sourcesDir);
  const out: Array<{ id: string; url: string; label: string }> = [];

  for (const item of rawRefs) {
    const rawUrl = typeof item === 'string'
      ? item.trim()
      : (item && typeof item === 'object' ? String((item as Record<string, unknown>).url || '').trim() : '');
    if (!rawUrl.startsWith(SOURCE_URL_PREFIX)) {
      return { ok: false, error: 'Each source image URL must start with /api/v1/yamanaka/source-images/' };
    }
    const id = rawUrl.slice(SOURCE_URL_PREFIX.length);
    if (!SAFE_IMAGE_ID_RE.test(id)) {
      return { ok: false, error: `Invalid source image identifier '${id}'` };
    }
    const candidate = path.resolve(realRoot, id);
    if (!candidate.startsWith(realRoot + path.sep) || !fs.existsSync(candidate)) {
      return { ok: false, error: `Uploaded source image '${id}' was not found` };
    }
    const rawLabel = item && typeof item === 'object' && typeof (item as Record<string, unknown>).label === 'string'
      ? String((item as Record<string, unknown>).label).trim().slice(0, 64)
      : id.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
    out.push({ id, url: `${SOURCE_URL_PREFIX}${id}`, label: rawLabel || id });
  }
  return { ok: true, images: out };
}

export async function listYamanaka2DModels(): Promise<{
  nine_router: Record<string, unknown> | null;
  client_default_model: string | null;
  preferred_models: string[];
  models: TextModelCatalogEntry[];
  groups: {
    nine_router: TextModelCatalogEntry[];
    client_agents: TextModelCatalogEntry[];
    bridges: TextModelCatalogEntry[];
  };
}> {
  const discovered = await modelRouter.discoverAll3DModels();
  const models: TextModelCatalogEntry[] = Array.isArray(discovered?.models) ? discovered.models : [];
  const defaultModel = (typeof discovered?.client_default_model === 'string' && discovered.client_default_model)
    || (models[0]?.id ?? null);
  return {
    nine_router: discovered?.nine_router ?? null,
    client_default_model: defaultModel,
    preferred_models: Array.isArray(discovered?.preferred_models) ? discovered.preferred_models : [],
    models,
    groups: {
      nine_router: Array.isArray(discovered?.groups?.nine_router) ? discovered.groups.nine_router : [],
      client_agents: Array.isArray(discovered?.groups?.client_agents) ? discovered.groups.client_agents : [],
      bridges: Array.isArray(discovered?.groups?.bridges) ? discovered.groups.bridges : []
    }
  };
}

export async function handleList2DModels(res: ServerResponse): Promise<true> {
  try {
    const catalog = await listYamanaka2DModels();
    return sendJson(res, 200, {
      success: true,
      default_model: '',
      nine_router: catalog.nine_router,
      client_default_model: catalog.client_default_model,
      preferred_models: catalog.preferred_models,
      models: catalog.models,
      groups: catalog.groups
    });
  } catch (err) {
    return sendSafeError(res, err, 'yamanaka_source_images#models', { success: false });
  }
}
