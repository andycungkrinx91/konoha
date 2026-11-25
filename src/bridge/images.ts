import * as http from 'http';
import * as https from 'https';
import * as fs from 'fs';
import * as path from 'path';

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
      // data:image/png;base64,iVBOR...
      const match = url.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (match) {
        images.push({ base64Data: match[2], mimeType: match[1] });
      }
    } else if (url.startsWith('file:///') || url.startsWith('file:\\\\\\\\')) {
      // Local file URI — read from disk
      try {
        const filePath = url.startsWith('file:///')
          ? url.slice(8).replace(/\//g, path.sep) // file:///C:/foo → C:\foo
          : url.slice(8);
        const data = fs.readFileSync(filePath);
        const ext = path.extname(filePath).toLowerCase();
        const mimeMap: Record<string, string> = {
          '.png': 'image/png',
          '.jpg': 'image/jpeg',
          '.jpeg': 'image/jpeg',
          '.gif': 'image/gif',
          '.webp': 'image/webp',
          '.svg': 'image/svg+xml',
          '.bmp': 'image/bmp',
        };
        images.push({ base64Data: data.toString('base64'), mimeType: mimeMap[ext] || 'image/png' });
      } catch (e) {
        if (outputChannel) outputChannel.appendLine(`Failed to read image file: ${message(e)}`);
      }
    } else if (url.startsWith('http://') || url.startsWith('https://')) {
      // Remote URL — will be fetched asynchronously later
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
function fetchImageAsBase64(url: string): Promise<SidecarImagePayload> {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http;
    const req = mod.get(url, { timeout: 15000 }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        // Follow redirect
        return fetchImageAsBase64(res.headers.location).then(resolve, reject);
      }
      if (status !== 200) {
        return reject(new Error(`HTTP ${status} fetching image`));
      }
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const contentType = res.headers['content-type'] || 'image/png';
        const mimeType = contentType.split(';')[0].trim();
        resolve({ base64Data: buf.toString('base64'), mimeType });
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Image fetch timeout'));
    });
  });
}

export {
  extractText,
  extractImages,
  extractAllImages,
  fetchImageAsBase64
};
