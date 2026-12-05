/**
 * Loopback HTTP preview server and Playwright Chromium WebGL2 stage session helpers
 * for `threlte_video_renderer`.
 */

import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { candidateNodeModulesRoots } from './dep_loader';
import { resolveWebUiDir } from '../../deploy_utils';
import { getConfigValue, KONOHA_DIR, swallow } from '@konoha/kernel';

declare const window: {
  __loadEpisodeSpec?: (spec: unknown) => Promise<void> | void;
  __renderFrame?: (frameIndex: number, totalFrames: number, fps: number) => Promise<unknown> | unknown;
};

declare const document: {
  createElement: (tag: string) => { getContext: (kind: string) => unknown };
  querySelector: (selector: string) => unknown;
};

const STAGE_TIMEOUT_MS = 20000;
const LOCALHOST_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export const GPU_CHROMIUM_ARGS: readonly string[] = Object.freeze([
  '--enable-gpu',
  '--use-gl=egl',
  '--enable-webgl',
  '--ignore-gpu-blocklist',
  '--no-sandbox'
]);

export const IGPU_CHROMIUM_ARGS: readonly string[] = Object.freeze(
  process.platform === 'linux'
    ? ['--enable-gpu', '--use-gl=angle', '--use-angle=gl-egl', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox']
    : ['--enable-gpu', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox']
);

export const SWIFTSHADER_CHROMIUM_ARGS: readonly string[] = Object.freeze([
  '--use-gl=angle',
  '--use-angle=swiftshader',
  '--enable-webgl',
  '--no-sandbox'
]);

export function validatePngHeader(buffer: Buffer): boolean {
  return Buffer.isBuffer(buffer)
    && buffer.length >= 8
    && buffer[0] === 0x89
    && buffer[1] === 0x50
    && buffer[2] === 0x4e
    && buffer[3] === 0x47;
}

const STATIC_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json'
};

export interface PlaywrightRouteLike {
  request: () => { url: () => string };
  continue: () => Promise<void>;
  abort: () => Promise<void>;
}

export interface PlaywrightLocatorLike {
  count: () => Promise<number>;
  first: () => PlaywrightLocatorLike;
  screenshot: (opts: { type: 'png'; animations: 'disabled' }) => Promise<Buffer>;
}

export interface PlaywrightPageLike {
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  route: (pattern: string, handler: (route: PlaywrightRouteLike) => Promise<void> | void) => Promise<void>;
  goto: (url: string, opts?: { waitUntil?: string; timeout?: number }) => Promise<{ status: () => number } | null>;
  waitForFunction: <Arg>(fn: (arg: Arg) => unknown, arg: Arg, opts?: { timeout?: number }) => Promise<unknown>;
  evaluate: <Arg, Res>(fn: (arg: Arg) => Res, arg: Arg) => Promise<Res>;
  locator: (selector: string) => PlaywrightLocatorLike;
  screenshot: (opts: { type: 'png'; animations: 'disabled' }) => Promise<Buffer>;
}

export interface PlaywrightBrowserLike {
  newPage: (opts: { viewport: { width: number; height: number }; deviceScaleFactor: number }) => Promise<PlaywrightPageLike>;
  close: () => Promise<void>;
}

export interface PlaywrightLike {
  chromium: {
    launch: (opts: { headless: boolean; args: readonly string[]; executablePath?: string }) => Promise<PlaywrightBrowserLike>;
  };
}

export interface StageServerOptions {
  stageHtml?: string;
  webUiDir?: string;
  cacheDir?: string;
  chromePath?: string;
  timeoutMs?: number;
  canvasSelector?: string;
}

type SvelteKitMiddleware = (req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => unknown;

export function isLocalhostRouteUrl(rawUrl: string): boolean {
  const lower = String(rawUrl || '').trim().toLowerCase();
  if (lower.startsWith('data:') || lower.startsWith('blob:') || lower.startsWith('about:')) {
    return true;
  }
  try {
    const parsed = new URL(rawUrl);
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) return false;
    return LOCALHOST_HOSTS.has(parsed.hostname.toLowerCase());
  } catch (err) {
    swallow(err, 'threlte_video_server#isLocalhostRouteUrl');
    return false;
  }
}

function resolveThreeRoot(): string | null {
  try {
    return path.dirname(path.dirname(require.resolve('three')));
  } catch (err) {
    swallow(err, 'threlte_video_server#resolveThreeRoot');
  }
  for (const root of candidateNodeModulesRoots()) {
    const threePkg = path.join(root, 'three', 'package.json');
    if (fs.existsSync(threePkg)) return path.join(root, 'three');
  }
  return null;
}

function serveSafeStaticFile(res: http.ServerResponse, rootDir: string, relPath: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const candidate = path.resolve(resolvedRoot, relPath.replace(/^\/+/, ''));
  if (candidate !== resolvedRoot && !candidate.startsWith(resolvedRoot + path.sep)) {
    return false;
  }
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
    return false;
  }
  const mime = STATIC_MIME_TYPES[path.extname(candidate).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': mime });
  res.end(fs.readFileSync(candidate));
  return true;
}

function handleLocalStageApi(pathname: string, res: http.ServerResponse): boolean {
  if (pathname === '/api/v1/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return true;
  }
  if (pathname === '/api/v1/auth/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ authenticated: true, is_bootstrap: false, needs_initial_setup: false, requires_password_change: false }));
    return true;
  }
  if (pathname === '/api/v1/csrf') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ token: 'local-render', csrf_token: 'local-render' }));
    return true;
  }
  if (pathname === '/api/v1/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(': ok\n\n');
    return true;
  }
  if (pathname.startsWith('/api/v1/')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, status: 'ok' }));
    return true;
  }
  return false;
}

