'use strict';

/**
 * src/mcp/hitl_picker_server.ts — the picker page, served from the MCP process.
 *
 * The dashboard is manual-only (`konoha ui start`), and the MCP process is the
 * one thing a gate always runs inside. Without a listener here a `web_picker`
 * gate hands the human a URL to a port nobody is listening on, so the gate has
 * no control at all. This is the smallest server that makes that URL real: the
 * two capability-authenticated routes, no dashboard, no assets, no stdout.
 *
 * It deliberately does not start `src/web_server.js`: that server prints its
 * banner to stdout, which corrupts MCP stdio framing, and it owns token rotation
 * and 3D job recovery, neither of which a picker link needs.
 */

import * as http from 'node:http';
import type HitlPickerMod = require('./hitl_picker');

interface HitlControllerLike {
  handleHitlRoutes: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    ctx: { sessionToken: string | null; previousSessionToken: null; previousTokenExpiresAt: number },
    route: { parsedUrl: URL; pathname: string; method: string }
  ) => Promise<boolean> | boolean;
}

interface SessionTokenHelpers {
  generateSessionToken: () => string;
  persistSessionToken: (token: string) => void;
}

const CAPABILITY_ROUTES = new Set(['/api/v1/hitl/picker', '/api/v1/hitl/verdict']);
const servers = new Map<string, http.Server>();

function loadHitlController(): HitlControllerLike {
  // Deferred on purpose: `hitl_controller` requires `workflow_gates`, which
  // requires `hitl_picker`, which requires this module.
  for (const candidate of [
    '../web/controllers/hitl_controller',
    '../../src/web/controllers/hitl_controller',
    '../src/web/controllers/hitl_controller'
  ]) {
    try {
      return require(candidate) as HitlControllerLike;
    } catch (_) { /* layout without that path */ }
  }
  throw new Error('web/controllers/hitl_controller is unreachable; the install is incomplete — re-run `konoha upgrade`.');
}

function ensureSessionToken(): void {
  const { readSessionToken } = require('./hitl_picker') as typeof HitlPickerMod;
  if (readSessionToken()) return;
  // A machine that never ran `konoha ui` has no token file, so `signTaskDir`
  // returns null and every gate URL would be refused. Bootstrap one with the
  // dashboard's own helpers so both sides sign and verify with the same secret.
  // The flat install has no `~/.konoha/web/`, so `../web_server` there is a copy
  // whose own `./web/controllers/*` imports throw; `../src/web_server` is the one
  // with the tree beside it.
  let sessionTokenMod: SessionTokenHelpers | null = null;
  for (const candidate of ['../session_token', '../../src/session_token', '../src/session_token']) {
    try {
      sessionTokenMod = require(candidate) as SessionTokenHelpers;
      break;
    } catch (_) { /* layout without that path */ }
  }
  if (!sessionTokenMod) throw new Error('session_token is unreachable; the install is incomplete — re-run `konoha upgrade`.');
  sessionTokenMod.persistSessionToken(sessionTokenMod.generateSessionToken());
}

function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> | void {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
  } catch {
    if (!res.writableEnded) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Malformed request URL.' }));
    }
    return;
  }
  const route = { parsedUrl, pathname: parsedUrl.pathname, method: (req.method || 'GET').toUpperCase() };
  const notFound = (): void => {
    if (res.writableEnded) return;
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Not found.' }));
  };
  if (!CAPABILITY_ROUTES.has(route.pathname)) return notFound();

  // The token is re-read per request, so a rotation by a running dashboard is
  // honored instead of leaving the picker signing with a retired secret.
  const { readSessionToken } = require('./hitl_picker') as typeof HitlPickerMod;
  const ctx = { sessionToken: readSessionToken(), previousSessionToken: null, previousTokenExpiresAt: 0 };
  return Promise.resolve(loadHitlController().handleHitlRoutes(req, res, ctx, route))
    .then((handled) => { if (!handled) notFound(); })
    .catch((err: unknown) => {
      if (res.writableEnded) return;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: `Picker failed: ${msg}` }));
    });
}

/**
 * One listener per host:port, created on first use.
 */
function ensurePickerServer({ port, host = '127.0.0.1' }: { port?: number; host?: string } = {}): http.Server | null {
  // A privileged port cannot be bound by the process running Konoha, so trying
  // only produces an EACCES the caller cannot act on.
  if (port === undefined || !Number.isInteger(port) || port < 0 || (port > 0 && port < 1024)) return null;
  const key = `${host}:${port}`;
  const existing = servers.get(key);
  if (existing) return existing;
  ensureSessionToken();
  const server = http.createServer((req, res) => { void handleRequest(req, res); });
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code !== 'EADDRINUSE') process.stderr.write(`[konoha picker] cannot serve ${host}:${port}: ${err.message}\n`);
  });
  // Never hold the MCP process open: the gate is answered by a tool call, not
  // by this listener, so an idle picker must not delay shutdown.
  server.unref();
  server.listen(port, host);
  servers.set(key, server);
  return server;
}

export { ensurePickerServer };
