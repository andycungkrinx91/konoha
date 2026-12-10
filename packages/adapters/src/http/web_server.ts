'use strict';

/**
 * Konoha Web UI server: HTTP request routing, session/CSRF token rotation,
 * SvelteKit handler loading, and SSE broadcast plumbing.
 */

import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import type { IncomingMessage, ServerResponse } from 'http';
import { auth as webAuth, getConfigValue, loadBinLib, sessionToken } from '@konoha/kernel';
import { requireHostModule } from '../host_bridges.js';
import { resolveAdaptersRepoRoot } from '../repo_root.js';

const deployUtils = requireHostModule<{ resolveWebUiDir: () => string | null }>('deploy_utils');
const { generateSessionToken, persistSessionToken, readPersistedTokenAgeMs } = sessionToken;
const authController = require('./web/controllers/auth_controller') as typeof import('./web/controllers/auth_controller');
const coreController = require('./web/controllers/core_controller') as typeof import('./web/controllers/core_controller');
const sdlcController = require('./web/controllers/sdlc_controller') as typeof import('./web/controllers/sdlc_controller');
const common = require('./web/controllers/common') as typeof import('./web/controllers/common');

type WebRoutesFn = (req: IncomingMessage, res: ServerResponse, ctx: WebServerContext, parsedUrl: URL, ...rest: unknown[]) => Promise<boolean>;
type AnyController2 = Record<string, unknown>;
function loadSkillsController(): AnyController2 {
  return _loadController(['./web/controllers/skills_controller', '../src/web/controllers/skills_controller']);
}
function loadServicesController(): AnyController2 {
  return _loadController(['./web/controllers/services_controller', '../src/web/controllers/services_controller']);
}
const skillsController = {
  handleSkillsRoutes: (req: IncomingMessage, res: ServerResponse, ctx: WebServerContext, parsedUrl: URL, ...rest: unknown[]) =>
    (loadSkillsController().handleSkillsRoutes as WebRoutesFn)(req, res, ctx, parsedUrl, ...rest)
};
const servicesController = {
  handleServicesRoutes: (req: IncomingMessage, res: ServerResponse, ctx: WebServerContext, parsedUrl: URL, ...rest: unknown[]) =>
    (loadServicesController().handleServicesRoutes as WebRoutesFn)(req, res, ctx, parsedUrl, ...rest)
};
const staticFiles = require('./web/static_files') as typeof import('./web/static_files');
const uiSecurityHeaders = require('./web/ui_security_headers') as typeof import('./web/ui_security_headers');

const pathsLib = loadBinLib('paths') as { UI_PORT: number };
const { UI_PORT } = pathsLib;
const { MAX_BODY_BYTES, sendJson, getClientSessionId } = common;
const { WEB_UI_DIR, getDistDir, serveAssetFile, serveDistFile } = staticFiles;
const { applyUiSecurityHeaders } = uiSecurityHeaders;

// Controllers that are still plain CommonJS live in src/, not dist/, so a static
// require compiled into dist/web_server.js would miss them. Resolve lazily the
// same way hitl_picker_server.ts / model_router.ts do.
type AnyController = Record<string, unknown>;

function _loadController(candidates: string[]): AnyController {
  for (const candidate of candidates) {
    try { return require(candidate) as AnyController; } catch { /* try next layout */ }
  }
  throw new Error(`Cannot load controller module (tried ${candidates.join(', ')})`);
}

function loadActivityController(): AnyController {
  return _loadController(['./web/controllers/activity_controller', '../src/web/controllers/activity_controller']);
}

function loadHitlController(): AnyController {
  return _loadController(['./web/controllers/hitl_controller', '../src/web/controllers/hitl_controller']);
}

let _model3DController: AnyController | null = null;
let _model3DRefineController: AnyController | null = null;
let _yamanakaStudioController: AnyController | null = null;

function getModel3DController(): AnyController {
  if (!_model3DController) {
    _model3DController = _loadController(['./web/controllers/model_3d_controller', '../src/web/controllers/model_3d_controller']);
  }
  return _model3DController;
}

