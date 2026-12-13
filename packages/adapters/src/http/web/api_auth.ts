/**
 * Shared HTTP API authentication & CSRF double-submit verification for the Konoha Web UI.
 *
 * Extracted from `web_server.ts` to keep the server under the 700-line cap while exposing
 * the resolved authentication mode (`session` vs `master_token`) and verified session object
 * to sensitive controllers such as `/api/v1/vault/*`.
 */

'use strict';

import * as crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { auth as webAuth } from '@konoha/kernel';

const common = require('./controllers/common') as typeof import('./controllers/common');

export const CAPABILITY_ROUTES = new Set(['/api/v1/hitl/picker', '/api/v1/hitl/verdict']);

const PUBLIC_API_ROUTES = new Set([
  '/api/v1/health',
  '/api/v1/csrf',
  '/api/v1/auth/login',
  '/api/v1/auth/status',
  '/api/v1/auth/session',
  '/api/v1/auth/setup-password'
]);

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface ApiAuthSession {
  id?: string;
  sessionId?: string;
  isBootstrap?: boolean;
  createdAt?: number;
  expiresAt?: number;
  [key: string]: unknown;
}

export type ApiAuthMode = 'session' | 'master_token' | 'public' | 'capability';

export interface ApiAuthTokenState {
  sessionToken?: string | null;
  previousSessionToken?: string | null;
  previousTokenExpiresAt?: number | null;
}

export interface AuthCheckResult {
  ok: boolean;
  status?: number;
  error?: string;
  requires_login?: boolean;
  requires_password_change?: boolean;
  session?: ApiAuthSession | null;
  authMode?: ApiAuthMode;
}

/** Derive a same-origin CSRF proof from the server session token without exposing it. */
export function deriveCsrfToken(sessionToken: string | null | undefined): string {
  if (!sessionToken) return '';
  return crypto
    .createHmac('sha256', String(sessionToken))
    .update('konoha-csrf-v1')
    .digest('hex')
    .slice(0, 32);
}

function timingSafeEqualStrings(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function isValidSessionToken(candidate: unknown, ctx: ApiAuthTokenState | null): boolean {
  if (!candidate || typeof candidate !== 'string') return false;
  const state = ctx || {};
  if (timingSafeEqualStrings(candidate, state.sessionToken)) return true;
  return Boolean(state.previousSessionToken)
    && Date.now() < Number(state.previousTokenExpiresAt || 0)
    && timingSafeEqualStrings(candidate, state.previousSessionToken);
}

export function isValidCsrfToken(candidate: unknown, ctx: ApiAuthTokenState | null): boolean {
  if (!candidate || typeof candidate !== 'string') return false;
  const state = ctx || {};
  const current = deriveCsrfToken(state.sessionToken);
  if (current && timingSafeEqualStrings(candidate, current)) return true;
  if (state.previousSessionToken && Date.now() < Number(state.previousTokenExpiresAt || 0)) {
    const previous = deriveCsrfToken(state.previousSessionToken);
    if (previous && timingSafeEqualStrings(candidate, previous)) {
      return true;
    }
  }
  return false;
}

export function verifyApiAuthentication(
  req: IncomingMessage,
  pathname: string,
  method: string,
  ctx: ApiAuthTokenState
): AuthCheckResult {
  const needsCsrf = MUTATING_METHODS.has(method)
    && pathname.startsWith('/api/v1/')
    && !CAPABILITY_ROUTES.has(pathname)
    && pathname !== '/api/v1/auth/login';
  if (needsCsrf) {
    const tokenHeader = req.headers['x-konoha-web-token'];
    const csrfOk = isValidSessionToken(tokenHeader, ctx) || isValidCsrfToken(tokenHeader, ctx);
    if (!tokenHeader || !csrfOk) {
      return { ok: false, status: 403, error: 'Forbidden: Invalid or missing X-Konoha-Web-Token CSRF header' };
    }
  }

  if (!pathname.startsWith('/api/v1/') || PUBLIC_API_ROUTES.has(pathname)) {
    return { ok: true, session: null, authMode: 'public' };
  }
  if (CAPABILITY_ROUTES.has(pathname)) {
    return { ok: true, session: null, authMode: 'capability' };
  }

  const sessionId = common.getClientSessionId(req);
  const session = sessionId ? (webAuth.getSession(sessionId) as ApiAuthSession | null) : null;
  const hasMasterToken = isValidSessionToken(req.headers['x-konoha-web-token'], ctx);

  if (!session && !hasMasterToken) {
    return { ok: false, status: 401, error: 'Unauthorized: Authentication required', requires_login: true };
  }
  if (session && session.isBootstrap && pathname !== '/api/v1/auth/change-password' && pathname !== '/api/v1/auth/logout') {
    return {
      ok: false,
      status: 403,
      error: 'Mandatory password change required before normal dashboard access',
      requires_password_change: true
    };
  }
  return {
    ok: true,
    session: session || null,
    authMode: session ? 'session' : 'master_token'
  };
}
