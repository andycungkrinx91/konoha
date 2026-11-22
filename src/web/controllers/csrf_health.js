'use strict';

/**
 * The unauthenticated bootstrap routes: CSRF token retrieval, the authenticated token
 * handoff, and the health probe. Split out of core_controller.js to keep that file inside
 * the line cap; behaviour is unchanged.
 */

const { sendJson, isAuthorizedRequest } = require('./common');
const db = require('../../db');

function tokenValidator(ctx) {
  return (candidate) => candidate === ctx.sessionToken
    || (Boolean(ctx.previousSessionToken)
      && candidate === ctx.previousSessionToken
      && Date.now() < (ctx.previousTokenExpiresAt || 0));
}

function _handleCsrfAndHealth(req, res, pathname, method, ctx) {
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

    const rotatedAt = ctx.tokenRotatedAt || Date.now();
    const ttlMs = ctx.tokenTtlMs || 12 * 60 * 60 * 1000;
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
      version: String(ctx.SERVER_VERSION || '2.2.22').replace(/^v+/, ''),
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
    const rotatedAt = ctx.tokenRotatedAt || Date.now();
    const ttlMs = ctx.tokenTtlMs || 12 * 60 * 60 * 1000;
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
        version: String(ctx.SERVER_VERSION || '2.2.22').replace(/^v+/, ''),
        uptime: Math.round(process.uptime()),
        node: process.version,
        platform: process.platform
      });
    }
    let skillsCount = 0;
    let agentsCount = 0;
    try {
      const conn = db.getConnection(null, false);
      skillsCount = conn.prepare('SELECT COUNT(*) as c FROM skills').get().c;
      agentsCount = conn.prepare('SELECT COUNT(*) as c FROM agents').get().c;
      conn.close();
    } catch (_) { /* intentional best-effort fallback */ }
    return sendJson(res, 200, {
      status: 'healthy',
      version: String(ctx.SERVER_VERSION || '2.2.22').replace(/^v+/, ''),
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

module.exports = { handleCsrfAndHealth: _handleCsrfAndHealth, tokenValidator };