function getModel3DRefineController(): AnyController {
  if (!_model3DRefineController) {
    _model3DRefineController = _loadController(['./web/controllers/model3d_refine_controller', '../src/web/controllers/model3d_refine_controller']);
  }
  return _model3DRefineController;
}

function getYamanakaStudioController(): AnyController {
  if (!_yamanakaStudioController) {
    _yamanakaStudioController = _loadController(['./web/controllers/yamanaka_studio_controller', '../src/web/controllers/yamanaka_studio_controller']);
  }
  return _yamanakaStudioController;
}

function _extractHostWithoutPort(rawHost: unknown): string {
  if (!rawHost) return '';
  const hStr = String(rawHost).trim().toLowerCase();
  if (hStr.startsWith('[')) {
    const endBracket = hStr.indexOf(']');
    return endBracket !== -1 ? hStr.slice(0, endBracket + 1) : hStr;
  }
  return hStr.split(':')[0];
}

function _isHostAllowed(hostWithoutPort: string): boolean {
  if (['127.0.0.1', 'localhost', '::1', '[::1]'].includes(hostWithoutPort)) return true;
  return false;
}

// The HITL picker is a capability URL a human opens from a link: no cookie jar,
// no CSRF header. Its controller verifies a per-gate HMAC signature instead, so
// the route is exempt from both checks here and enforces its own.
const CAPABILITY_ROUTES = new Set(['/api/v1/hitl/picker', '/api/v1/hitl/verdict']);

export interface WebServerContext extends Record<string, unknown> {
  port: number;
  host: string;
  sessionToken: string;
  tokenRotatedAt: number;
  previousSessionToken: string | null;
  previousTokenExpiresAt: number;
  tokenTtlMs: number;
  sseClients: Set<ServerResponse>;
  systemMetrics: { _lastCpuTimes: { idle: number; total: number } | null; _lastCpuUsage: { user: number; system: number } | null; _lastHrtime: bigint };
  broadcastEvent: (type: string, data: unknown) => void;
  getSvelteKitHandler: () => Promise<SvelteKitHandler | null>;
  didSvelteKitFailToLoad: () => boolean;
}

interface SvelteKitHandler {
  (req: IncomingMessage, res: ServerResponse, next: () => void): unknown;
}

interface AuthCheckResult {
  ok: boolean;
  status?: number;
  error?: string;
  requires_login?: boolean;
  requires_password_change?: boolean;
}

const MAX_IMAGE_UPLOAD_BODY_BYTES = 24 * 1024 * 1024;
const MAX_YAMANAKA_SOURCE_IMAGE_BODY_BYTES = 10 * 1024 * 1024;
const MAX_YAMANAKA_STORY_BODY_BYTES = 8 * 1024 * 1024;

function resolveEarlyMaxBodyBytes(pathname: string): number {
  if (pathname === '/api/v1/3d/upload-image') return MAX_IMAGE_UPLOAD_BODY_BYTES;
  if (pathname === '/api/v1/yamanaka/source-images') return MAX_YAMANAKA_SOURCE_IMAGE_BODY_BYTES;
  if (pathname === '/api/v1/yamanaka/storyboard/generate' || pathname === '/api/v1/yamanaka/anime/generate') {
    return MAX_YAMANAKA_STORY_BODY_BYTES;
  }
  return MAX_BODY_BYTES;
}

