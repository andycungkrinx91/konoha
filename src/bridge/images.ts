import * as http from 'http';
import * as https from 'https';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as networkGuard from '../network_guard';

const MAX_IMAGE_REDIRECT_HOPS = 5;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

// Text Extraction

interface OutputChannelLike {
  appendLine: (line: string) => void;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function extractPartText(p: unknown): string {
  if (typeof p === 'string') return p;
  if (!p || typeof p !== 'object') return String(p);
  const part = p as Record<string, unknown>;
  if (part.type === 'text' && part.text) return String(part.text);
  if (part.text) return String(part.text);
  try {
    return JSON.stringify(p);
  } catch {
    return '';
  }
}

/** Extract text from OpenAI message content (handles both string and content-parts array).
 *  Skips image_url parts — those are handled separately by extractImages(). */
function extractText(content: unknown): string {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((p) => !(p && typeof p === 'object' && (p as Record<string, unknown>).type === 'image_url'))
      .map(extractPartText)
      .filter((t) => t.length > 0)
      .join('\n');
  }
  if (typeof content === 'object') {
    const record = content as Record<string, unknown>;
    if (record.text) return String(record.text);
    try {
      return JSON.stringify(content);
    } catch {
      return '';
    }
  }
  return String(content || '');
}

// Image Extraction

export interface SidecarImagePayload {
  base64Data: string;
  mimeType: string;
}

export interface RemoteImagePayload {
  remoteUrl: string;
}

export type ExtractedImageItem = SidecarImagePayload | RemoteImagePayload;

/**
 * Extract images from OpenAI message content-parts array.
 * Supports:
 *   - data:image/png;base64,... URLs (inline base64)
 *   - https://... URLs (fetched and converted to base64)
 *   - file:///... URIs (read from disk)
 *
 * Returns array of sidecar ImageData objects: { base64Data, mimeType }
 * (JSON field names use camelCase for ConnectRPC JSON mapping)
 */
function _extractLocalImagePart(
  url: string,
  outputChannel?: OutputChannelLike
): ExtractedImageItem | null {
  if (process.env.KONOHA_ALLOW_LOCAL_IMAGE_FILES !== '1') {
    if (outputChannel) outputChannel.appendLine('Blocked local file:// image reference (set KONOHA_ALLOW_LOCAL_IMAGE_FILES=1 to enable)');
    return null;
  }
  try {
    const filePath = url.startsWith('file:///') ? decodeURIComponent(url.slice(7)) : url.slice(8);
    const normalizedPath = process.platform === 'win32' && /^\/[A-Za-z]:/.test(filePath) ? filePath.slice(1) : filePath;
    const realPath = fs.realpathSync(path.resolve(normalizedPath));
    const homeDir = path.resolve(os.homedir());
    if (realPath !== homeDir && !realPath.startsWith(homeDir + path.sep)) {
      if (outputChannel) outputChannel.appendLine('Blocked local image outside home directory');
      return null;
    }
    const data = fs.readFileSync(realPath);
    if (data.length > MAX_IMAGE_BYTES) {
      if (outputChannel) outputChannel.appendLine(`Skipped oversized local image (${data.length} bytes)`);
      return null;
    }
    const ext = path.extname(realPath).toLowerCase();
    const mimeMap: Record<string, string> = {
      '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
      '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp'
    };
    return { base64Data: data.toString('base64'), mimeType: mimeMap[ext] || 'image/png' };
  } catch (e) {
    if (outputChannel) outputChannel.appendLine(`Failed to read image file: ${message(e)}`);
    return null;
  }
}

function extractImages(ctx: unknown, content: unknown): ExtractedImageItem[] {
  const outputChannel = (ctx as { outputChannel?: OutputChannelLike } | null)?.outputChannel;
  if (!content || !Array.isArray(content)) return [];
  const images: ExtractedImageItem[] = [];
  for (const part of content) {
    if (!part || typeof part !== 'object' || part.type !== 'image_url') continue;
    const urlObj = (part as { image_url?: { url?: unknown } }).image_url;
    if (!urlObj || typeof urlObj.url !== 'string' || !urlObj.url) continue;
    const url = urlObj.url;
    if (url.startsWith('data:')) {
      const match = url.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (match) images.push({ base64Data: match[2], mimeType: match[1] });
    } else if (url.startsWith('file:///') || url.startsWith('file:\\\\\\\\')) {
      const localItem = _extractLocalImagePart(url, outputChannel);
      if (localItem) images.push(localItem);
    } else if (url.startsWith('http://') || url.startsWith('https://')) {
      images.push({ remoteUrl: url });
    }
  }
  return images;
}

