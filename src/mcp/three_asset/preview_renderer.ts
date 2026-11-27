/**
 * Headless 3D Asset Preview Renderer using Playwright and the declarative Threlte `/3d/preview` route.
 * Renders preview PNGs of exported GLB models at the requested output size without raw Three.js renderers.
 */

import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { resolveStageCompute } from './compute_selector';
import {
  GPU_CHROMIUM_ARGS,
  IGPU_CHROMIUM_ARGS,
  SWIFTSHADER_CHROMIUM_ARGS,
  captureCanvasPng,
  closeEpisodeResources,
  ensurePlaywrightBrowsersPath,
  isLocalhostRouteUrl,
  loadOptionalSvelteKitHandler,
  probePageWebgl,
  resolveChromeExecutable,
  resolveEffectiveWebUiDir,
  startSvelteKitLoopbackServer,
  validatePngHeader,
  type PlaywrightBrowserLike,
  type PlaywrightLike
} from './threlte_video_server';
import { swallow } from '../../swallowed_error';

declare const window: {
  __READY__?: unknown;
  __ERROR__?: unknown;
};

const PREVIEW_CANVAS_SELECTORS: readonly string[] = Object.freeze([
  '[data-testid="threlte-glb-preview-stage"] canvas',
  'canvas'
]);

export interface PreviewRenderOptions {
  width?: unknown;
  height?: unknown;
  timeoutMs?: unknown;
  computeMode?: unknown;
  preferredBackend?: unknown;
  hardwareOverrides?: Record<string, unknown>;
  webUiDir?: string;
  previewUrl?: string;
  chromePath?: string;
  playwright?: PlaywrightLike;
  [key: string]: unknown;
}

export interface PreviewRenderResult {
  previewPath: string | null;
  bytes?: number;
  width?: number;
  height?: number;
  error?: string;
}

function resolvePreviewSize(options: Record<string, unknown> = {}): { width: number; height: number } {
  const width = Math.max(64, Math.min(8192, Math.round(Number(options.width) || 512)));
  const height = Math.max(64, Math.min(8192, Math.round(Number(options.height) || 512)));
  return { width, height };
}

function resolvePreviewMode(options: PreviewRenderOptions): 'gpu' | 'igpu' | 'cpu' {
  const requested = String(options.computeMode || '').trim().toLowerCase();
  if (!requested || requested === 'cpu') return 'cpu';
  const mode = resolveStageCompute(requested, options as Record<string, unknown>).effectiveMode;
  return mode === 'gpu' ? 'gpu' : mode === 'igpu' ? 'igpu' : 'cpu';
}

async function capturePreviewWithArgs(
  playwright: PlaywrightLike,
  launchArgs: readonly string[],
  opts: { previewUrl: string; outWidth: number; outHeight: number; timeoutMs: number; chromePath?: string }
): Promise<Buffer> {
  const executablePath = resolveChromeExecutable(opts.chromePath);
  const browser: PlaywrightBrowserLike = await playwright.chromium.launch({
    headless: true,
    args: [...launchArgs],
    ...(executablePath ? { executablePath } : {})
  });
  try {
    const page = await browser.newPage({
      viewport: { width: opts.outWidth, height: opts.outHeight },
      deviceScaleFactor: 1
    });
    await page.route('**', (route) => (isLocalhostRouteUrl(route.request().url()) ? route.continue() : route.abort()));

    const response = await page.goto(opts.previewUrl, { waitUntil: 'domcontentloaded', timeout: opts.timeoutMs });
    if (response && response.status() >= 400) {
      throw new Error(`Threlte /3d/preview route returned HTTP ${response.status()} at ${opts.previewUrl}`);
    }

    const hasWebgl = await probePageWebgl(page);
    if (!hasWebgl) {
      throw new Error('Chromium WebGL/WebGL2 context initialization failed');
    }

    await page.waitForFunction(
      () => window.__READY__ === true || Boolean(window.__ERROR__),
      null,
      { timeout: opts.timeoutMs }
    );
    const clientError = await page.evaluate(() => window.__ERROR__, null);
    if (clientError) {
      throw new Error(`Threlte /3d/preview GLB load error: ${String(clientError)}`);
    }

    return await captureCanvasPng(page, PREVIEW_CANVAS_SELECTORS);
  } finally {
    await closeEpisodeResources(browser, null);
  }
}