function _verifyApiAuthentication(req: IncomingMessage, pathname: string, method: string, ctx: WebServerContext): AuthCheckResult {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && pathname.startsWith('/api/v1/') && !CAPABILITY_ROUTES.has(pathname)) {
    if (pathname !== '/api/v1/auth/login') {
      const tokenHeader = req.headers['x-konoha-web-token'];
      // Double-submit: a session/master token proves both, a derived CSRF token proves
      // only same-origin access and still has to pass the auth gate below.
      const csrfOk = isValidSessionToken(tokenHeader, ctx) || isValidCsrfToken(tokenHeader, ctx);
      if (!tokenHeader || !csrfOk) {
        return { ok: false, status: 403, error: 'Forbidden: Invalid or missing X-Konoha-Web-Token CSRF header' };
      }
    }
  }

  // setup-password is the only credential write reachable without a session; it is a
  // no-op (403) unless is_bootstrap is true (src/auth.js#setupInitialPassword).
  // `/api/v1/token` is deliberately NOT public: it hands back the master token, so an
  // open route let any local process mint credentials without knowing the password.
  // `/api/v1/csrf` stays reachable before login, but returns a derived CSRF token rather
  // than the credential, so it cannot be used to authenticate a read.
  const isPublicApi = ['/api/v1/health', '/api/v1/csrf', '/api/v1/auth/login', '/api/v1/auth/status', '/api/v1/auth/session', '/api/v1/auth/setup-password'].includes(pathname);
  if (!pathname.startsWith('/api/v1/') || isPublicApi) return { ok: true };

  const sessionId = getClientSessionId(req);
  const session = sessionId ? webAuth.getSession(sessionId) : null;
  const hasMasterToken = isValidSessionToken(req.headers['x-konoha-web-token'], ctx);

  if (CAPABILITY_ROUTES.has(pathname)) return { ok: true };

  // Loopback used to bypass this, so any local process with a non-browser User-Agent
  // read `/agents`, `/tasks`, `/bridges` and `/telegram/config` with no credential.
  // A session or the master token is now required whatever the caller's address.
  if (!session && !hasMasterToken) return { ok: false, status: 401, error: 'Unauthorized: Authentication required', requires_login: true };

  if (session && session.isBootstrap && pathname !== '/api/v1/auth/change-password' && pathname !== '/api/v1/auth/logout') {
    return { ok: false, status: 403, error: 'Mandatory password change required before normal dashboard access', requires_password_change: true };
  }
  return { ok: true };
}

async function _dispatchApiControllers(req: IncomingMessage, res: ServerResponse, ctx: WebServerContext, route: { parsedUrl: URL; pathname: string; method: string }): Promise<boolean> {
  const { parsedUrl, pathname, method } = route;
  const activityControllerMod = loadActivityController();
  const hitlControllerMod = loadHitlController();
  if (await authController.handleAuthRoutes(req, res, ctx, parsedUrl, pathname, method)) return true;
  if (await coreController.handleCoreRoutes(req, res, ctx, parsedUrl, pathname, method)) return true;
  if (await (activityControllerMod.handleActivityRoutes as typeof coreController.handleCoreRoutes)(req, res, ctx, parsedUrl, pathname, method)) return true;
  if (await skillsController.handleSkillsRoutes(req, res, ctx, parsedUrl, pathname, method)) return true;
  if (await sdlcController.handleSdlcRoutes(req, res, ctx, parsedUrl, pathname, method)) return true;
  if (await (hitlControllerMod.handleHitlRoutes as (r: IncomingMessage, s: ServerResponse, c: WebServerContext, rt: { parsedUrl: URL; pathname: string; method: string }) => Promise<boolean>)(req, res, ctx, route)) return true;
  if (await servicesController.handleServicesRoutes(req, res, ctx, parsedUrl, pathname, method)) return true;
  if (pathname.startsWith('/api/v1/3d') || pathname.startsWith('/api/v1/model3d')) {
    const m3d = getModel3DController();
    const m3dRefine = getModel3DRefineController();
    if (await (m3d.handleModel3DRoutes as (r: IncomingMessage, s: ServerResponse, c: WebServerContext, p: URL, pn: string, m: string) => Promise<boolean>)(req, res, ctx, parsedUrl, pathname, method)) return true;
    if (await (m3dRefine.routeRefineForkRequests as (r: IncomingMessage, s: ServerResponse, c: WebServerContext, pn: string, m: string) => Promise<boolean>)(req, res, ctx, pathname, method)) return true;
  }
  if (pathname.startsWith('/api/v1/yamanaka')) {
    const yamanakaStudio = getYamanakaStudioController();
    if (await (yamanakaStudio.handleYamanakaStudioRoutes as WebRoutesFn)(req, res, ctx, parsedUrl, pathname, method)) return true;
  }

  const error_id = 'err_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  return sendJson(res, 404, {
    status: 404, code: 'NOT_FOUND',
    message: `API endpoint '${method} ${pathname}' not found.`,
    error: `API endpoint '${method} ${pathname}' not found.`,
    error_id
  });
}