async function resolveImagePayload(
  ctx: unknown,
  img: ExtractedImageItem | null | undefined
): Promise<SidecarImagePayload | null> {
  const outputChannel = (ctx as { outputChannel?: OutputChannelLike } | null)?.outputChannel;
  if (!img) return null;
  if (!('remoteUrl' in img) || !img.remoteUrl) {
    return 'base64Data' in img ? img : null;
  }
  try {
    return await fetchImageAsBase64(String(img.remoteUrl));
  } catch (e) {
    if (outputChannel) outputChannel.appendLine(`Failed to fetch remote image: ${message(e)}`);
    return null;
  }
}

/**
 * Extract all images from all messages in a conversation.
 * Returns array of ImageData objects ready for the sidecar.
 */
async function extractAllImages(ctx: unknown, messages: unknown): Promise<SidecarImagePayload[]> {
  const allImages: SidecarImagePayload[] = [];
  const list = Array.isArray(messages) ? messages : [];
  for (const rawMsg of list) {
    if (!rawMsg || typeof rawMsg !== 'object') continue;
    const msg = rawMsg as Record<string, unknown>;
    if (msg.role !== 'user') continue;
    const images = extractImages(ctx, msg.content);
    for (const img of images) {
      const resolved = await resolveImagePayload(ctx, img);
      if (resolved) allImages.push(resolved);
    }
  }
  return allImages;
}

/**
 * Fetch a remote image URL and return as { base64Data, mimeType }.
 * Uses Node's built-in https/http modules.
 */
function _handleImageHttpResponse(
  res: http.IncomingMessage,
  parsedUrl: URL,
  hop: number,
  callbacks: { isSettled: () => boolean; finishResolve: (v: SidecarImagePayload) => void; finishReject: (e: Error) => void }
): void {
  const { isSettled, finishResolve, finishReject } = callbacks;
  const status = res.statusCode ?? 0;
  if (status >= 300 && status < 400 && res.headers.location) {
    res.resume();
    let nextUrl: string;
    try { nextUrl = new URL(res.headers.location, parsedUrl).toString(); } catch (redirErr) {
      finishReject(redirErr instanceof Error ? redirErr : new Error('Invalid image redirect URL'));
      return;
    }
    fetchImageAsBase64(nextUrl, hop + 1).then(finishResolve, finishReject);
    return;
  }
  if (status !== 200) {
    res.resume();
    finishReject(new Error(`HTTP ${status} fetching image`));
    return;
  }
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let ended = false;
  res.on('data', (d: Buffer | string) => {
    if (isSettled()) return;
    const buf = Buffer.isBuffer(d) ? d : Buffer.from(d);
    totalBytes += buf.length;
    if (totalBytes > MAX_IMAGE_BYTES) {
      res.destroy();
      finishReject(new Error(`Image payload exceeds ${MAX_IMAGE_BYTES} bytes limit`));
      return;
    }
    chunks.push(buf);
  });
  res.on('end', () => {
    ended = true;
    const mimeType = (res.headers['content-type'] || 'image/png').split(';')[0].trim();
    finishResolve({ base64Data: Buffer.concat(chunks).toString('base64'), mimeType });
  });
  res.on('error', finishReject);
  res.on('aborted', () => finishReject(new Error('Image fetch aborted')));
  res.on('close', () => { if (!ended) finishReject(new Error('Image response closed before end')); });
}

function fetchImageAsBase64(url: string, hop = 0): Promise<SidecarImagePayload> {
  if (hop > MAX_IMAGE_REDIRECT_HOPS) {
    return Promise.reject(new Error(`Too many image redirects (${MAX_IMAGE_REDIRECT_HOPS})`));
  }
  const urlCheck = networkGuard.validateSafeHttpUrl(url, { allowPrivate: false });
  if (!urlCheck.ok) {
    return Promise.reject(new Error(urlCheck.reason));
  }
  const parsed = urlCheck.parsed;
  const isHttps = parsed.protocol === 'https:';
  const mod = isHttps ? https : http;
  const safeLookup = networkGuard.createSsrfSafeLookup({ allowPrivate: false });

  return new Promise((resolve, reject) => {
    let settled = false;
    const finishResolve = (val: SidecarImagePayload): void => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const finishReject = (err: Error): void => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const req = mod.get(
      {
        hostname: networkGuard.normalizeHostname(parsed.hostname),
        port: parsed.port || (isHttps ? 443 : 80),
        path: `${parsed.pathname || '/'}${parsed.search || ''}`,
        timeout: 15000,
        lookup: safeLookup as http.RequestOptions['lookup']
      },
      (res) => _handleImageHttpResponse(res, parsed, hop, { isSettled: () => settled, finishResolve, finishReject })
    );
    req.on('error', finishReject);
    req.on('timeout', () => {
      req.destroy();
      finishReject(new Error('Image fetch timeout'));
    });
  });
}

export {
  extractText,
  extractImages,
  extractAllImages,
  fetchImageAsBase64
};
