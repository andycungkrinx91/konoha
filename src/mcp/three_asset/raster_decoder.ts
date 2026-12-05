/**
 * Universal headless raster decoder for PNG, JPG, JPEG, and WebP images.
 * Uses native zlib PNG streaming for fast PNG decoding and Playwright Chromium canvas for JPEG/WebP.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { parsePngPixels } from './image_relief';

// Runs inside Playwright's browser context via `page.evaluate`; keep pure DOM references only.
declare class Image {
  crossOrigin: string;
  naturalWidth: number;
  naturalHeight: number;
  width: number;
  height: number;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  src: string;
}

declare const document: {
  createElement: (tag: 'canvas') => {
    width: number;
    height: number;
    getContext: (kind: '2d') => {
      drawImage: (img: Image, x: number, y: number, w: number, h: number) => void;
      getImageData: (x: number, y: number, w: number, h: number) => { data: ArrayLike<number> };
    } | null;
  };
};

interface BrowserPixelResult {
  width: number;
  height: number;
  data: number[];
}

interface PlaywrightBrowser {
  newPage: () => Promise<{
    evaluate: <Arg, Out>(fn: (arg: Arg) => Promise<Out>, arg: Arg) => Promise<Out>;
  }>;
  close: () => Promise<void>;
}

interface PlaywrightModuleLike {
  chromium: {
    launch: (opts: { headless: boolean; args: string[] }) => Promise<PlaywrightBrowser>;
  };
}

function browserImageEvaluator({ dataUrl, maxEdge }: { dataUrl: string; maxEdge: number }): Promise<BrowserPixelResult> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const rawW = img.naturalWidth || img.width || 64;
      const rawH = img.naturalHeight || img.height || 64;
      const scale = Math.min(1, maxEdge / Math.max(rawW, rawH));
      const w = Math.max(1, Math.round(rawW * scale));
      const h = Math.max(1, Math.round(rawH * scale));

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas 2d context unavailable'));
        return;
      }
      ctx.drawImage(img, 0, 0, w, h);
      const imgData = ctx.getImageData(0, 0, w, h);
      resolve({ width: w, height: h, data: Array.from(imgData.data) });
    };
    img.onerror = () => reject(new Error('Image element decoding failed'));
    img.src = dataUrl;
  });
}

async function decodeRasterWithPlaywright(
  fileBuf: Buffer,
  ext: string
): Promise<{ width: number; height: number; rgba: Buffer }> {
  let playwright: PlaywrightModuleLike;
  try {
    playwright = require('playwright') as PlaywrightModuleLike;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Raster decode failed for ${ext}: Playwright unavailable (${msg})`);
  }

  const mime = ext === '.webp' ? 'image/webp' : 'image/jpeg';
  const b64 = fileBuf.toString('base64');
  let browser: PlaywrightBrowser | null = null;

  try {
    browser = await playwright.chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
    });
    const page = await browser.newPage();
    const result = await page.evaluate(browserImageEvaluator, { dataUrl: `data:${mime};base64,${b64}`, maxEdge: 96 });
    return {
      width: result.width,
      height: result.height,
      rgba: Buffer.from(result.data)
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Raster decode failed for ${ext}: ${msg}`);
  } finally {
    if (browser) {
      try { await browser.close(); } catch { /* intentional best-effort cleanup */ }
    }
  }
}

export async function decodeRasterToPixels(filePath: string): Promise<{ width: number; height: number; rgba: Buffer }> {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`File not found: ${filePath}`);
  }

  const ext = path.extname(filePath).toLowerCase();
  const fileBuf = fs.readFileSync(filePath);

  if (ext === '.png') {
    const png = parsePngPixels(fileBuf);
    if (!png) throw new Error(`Raster decode failed for ${ext}: Invalid PNG chunk stream`);
    return { width: png.width, height: png.height, rgba: png.data };
  }

  return decodeRasterWithPlaywright(fileBuf, ext);
}