async function handleWebServerRequest(req: IncomingMessage, res: ServerResponse, ctx: WebServerContext): Promise<unknown> {
  (req as IncomingMessage & { _res?: ServerResponse | null })._res = res;
  const { port, host, sessionToken, getSvelteKitHandler } = ctx;
  const urlHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(req.url || '/', 'http://' + urlHost + ':' + port);
  } catch {
    return sendJson(res, 400, { error: 'Bad Request: Malformed request URL' });
  }
  const pathname = parsedUrl.pathname;
  const method = (req.method || 'GET').toUpperCase();

  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    const rawCl = req.headers['content-length'];
    const earlyMaxBytes = resolveEarlyMaxBodyBytes(pathname);
    if (rawCl !== undefined && parseInt(rawCl, 10) > earlyMaxBytes) {
      return sendJson(res, 413, { error: `Request body exceeds ${Math.round(earlyMaxBytes / (1024 * 1024))} MiB limit` });
    }
  }

  const hostWithoutPort = _extractHostWithoutPort(req.headers['host']);
  if (!_isHostAllowed(hostWithoutPort)) {
    return sendJson(res, 403, { error: 'Forbidden: Invalid or untrusted Host header' });
  }

  applyUiSecurityHeaders(res);

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Konoha-Web-Token, Authorization'
    });
    return res.end();
  }

  if (pathname.startsWith('/api/')) {
    resolveOrRotateTokenState(ctx);
    const apiAuth = _verifyApiAuthentication(req, pathname, method, ctx);
    if (!apiAuth.ok) {
      const payload: Record<string, unknown> = { error: apiAuth.error };
      if (apiAuth.requires_login) payload.requires_login = true;
      if (apiAuth.requires_password_change) payload.requires_password_change = true;
      return sendJson(res, apiAuth.status || 500, payload);
    }
    return await _dispatchApiControllers(req, res, ctx, { parsedUrl, pathname, method });
  }

  if (pathname.startsWith('/assets/') && serveAssetFile(res, pathname)) return;

  const skHandler = await getSvelteKitHandler();
  if (skHandler && !pathname.startsWith('/api/')) {
    if (!req.headers.cookie || !req.headers.cookie.includes('konoha-web-token=')) {
      req.headers.cookie = (req.headers.cookie ? req.headers.cookie + '; ' : '') + 'konoha-web-token=' + sessionToken;
    }
    return skHandler(req, res, () => {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
    });
  }

  // A build that exists but failed to import must not answer 200 with a placeholder:
  // that hides a broken deploy behind a page that looks like a slow start.
  if (typeof ctx.didSvelteKitFailToLoad === 'function' && ctx.didSvelteKitFailToLoad() && !pathname.startsWith('/api/')) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '5' });
    return res.end('Web UI build failed to load. Check the server log and rebuild with `konoha ui build`.');
  }

  serveDistFile(res, pathname, port);
}

const TOKEN_ROTATION_TTL_MS = Number.parseInt(process.env.KONOHA_WEB_TOKEN_TTL_MS || '', 10) || Number(getConfigValue('web_token_ttl_ms'));
const TOKEN_GRACE_WINDOW_MS = Number.parseInt(process.env.KONOHA_WEB_TOKEN_GRACE_MS || '', 10) || Number(getConfigValue('web_token_grace_ms'));

/**
 * A CSRF token is proof that the caller can read a same-origin response, which is what
 * defeats a cross-site form post. It must NOT be the auth credential: `/api/v1/csrf` is
 * reachable before login, so handing back the master token there let any local process
 * mint credentials (H-2). Deriving it from the session token keeps the double-submit
 * property — it rotates with the token and is useless without the server secret — while
 * `isValidSessionToken` never accepts it as auth.
 */
