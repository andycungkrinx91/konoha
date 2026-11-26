'use strict';

import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * The unauthenticated bootstrap routes: CSRF token retrieval, the authenticated token
 * handoff, and the health probe. Split out of core_controller.js to keep that file inside
 * the line cap; behaviour is unchanged.
 */

const { sendJson, isAuthorizedRequest } = require('./common');
const db = require('../../db');
const configAccess = require('../../config_access');

function _resolveFallbackServerVersion(): string {
  const formatMod = configAccess.loadBinLib('format') as { getCliVersion: () => string };
  return String(formatMod.getCliVersion());
}

/** The bootstrap routes read this slice of the server context. */
export interface TokenContext {
  sessionToken?: unknown;
  previousSessionToken?: unknown;
  previousTokenExpiresAt?: unknown;
  tokenRotatedAt?: unknown;
  tokenTtlMs?: unknown;
  deriveCsrfToken?: () => unknown;
  SERVER_VERSION?: unknown;
  PORT?: unknown;
}

function tokenValidator(ctx: TokenContext): (candidate: unknown) => boolean {
  return (candidate: unknown) => candidate === ctx.sessionToken
    || (Boolean(ctx.previousSessionToken)
      && candidate === ctx.previousSessionToken
      && Date.now() < Number(ctx.previousTokenExpiresAt || 0));
}

function _handleCsrfAndHealth(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  method: string,
  ctx: TokenContext
): boolean {
  if (method !== 'GET') return false;
  if (pathname === '/api/v1/csrf') {
    const rawHost = req.headers['host'] || '';
    const hStr = String(rawHost).trim().toLowerCase();
    const hostWithoutPort = hStr.startsWith('[')
      ? (hStr.indexOf(']') !== -1 ? hStr.slice(0, hStr.indexOf(']') + 1) : hStr)
      : hStr.split(':')[0];
    const isLoopbackHost = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(hostWithoutPort);
    const remoteIp = req.socket?.remoteAddress || '';
    const isLoopbackIp = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remoteIp);

    if (!isLoopbackHost || !isLoopbackIp) {
      return sendJson(res, 403, { error: 'Forbidden: CSRF token retrieval restricted to loopback host' });
    }

    const rotatedAt = Number(ctx.tokenRotatedAt) || Date.now();
    const ttlMs = Number(ctx.tokenTtlMs) || 12 * 60 * 60 * 1000;
    // Never hand back the master token here: this route answers before login, so doing so
    // let any local process authenticate a read. The value returned is a CSRF proof only;
    // the server accepts it for the double-submit check and never as an auth credential.
    const csrfToken = typeof ctx.deriveCsrfToken === 'function' ? ctx.deriveCsrfToken() : '';
    return sendJson(res, 200, {
      token: csrfToken,
      csrf: true,
      rotated_at: new Date(rotatedAt).toISOString(),
      expires_at: new Date(rotatedAt + ttlMs).toISOString(),
      ttl_ms: ttlMs,
      version: String(ctx.SERVER_VERSION || _resolveFallbackServerVersion()).replace(/^v+/, ''),
      port: ctx.PORT,
      uptime: Math.round(process.uptime())
    });
  }
  if (pathname === '/api/v1/token') {
    // The master token is a real credential, so this route answers only a caller that has
    // already authenticated. /api/v1/csrf above is the unauthenticated counterpart and
    // returns a CSRF proof instead.
    const isAuth = isAuthorizedRequest(req, tokenValidator(ctx));
    if (!isAuth) return sendJson(res, 401, { error: 'Unauthorized: Authentication required', requires_login: true });
    const rotatedAt = Number(ctx.tokenRotatedAt) || Date.now();
    const ttlMs = Number(ctx.tokenTtlMs) || 12 * 60 * 60 * 1000;
    return sendJson(res, 200, {
      token: ctx.sessionToken,
      rotated_at: new Date(rotatedAt).toISOString(),
      expires_at: new Date(rotatedAt + ttlMs).toISOString(),
      ttl_ms: ttlMs
    });
  }
  if (pathname === '/api/v1/health') {
    const isAuth = isAuthorizedRequest(req, tokenValidator(ctx));
    if (!isAuth) {
      return sendJson(res, 200, {
        status: 'healthy',
        version: String(ctx.SERVER_VERSION || _resolveFallbackServerVersion()).replace(/^v+/, ''),
        uptime: Math.round(process.uptime()),
        node: process.version,
        platform: process.platform
      });
    }
    let skillsCount = 0;
    let agentsCount = 0;
    let dbError: string | null = null;
    let conn: ReturnType<typeof db.getConnection> | null = null;
    try {
      conn = db.getConnection(null, false);
      skillsCount = conn.prepare('SELECT COUNT(*) as c FROM skills').get().c;
      agentsCount = conn.prepare('SELECT COUNT(*) as c FROM agents').get().c;
    } catch (err) {
      dbError = err instanceof Error ? err.message : String(err);
      require('../../swallowed_error').swallow(err, 'csrf_health#healthDb', { fatal: true });
    } finally {
      if (conn) {
        try { conn.close(); } catch (closeErr) { require('../../swallowed_error').swallow(closeErr, 'csrf_health#close'); }
      }
    }
    return sendJson(res, dbError ? 503 : 200, {
      status: dbError ? 'degraded' : 'healthy',
      ...(dbError ? { db_error: 'Database unavailable' } : {}),
      version: String(ctx.SERVER_VERSION || _resolveFallbackServerVersion()).replace(/^v+/, ''),
      uptime: Math.round(process.uptime()),
      port: ctx.PORT,
      db_path: db.DB_PATH,
      skills_count: skillsCount,
      agents_count: agentsCount,
      node: process.version,
      platform: process.platform
    });
  }
  return false;
}

export { _handleCsrfAndHealth as handleCsrfAndHealth, tokenValidator };