function resolveKonohaRepoRoot(): string {
  let cursor = __dirname;
  for (let i = 0; i < 6; i += 1) {
    if (fs.existsSync(path.join(cursor, 'package.json')) && fs.existsSync(path.join(cursor, 'assets'))) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return path.basename(path.resolve(__dirname, '..', '..')) === 'dist'
    ? path.resolve(__dirname, '..', '..', '..')
    : path.resolve(__dirname, '..', '..', '..', '..');
}

export function resolveEffectiveWebUiDir(webUiDir?: string): string {
  if (webUiDir && webUiDir.trim()) return path.resolve(webUiDir);
  const repoRoot = resolveKonohaRepoRoot();
  return resolveWebUiDir() || path.join(repoRoot, 'apps', 'web');
}

export async function loadOptionalSvelteKitHandler(webUiDir: string | null): Promise<SvelteKitMiddleware | null> {
  if (!webUiDir) return null;
  const handlerPath = path.join(webUiDir, 'build', 'handler.js');
  if (!fs.existsSync(handlerPath)) return null;
  try {
    let cacheBust = '';
    try {
      const mtime = Math.trunc(fs.statSync(handlerPath).mtimeMs);
      const adapterNodePath = path.join(webUiDir, 'build', 'adapter-node.js');
      const adapterMtime = fs.existsSync(adapterNodePath)
        ? Math.trunc(fs.statSync(adapterNodePath).mtimeMs)
        : mtime;
      cacheBust = `?v=${mtime}-${adapterMtime}`;
    } catch { /* use unversioned specifier if stat fails */ }
    const mod = await import(`${pathToFileURL(handlerPath).href}${cacheBust}`) as { handler?: SvelteKitMiddleware };
    return typeof mod.handler === 'function' ? mod.handler : null;
  } catch (err) {
    swallow(err, 'threlte_video_server#loadSvelteKitHandler');
    return null;
  }
}

export interface LoopbackServerOptions {
  webUiDir?: string;
  cacheDir?: string;
  skHandler?: SvelteKitMiddleware | null;
  beforeRequest?: (req: http.IncomingMessage, res: http.ServerResponse, pathname: string) => boolean;
  unavailableMessage?: string;
}

function resolveLoopbackVisualCacheDir(cacheDir?: string): string {
  if (cacheDir && cacheDir.trim()) return path.resolve(cacheDir);
  return path.join(KONOHA_DIR, 'cache', 'yamanaka-assets', 'visual');
}

function serveSafeCachedAsset(res: http.ServerResponse, cacheDir: string, rawRelPath: string): boolean {
  let relPath: string;
  try {
    relPath = decodeURIComponent(rawRelPath);
  } catch (err) {
    swallow(err, 'threlte_video_server#serveSafeCachedAssetDecode');
    return false;
  }
  if (!relPath || relPath.includes('..') || relPath.includes('\\')) {
    return false;
  }
  if (serveSafeStaticFile(res, cacheDir, relPath)) {
    return true;
  }
  if (path.basename(cacheDir) !== 'visual') {
    const nestedVisual = path.join(cacheDir, 'visual');
    if (fs.existsSync(nestedVisual) && serveSafeStaticFile(res, nestedVisual, relPath)) {
      return true;
    }
  }
  return false;
}

export async function startSvelteKitLoopbackServer(
  options: LoopbackServerOptions = {}
): Promise<{ server: http.Server; baseUrl: string }> {
  const repoRoot = resolveKonohaRepoRoot();
  const webUiDir = resolveEffectiveWebUiDir(options.webUiDir);
  const visualCacheDir = resolveLoopbackVisualCacheDir(options.cacheDir);
  const staticDir = path.join(webUiDir, 'static');
  const clientBuildDir = path.join(webUiDir, 'build', 'client');
  const assetsDir = path.join(repoRoot, 'assets');
  const threeDir = resolveThreeRoot();
  const skHandler = options.skHandler !== undefined
    ? options.skHandler
    : await loadOptionalSvelteKitHandler(webUiDir);
  const fallbackMsg = options.unavailableMessage
    || 'Threlte Web UI stage is unavailable; run `pnpm build:web`';

  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    if (options.beforeRequest && options.beforeRequest(req, res, pathname)) {
      return;
    }
    if (pathname.startsWith('/cached-assets/')) {
      if (serveSafeCachedAsset(res, visualCacheDir, pathname.slice('/cached-assets/'.length))) {
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Cached asset not found');
      return;
    }
    if (pathname.startsWith('/three/') && threeDir && serveSafeStaticFile(res, threeDir, pathname.slice('/three/'.length))) {
      return;
    }
    if (pathname.startsWith('/assets/') && serveSafeStaticFile(res, assetsDir, pathname.slice('/assets/'.length))) {
      return;
    }
    if (fs.existsSync(staticDir) && serveSafeStaticFile(res, staticDir, pathname)) {
      return;
    }
    if (pathname.startsWith('/api/v1/yamanaka/source-images/')) {
      const imageId = pathname.slice('/api/v1/yamanaka/source-images/'.length);
      if (threeDir && /^[a-zA-Z0-9_-]{3,80}\.(?:png|jpg|webp)$/.test(imageId)) {
        const sourcesDir = path.join(threeDir, 'yamanaka_sources');
        if (fs.existsSync(sourcesDir) && serveSafeStaticFile(res, sourcesDir, imageId)) {
          return;
        }
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Source image not found');
      return;
    }
    if (handleLocalStageApi(pathname, res)) {
      return;
    }
    if (pathname.startsWith('/_app/') && fs.existsSync(clientBuildDir) && serveSafeStaticFile(res, clientBuildDir, pathname)) {
      return;
    }
    if (skHandler) {
      skHandler(req, res, () => {
        if (fs.existsSync(clientBuildDir) && serveSafeStaticFile(res, clientBuildDir, pathname)) {
          return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`Not Found: ${pathname} route is not built in Web UI`);
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(fallbackMsg);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr !== null ? addr.port : 0;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

export async function startEpisodePreviewServer(
  options: StageServerOptions = {}
): Promise<{ server: http.Server; stageUrl: string }> {
  const webUiDir = resolveEffectiveWebUiDir(options.webUiDir);
  const skHandler = options.stageHtml ? null : await loadOptionalSvelteKitHandler(webUiDir);
  const { server, baseUrl } = await startSvelteKitLoopbackServer({
    webUiDir,
    cacheDir: options.cacheDir,
    skHandler,
    beforeRequest: options.stageHtml
      ? (_req, res, pathname) => {
          if (pathname !== '/3d/episode' && pathname !== '/') return false;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(options.stageHtml);
          return true;
        }
      : undefined,
    unavailableMessage: 'Threlte /3d/episode stage is unavailable; run `pnpm build:web` or provide stageUrl/stageHtml'
  });
  return { server, stageUrl: `${baseUrl}/3d/episode` };
}

export function ensurePlaywrightBrowsersPath(): void {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return;
  const defaultDir = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (fs.existsSync(defaultDir)) return;
  try {
    const realHome = os.userInfo?.()?.homedir || process.env.USERPROFILE || '';
    const realCache = path.join(realHome, '.cache', 'ms-playwright');
    if (realHome && fs.existsSync(realCache)) {
      process.env.PLAYWRIGHT_BROWSERS_PATH = realCache;
    }
  } catch (err) {
    swallow(err, 'threlte_video_server#ensurePlaywrightBrowsersPath');
  }
}

export function resolveChromeExecutable(chromePath?: string): string | undefined {
  const configured = getConfigValue('chrome_path');
  const candidate = chromePath
    || process.env.KONOHA_CHROME_PATH
    || (typeof configured === 'string' && configured ? configured : undefined);
  return candidate || undefined;
}

export async function probePageWebgl(page: PlaywrightPageLike): Promise<boolean> {
  return page.evaluate(() => {
    try {
      const probe = document.createElement('canvas');
      return Boolean(probe.getContext('webgl2') || probe.getContext('webgl'));
    } catch {
      return false;
    }
  }, null);
}

export async function openStageSession(
  playwright: PlaywrightLike,
  launchArgs: readonly string[],
  stageUrl: string,
  spec: unknown,
  width: number,
  height: number,
  options: StageServerOptions = {}
): Promise<{ browser: PlaywrightBrowserLike; page: PlaywrightPageLike }> {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : STAGE_TIMEOUT_MS;
  const executablePath = resolveChromeExecutable(options.chromePath);
  const browser = await playwright.chromium.launch({
    headless: true,
    args: [...launchArgs],
    ...(executablePath ? { executablePath } : {})
  });

  try {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    const pageErrors: string[] = [];
    page.on?.('pageerror', (err: unknown) => {
      if (err && pageErrors.length < 8) {
        pageErrors.push(err instanceof Error ? err.message : String(err));
      }
    });
    page.on?.('response', (res: unknown) => {
      const r = res as { status?: () => number; url?: () => string };
      const status = typeof r?.status === 'function' ? r.status() : 200;
      const url = typeof r?.url === 'function' ? r.url() : '';
      if (status >= 400 && isLocalhostRouteUrl(url) && pageErrors.length < 8) {
        pageErrors.push(`HTTP ${status} for ${url}`);
      }
    });
    page.on?.('requestfailed', (req: unknown) => {
      const q = req as { url?: () => string; failure?: () => { errorText?: string } | null };
      const url = typeof q?.url === 'function' ? q.url() : '';
      if (url && isLocalhostRouteUrl(url) && pageErrors.length < 8) {
        const reason = q.failure?.()?.errorText || 'failed';
        pageErrors.push(`Request failed (${reason}): ${url}`);
      }
    });
    await page.route('**', (route) => (isLocalhostRouteUrl(route.request().url()) ? route.continue() : route.abort()));

    const response = await page.goto(stageUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    if (response && response.status() >= 400) {
      throw new Error(`Threlte stage route returned HTTP ${response.status()} at ${stageUrl}`);
    }

    try {
      await page.waitForFunction(
        () => (typeof window.__loadEpisodeSpec === 'function' && typeof window.__renderFrame === 'function')
          || Boolean(document.querySelector('[data-testid="konoha-error-stage"]')),
        null,
        { timeout: timeoutMs }
      );
    } catch (waitErr) {
      const errDetail = pageErrors.length > 0 ? ` (page errors: ${pageErrors.join('; ')})` : '';
      const msg = waitErr instanceof Error ? waitErr.message : String(waitErr);
      throw new Error(`${msg}${errDetail}`);
    }

    const hasHooks = await page.evaluate(
      () => typeof window.__loadEpisodeSpec === 'function' && typeof window.__renderFrame === 'function',
      null
    );
    if (!hasHooks) {
      const errDetail = pageErrors.length > 0 ? ` (page errors: ${pageErrors.join('; ')})` : '';
      throw new Error(`Threlte stage route rendered error fallback without episode hooks at ${stageUrl}${errDetail}`);
    }

    const hasWebgl = await probePageWebgl(page);
    if (!hasWebgl) {
      throw new Error('Chromium WebGL/WebGL2 context initialization failed');
    }

    await page.evaluate(async (payload: unknown) => {
      if (typeof window.__loadEpisodeSpec !== 'function') {
        throw new Error('window.__loadEpisodeSpec is missing');
      }
      await window.__loadEpisodeSpec(payload);
    }, spec);

    return { browser, page };
  } catch (err) {
    try { await browser.close(); } catch (closeErr) { swallow(closeErr, 'threlte_video_server#openStageSessionClose'); }
    throw err;
  }
}

export async function captureCanvasPng(
  page: PlaywrightPageLike,
  customSelector?: string | readonly string[]
): Promise<Buffer> {
  if (!customSelector) {
    const stageLocator = page.locator('[data-testid="anime-episode-stage"], [data-testid="threlte-episode-stage"]');
    if (await stageLocator.count() > 0) {
      return await page.screenshot({ type: 'png', animations: 'disabled' });
    }
  }

  const selectors = Array.isArray(customSelector)
    ? customSelector
    : customSelector
      ? [customSelector]
      : [
          '[data-testid="anime-episode-stage"] canvas',
          '[data-testid="threlte-episode-stage"] canvas',
          '[data-testid="threlte-episode-canvas"]',
          'main canvas',
          '#c',
          'canvas'
        ];

  for (const selector of selectors) {
    const locator = page.locator(selector);
    if (await locator.count() > 0) {
      return await locator.first().screenshot({ type: 'png', animations: 'disabled' });
    }
  }
  return await page.screenshot({ type: 'png', animations: 'disabled' });
}

export async function closeEpisodeResources(
  browser: PlaywrightBrowserLike | null,
  previewServer: http.Server | null
): Promise<void> {
  if (browser) {
    try { await browser.close(); } catch (err) { swallow(err, 'threlte_video_server#browserClose'); }
  }
  if (previewServer) {
    try {
      const closable = previewServer as http.Server & { closeAllConnections?: () => void };
      if (typeof closable.closeAllConnections === 'function') closable.closeAllConnections();
      previewServer.close();
    } catch (err) {
      swallow(err, 'threlte_video_server#serverClose');
    }
  }
}