function deriveCsrfToken(sessionToken: string | null | undefined): string {
  if (!sessionToken) return '';
  return crypto.createHmac('sha256', String(sessionToken)).update('konoha-csrf-v1').digest('hex').slice(0, 32);
}

function isValidCsrfToken(candidate: unknown, ctx: Partial<WebServerContext> | null): boolean {
  if (!candidate || typeof candidate !== 'string') return false;
  const state = ctx || {} as Partial<WebServerContext>;
  const current = deriveCsrfToken(state.sessionToken);
  if (current && candidate === current) return true;
  if (state.previousSessionToken) {
    const previous = deriveCsrfToken(state.previousSessionToken);
    if (previous && candidate === previous && Date.now() < (state.previousTokenExpiresAt || 0)) return true;
  }
  return false;
}

interface TokenState {
  sessionToken: string;
  tokenRotatedAt: number;
  previousSessionToken: string | null;
  previousTokenExpiresAt: number;
}

function resolveInitialTokenState(customToken: string | undefined, explicitToken: boolean): TokenState {
  if (explicitToken && customToken) {
    persistSessionToken(customToken);
    return { sessionToken: customToken, tokenRotatedAt: Date.now(), previousSessionToken: null, previousTokenExpiresAt: 0 };
  }
  const persisted = readPersistedTokenAgeMs();
  if (persisted && persisted.ageMs < TOKEN_ROTATION_TTL_MS) {
    return { sessionToken: persisted.token, tokenRotatedAt: Date.now() - persisted.ageMs, previousSessionToken: null, previousTokenExpiresAt: 0 };
  }
  const generated = generateSessionToken();
  persistSessionToken(generated);
  return { sessionToken: generated, tokenRotatedAt: Date.now(), previousSessionToken: null, previousTokenExpiresAt: 0 };
}

function rotateSessionToken(state: TokenState): string {
  const nextToken = generateSessionToken();
  state.previousSessionToken = state.sessionToken;
  state.previousTokenExpiresAt = Date.now() + TOKEN_GRACE_WINDOW_MS;
  state.sessionToken = nextToken;
  state.tokenRotatedAt = Date.now();
  persistSessionToken(nextToken);
  return nextToken;
}

function resolveOrRotateTokenState(state: TokenState | null | undefined): TokenState | null | undefined {
  if (!state || !state.sessionToken) return state;
  if (Date.now() - state.tokenRotatedAt < TOKEN_ROTATION_TTL_MS) return state;
  rotateSessionToken(state);
  if (typeof (state as WebServerContext).onTokenRotated === 'function') {
    try { ((state as WebServerContext).onTokenRotated as (t: string) => void)(String(state.sessionToken)); } catch { /* broadcast is best-effort */ }
  }
  return state;
}

function isValidSessionToken(candidate: unknown, ctx: Partial<WebServerContext> | null): boolean {
  if (!candidate || typeof candidate !== 'string') return false;
  const state = ctx || {} as Partial<WebServerContext>;
  if (candidate === state.sessionToken) return true;
  return Boolean(state.previousSessionToken)
    && candidate === state.previousSessionToken
    && Date.now() < (state.previousTokenExpiresAt || 0);
}

function scheduleTokenRotation(ctx: TokenState): NodeJS.Timeout {
  const intervalMs = Math.min(TOKEN_ROTATION_TTL_MS, 30 * 60 * 1000);
  const timer = setInterval(() => resolveOrRotateTokenState(ctx), intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}

async function _loadSvelteKitModule(handlerPath: string): Promise<SvelteKitHandler | null> {
  try {
    const buildDir = path.dirname(handlerPath);
    const buildPkgPath = path.join(buildDir, 'package.json');
    if (!fs.existsSync(buildPkgPath)) fs.writeFileSync(buildPkgPath, '{\n  "type": "module"\n}\n');
    const appWebDir = path.dirname(buildDir);
    const appWebPkg = path.join(appWebDir, 'package.json');
    if (!fs.existsSync(appWebPkg)) fs.writeFileSync(appWebPkg, '{\n  "name": "konoha-web",\n  "type": "module",\n  "private": true\n}\n');
    const { pathToFileURL } = require('url') as typeof import('url');
    const mod = await import(pathToFileURL(handlerPath).href) as { handler?: SvelteKitHandler };
    return mod.handler || null;
  } catch (err) {
    // A build that exists but cannot be imported must not fall through to the
    // "Frontend initializing…" page with HTTP 200: that makes a broken build look like a
    // slow one. Record it so the request path can answer 503 instead.
    const { swallow } = require('@konoha/kernel');
    swallow(err, 'web_server#loadSvelteKitModule', { fatal: true });
    return null;
  }
}

function _onServerError(err: Error, res: ServerResponse): void {
  process.stderr.write(`[konoha ui] Unhandled error: ${err.message}\n`);
  if (!res.headersSent) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Internal Server Error' }));
  }
}

