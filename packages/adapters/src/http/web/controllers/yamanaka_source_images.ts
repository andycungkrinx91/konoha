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

export const YAMANAKA_2D_MAX_IMAGES = 20;
export const YAMANAKA_2D_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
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

interface Model2DCatalogEntry {
  id: string;
  label: string;
  provider: string;
  kind: 'local_compositor' | 'image_api' | 'video_pipeline';
  status: 'ready' | 'needs_config';
  description: string;
  supports_source_images: boolean;
  max_source_images: number;
}

export function getYamanakaSourcesDir(): string {
  const root = path.resolve(storageManager.getOutputRoot());
  const dir = path.join(root, 'yamanaka_sources');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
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
    return { ok: false, status: 413, error: 'Image exceeds 10 MB per-file limit' };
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
  const destPath = path.resolve(sourcesDir, id);
  const realRoot = fs.realpathSync(sourcesDir);
  if (!destPath.startsWith(realRoot + path.sep)) {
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
    const body = (await parseBody(req, res, YAMANAKA_2D_MAX_IMAGE_BYTES * 4)) ?? {};
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return sendJson(res, 400, { success: false, error: 'JSON object body is required' });
    }
    const rawList = Array.isArray(body.images)
      ? body.images
      : (typeof body.data_base64 === 'string' ? [body] : null);
    if (!rawList || rawList.length === 0) {
      return sendJson(res, 400, { success: false, error: 'Provide an images array (1 to 20 images) or data_base64' });
    }
    if (rawList.length > YAMANAKA_2D_MAX_IMAGES) {
      return sendJson(res, 400, {
        success: false,
        error: `Too many images: maximum ${YAMANAKA_2D_MAX_IMAGES} source images per upload`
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

export function listYamanaka2DModels(): Model2DCatalogEntry[] {
  const hasOpenAi = Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim());
  const hasGemini = Boolean(
    (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim())
    || (process.env.GOOGLE_API_KEY && process.env.GOOGLE_API_KEY.trim())
  );
  const hasComfy = Boolean(process.env.COMFYUI_URL && process.env.COMFYUI_URL.trim());

  return [
    {
      id: 'konoha-2d-studio-v1',
      label: 'Konoha 2D Studio Engine (Built-in)',
      provider: 'Local Built-in',
      kind: 'local_compositor',
      status: 'ready',
      description: 'Offline prompt-driven 2D art, multi-image product showcase (up to 20 photos), and smooth MP4 export.',
      supports_source_images: true,
      max_source_images: YAMANAKA_2D_MAX_IMAGES
    },
    {
      id: 'konoha-2d-editorial-hd',
      label: 'Konoha 2D Editorial HD (Studio Lighting)',
      provider: 'Local Built-in',
      kind: 'local_compositor',
      status: 'ready',
      description: 'High-contrast studio lighting, crisp product shadows, and slower cinematic Ken Burns camera sweeps.',
      supports_source_images: true,
      max_source_images: YAMANAKA_2D_MAX_IMAGES
    },
    {
      id: 'gemini-2.5-flash-image',
      label: 'Gemini 2.5 Flash Image',
      provider: 'Google Gemini',
      kind: 'image_api',
      status: hasGemini ? 'ready' : 'needs_config',
      description: 'Google multimodal 2D image synthesis (uses GEMINI_API_KEY; falls back to Local Built-in when unconfigured).',
      supports_source_images: true,
      max_source_images: YAMANAKA_2D_MAX_IMAGES
    },
    {
      id: 'gpt-image-1',
      label: 'OpenAI GPT Image 1',
      provider: 'OpenAI',
      kind: 'image_api',
      status: hasOpenAi ? 'ready' : 'needs_config',
      description: 'OpenAI 2D product & illustration generation (uses OPENAI_API_KEY; falls back to Local Built-in when unconfigured).',
      supports_source_images: true,
      max_source_images: YAMANAKA_2D_MAX_IMAGES
    },
    {
      id: 'comfyui-local-2d',
      label: 'ComfyUI Local 2D Pipeline',
      provider: 'ComfyUI Local',
      kind: 'video_pipeline',
      status: hasComfy ? 'ready' : 'needs_config',
      description: 'Local ComfyUI SDXL/Flux 2D workflow (uses COMFYUI_URL; falls back to Local Built-in when unconfigured).',
      supports_source_images: true,
      max_source_images: YAMANAKA_2D_MAX_IMAGES
    }
  ];
}

export function handleList2DModels(res: ServerResponse): true {
  const models = listYamanaka2DModels();
  const defaultModel = models.find((m) => m.status === 'ready')?.id || 'konoha-2d-studio-v1';
  return sendJson(res, 200, {
    success: true,
    default_model: defaultModel,
    models
  });
}