async function capturePreviewPng(
  playwright: PlaywrightLike,
  previewMode: 'gpu' | 'igpu' | 'cpu',
  opts: { previewUrl: string; outWidth: number; outHeight: number; timeoutMs: number; chromePath?: string }
): Promise<Buffer> {
  if (previewMode === 'cpu') {
    return capturePreviewWithArgs(playwright, SWIFTSHADER_CHROMIUM_ARGS, opts);
  }
  const primaryArgs = previewMode === 'igpu' ? IGPU_CHROMIUM_ARGS : GPU_CHROMIUM_ARGS;
  try {
    return await capturePreviewWithArgs(playwright, primaryArgs, opts);
  } catch (err) {
    swallow(err, 'preview_renderer#gpuCaptureFallback');
    return capturePreviewWithArgs(playwright, SWIFTSHADER_CHROMIUM_ARGS, opts);
  }
}

async function renderPreview(
  glbPath: string,
  outDir: string,
  name: string,
  options: PreviewRenderOptions = {}
): Promise<PreviewRenderResult> {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 10000;
  const { width: outWidth, height: outHeight } = resolvePreviewSize(options as Record<string, unknown>);
  const previewMode = resolvePreviewMode(options);

  if (!glbPath || !fs.existsSync(glbPath)) {
    return { previewPath: null, error: 'GLB file does not exist' };
  }
  if (options.previewUrl && !isLocalhostRouteUrl(options.previewUrl)) {
    return { previewPath: null, error: `Refusing non-localhost previewUrl: ${options.previewUrl}` };
  }

  let server: http.Server | null = null;
  try {
    let previewUrl = options.previewUrl || '';
    if (!previewUrl) {
      const webUiDir = resolveEffectiveWebUiDir(options.webUiDir);
      const skHandler = await loadOptionalSvelteKitHandler(webUiDir);
      if (!skHandler) {
        throw new Error(
          `Threlte /3d/preview stage is unavailable (missing ${path.join(webUiDir, 'build', 'handler.js')}); run \`pnpm build:web\``
        );
      }
      const glbBuffer = fs.readFileSync(glbPath);
      const started = await startSvelteKitLoopbackServer({
        webUiDir,
        skHandler,
        beforeRequest: (_req, res, pathname) => {
          if (pathname !== '/model.glb') return false;
          res.writeHead(200, { 'Content-Type': 'model/gltf-binary' });
          res.end(glbBuffer);
          return true;
        }
      });
      server = started.server;
      previewUrl = `${started.baseUrl}/3d/preview?glb=/model.glb`;
    }

    ensurePlaywrightBrowsersPath();
    const playwright = options.playwright || (require('playwright') as PlaywrightLike);
    const pngBuf = await capturePreviewPng(playwright, previewMode, {
      previewUrl,
      outWidth,
      outHeight,
      timeoutMs,
      chromePath: options.chromePath
    });

    if (!validatePngHeader(pngBuf)) {
      throw new Error('Screenshot did not produce valid PNG magic bytes');
    }
    if (!fs.existsSync(outDir)) {
      fs.mkdirSync(outDir, { recursive: true });
    }
    const previewPath = path.join(outDir, `${name}.preview.png`);
    fs.writeFileSync(previewPath, pngBuf);
    return { previewPath, bytes: pngBuf.length, width: outWidth, height: outHeight };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    process.stderr.write(
      `[preview_renderer] Preview generation notice: ${detail}. Proceeding without thumbnail.\n`
    );
    return { previewPath: null, error: detail };
  } finally {
    await closeEpisodeResources(null, server);
  }
}

export { renderPreview, resolvePreviewSize, validatePngHeader };