function _broadcastSseEvent(sseClients: Set<ServerResponse>, type: string, data: unknown): void {
  const payload = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    try { client.write(payload); } catch (_) { sseClients.delete(client); }
  }
}

export interface WebServerInstance {
  server: http.Server;
  port: number;
  host: string;
  token: string;
  getToken: () => string;
  broadcastEvent: (type: string, data: unknown) => void;
  ctx: WebServerContext;
  start: () => Promise<StartResult>;
  stop: () => Promise<void>;
}

export interface StartResult {
  port: number;
  host: string;
  token: string;
  url: string;
  ctx?: WebServerContext;
  server: http.Server;
  instance: WebServerInstance;
  stop: () => Promise<void>;
}

function _syncBoundPort(instance: WebServerInstance | undefined, server: http.Server, fallbackPort: number): number {
  const addr = server.address();
  const boundPort = typeof addr === 'object' && addr !== null ? addr.port : fallbackPort;
  if (!instance) return boundPort;
  instance.port = boundPort;
  if (!instance.ctx) return boundPort;
  instance.ctx.port = boundPort;
  instance.ctx.PORT = boundPort;
  return boundPort;
}

function _startServer(server: http.Server, port: number, host: string, sessionToken: string, instance: WebServerInstance): Promise<StartResult> {
  return new Promise((resolve, reject) => {
    const onListenError = (err: Error): void => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = (): void => {
      server.removeListener('error', onListenError);
      server.on('error', (err: Error) => {
        const { swallow } = require('@konoha/kernel');
        swallow(err, 'web_server#runtime', { fatal: true });
      });
      const boundPort = _syncBoundPort(instance, server, port);
      resolve({
        port: boundPort,
        host,
        token: sessionToken,
        // The token is not put in the URL: a printed or logged URL keeps it in shell
        // history and terminal scrollback, and `getToken()` already exposes it to callers.
        url: `http://${host}:${boundPort}`,
        // Exposed so a caller can reach the live context (rotation hooks, broadcastEvent)
        // instead of holding a stale copy of the token.
        ctx: instance && instance.ctx ? instance.ctx : undefined,
        server,
        instance,
        stop: instance ? instance.stop : () => new Promise<void>(r => server.close(() => r()))
      });
    };
    server.once('error', onListenError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

export interface CreateWebServerOptions {
  port?: number;
  host?: string;
  token?: string;
  version?: string;
}

function resolveServerVersion(explicitVersion?: string): string {
  if (explicitVersion && explicitVersion.trim()) {
    return explicitVersion.trim().replace(/^v+/, '');
  }
  const { swallow } = require('@konoha/kernel') as { swallow: (err: unknown, ctx: string) => void };
  const candidates = [path.join(resolveAdaptersRepoRoot(__dirname), 'package.json')];
  let cursor = path.resolve(__dirname);
  for (let depth = 0; depth < 8; depth += 1) {
    candidates.push(path.join(cursor, 'package.json'));
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  const seen = new Set<string>();
  for (const pkgPath of candidates) {
    const normalized = path.normalize(pkgPath);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    if (!fs.existsSync(normalized)) continue;
    try {
      const pkg = JSON.parse(fs.readFileSync(normalized, 'utf8')) as { name?: string; version?: string };
      // Skip internal workspace packages (e.g. @konoha/adapters version 0.0.0) and resolve the root konoha-mcp manifest.
      if (pkg.name === 'konoha-mcp' && pkg.version) {
        return String(pkg.version).replace(/^v+/, '');
      }
      if (!pkg.name?.startsWith('@konoha/') && pkg.version && pkg.version !== '0.0.0') {
        return String(pkg.version).replace(/^v+/, '');
      }
    } catch (err) {
      swallow(err, 'web_server#resolveServerVersion');
    }
  }
  const formatMod = loadBinLib('format') as { getCliVersion: () => string };
  return String(formatMod.getCliVersion()).replace(/^v+/, '');
}

function createWebServer(options: CreateWebServerOptions = {}): WebServerInstance {
  const port = options.port !== undefined ? options.port : UI_PORT;
  const host = options.host || '127.0.0.1';
  const tokenState = resolveInitialTokenState(options.token, Boolean(options.token));
  const sseClients = new Set<ServerResponse>();
  const systemMetrics = { _lastCpuTimes: null, _lastCpuUsage: null, _lastHrtime: process.hrtime.bigint() };

  const broadcastEvent = (type: string, data: unknown): void => _broadcastSseEvent(sseClients, type, data);

  let svelteKitHandler: SvelteKitHandler | null = null;
  let svelteKitLoadFailed = false;

  async function getSvelteKitHandler(): Promise<SvelteKitHandler | null> {
    if (svelteKitHandler) return svelteKitHandler;
    const resolvedWebDir = deployUtils.resolveWebUiDir() || WEB_UI_DIR;
    const svelteKitHandlerPath = path.join(resolvedWebDir, 'build', 'handler.js');
    if (fs.existsSync(svelteKitHandlerPath) && process.env.KONOHA_UI_ROUTER !== 'legacy') {
      svelteKitHandler = await _loadSvelteKitModule(svelteKitHandlerPath);
      // The build is present but unloadable: a real fault, not an absent frontend.
      if (!svelteKitHandler) svelteKitLoadFailed = true;
    }
    return svelteKitHandler;
  }

  function didSvelteKitFailToLoad(): boolean {
    return svelteKitLoadFailed;
  }

  const serverVersion = resolveServerVersion(options.version);

  const ctx = {
    port,
    host,
    sessionToken: tokenState.sessionToken,
    tokenRotatedAt: tokenState.tokenRotatedAt,
    previousSessionToken: tokenState.previousSessionToken,
    previousTokenExpiresAt: tokenState.previousTokenExpiresAt,
    tokenTtlMs: TOKEN_ROTATION_TTL_MS,
    onTokenRotated: (nextToken: string): void => {
      ctx.sessionToken = nextToken;
      // The rotation notice goes to every connected SSE client, which is not a place for a
      // credential. Clients re-read /api/v1/csrf and re-authenticate instead.
      broadcastEvent('token_rotated', { rotated_at: new Date().toISOString(), reauth: true });
    },
    sseClients,
    systemMetrics,
    broadcastEvent,
    SERVER_VERSION: serverVersion,
    PORT: port,
    getSvelteKitHandler,
    didSvelteKitFailToLoad,
    deriveCsrfToken: (): string => deriveCsrfToken(ctx.sessionToken)
  } as WebServerContext;

  resolveOrRotateTokenState(ctx);
  const rotationTimer = scheduleTokenRotation(ctx);

  const { createActivitySseWatcher } = require('./web/activity_sse_watcher') as typeof import('./web/activity_sse_watcher');
  const activityWatcher = createActivitySseWatcher(ctx);

  const server = http.createServer((req, res) => {
    handleWebServerRequest(req, res, ctx).catch((err: Error) => _onServerError(err, res));
  });

  let telegramRuntimeStarted = false;
  const startTelegramBackgroundRuntime = (): void => {
    if (process.env.KONOHA_DISABLE_TELEGRAM_POLLER === '1') return;
    try {
      require('../telegram/notifier.js');
      const tgCfg = (require('../telegram/config.js') as typeof import('../telegram/config')).getTelegramConfig();
      if (tgCfg.enabled && tgCfg.mode === 'two_way' && tgCfg.bot_token) {
        (require('../telegram/poller.js') as typeof import('../telegram/poller')).startPoller();
        const { queueWorker } = require('@konoha/domain') as { queueWorker?: { startWorker?: (o?: { unref?: boolean }) => void } };
        queueWorker?.startWorker?.({ unref: true });
        telegramRuntimeStarted = true;
      }
    } catch (err) {
      const { swallow } = require('@konoha/kernel') as { swallow: (e: unknown, c: string) => void };
      swallow(err, 'web_server#startTelegramBackgroundRuntime');
    }
  };
  const stopTelegramBackgroundRuntime = async (): Promise<void> => {
    if (!telegramRuntimeStarted) return;
    telegramRuntimeStarted = false;
    try {
      await (require('../telegram/poller.js') as typeof import('../telegram/poller')).stopPoller();
      const { queueWorker } = require('@konoha/domain') as { queueWorker?: { stopWorker?: () => void } };
      queueWorker?.stopWorker?.();
    } catch { /* best-effort shutdown */ }
  };

  const instance: WebServerInstance = {
    server,
    port,
    host,
    token: ctx.sessionToken,
    getToken: (): string => ctx.sessionToken,
    broadcastEvent,
    ctx,
    start: async (): Promise<StartResult> => {
      const res = await _startServer(server, port, host, ctx.sessionToken, instance);
      activityWatcher.start();
      startTelegramBackgroundRuntime();
      return res;
    },
    stop: (): Promise<void> => new Promise(resolve => {
      clearInterval(rotationTimer);
      activityWatcher.stop();
      void stopTelegramBackgroundRuntime();
      const srv = server as typeof server & { closeIdleConnections?: () => void; closeAllConnections?: () => void };
      if (typeof srv.closeIdleConnections === 'function') srv.closeIdleConnections();
      if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
      server.close(() => resolve());
    })
  };
  return instance;
}

function recoverAbandonedGenerationJobs(): void {
  let conn: { close: () => void } | null = null;
  try {
    const { dbFacade: { getConnection } } = require('@konoha/kernel');
    const { recoverOrphanedJobs } = requireHostModule<{ recoverOrphanedJobs: (conn: unknown) => string[] }>('mcp/three_asset/storage_manager');
    const c = getConnection();
    conn = c;
    const recovered = recoverOrphanedJobs(c);
    if (recovered.length > 0) {
      process.stdout.write(`[konoha ui] Recovered ${recovered.length} abandoned 3D generation job(s): ${recovered.join(', ')}\n`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[konoha ui] 3D job recovery skipped: ${msg}\n`);
  } finally {
    // Windows locks the database file while a handle is open, so callers that
    // delete their temp directory afterwards fail with EPERM. Release it here.
    try { if (conn) conn.close(); } catch (_) { /* best-effort */ }
  }
}

function startWebServer(options: CreateWebServerOptions = {}): Promise<StartResult> {
  const instance = createWebServer(options);
  recoverAbandonedGenerationJobs();
  try {
    const { gpuTelemetry: gpuMod } = require('@konoha/kernel');
    if (typeof gpuMod.getGpuTelemetryAsync === 'function') void gpuMod.getGpuTelemetryAsync();
  } catch { /* best-effort cache warm-up */ }
  return instance.start();
}

export {
  createWebServer,
  startWebServer,
  getDistDir,
  handleWebServerRequest,
  generateSessionToken,
  persistSessionToken
};

const isCliEntrypoint = require.main === module
  || Boolean(require.main && /[\\/]web_server\.js$/.test(require.main.filename));
if (isCliEntrypoint) {
  const port = parseInt(process.env.PORT || String(UI_PORT), 10);
  const host = process.env.HOST || '127.0.0.1';
  startWebServer({ port, host }).then(({ url }) => {
    process.stdout.write(`[konoha ui] Listening on ${url}\n`);
  }).catch((err: Error) => {
    process.stderr.write(`[konoha ui] Failed to start: ${err.message}\n`);
    process.exit(1);
  });
}
