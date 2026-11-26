/**
 * Response-safety helpers shared by the API controllers: a 500 body that leaks nothing,
 * a scoped `project_path`, and the private-address policy for bridge targets.
 *
 * Split out of controllers/common.js so that file stays inside the line cap; the policy
 * itself is unchanged.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ServerResponse } from 'node:http';

// swallowed_error is still JavaScript, so its shape is declared at the call site.
const { swallow } = require('../../swallowed_error') as {
  swallow: (err: unknown, site: string, options?: { fatal?: boolean }) => unknown;
};

export class BodyParseError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'BodyParseError';
    this.statusCode = statusCode;
  }
}

/**
 * A 500 body used to carry `err.message`, which routinely contains an absolute path or a
 * SQL fragment. Log the detail where an operator can see it and return a fixed message.
 */
export function sendSafeError(
  res: ServerResponse,
  err: unknown,
  site = 'api',
  extra: Record<string, unknown> | null = null
): true {
  swallow(err, site, { fatal: true });
  if (res.headersSent || res.writableEnded) {
    return true;
  }
  const extraFields = extra && typeof extra === 'object' ? extra : {};
  if (err instanceof BodyParseError) {
    const safeMsg = err.statusCode === 413 ? 'Request body exceeds size limit' : 'Invalid JSON request body';
    res.writeHead(err.statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ...extraFields, error: safeMsg }));
    return true;
  }
  const body = { ...extraFields, error: 'Internal server error' };
  res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
  return true;
}

/**
 * `project_path` arrives from the caller. It must name a real directory under the user's
 * home, so a request cannot point SDLC state at `/etc` or a traversal path.
 */
export function resolveSdlcProjectPath(candidate: unknown): string | null {
  const raw = String(candidate == null ? '' : candidate).trim();
  if (!raw) return null;
  let real;
  try {
    real = fs.realpathSync(path.resolve(raw));
    if (!fs.statSync(real).isDirectory()) return null;
  } catch (err) {
    swallow(err, 'sdlc#resolveProjectPath');
    return null;
  }
  const home = path.resolve(os.homedir());
  return real === home || real.startsWith(home + path.sep) ? real : null;
}

// A bridge target is fetched by the server, so loopback and RFC1918 targets turn it into
// a probe for internal services. They stay blocked unless the operator opts in, which is
// what a local router deployment (Ollama, 9router) and the bridge tests need.
export const PRIVATE_TARGET_PATTERNS: readonly RegExp[] = [
  /^127\./,
  /^localhost$/i,
  /^0\.0\.0\.0$/,
  /^::1$/i,
  /^\[::1\]$/i,
  /^::ffff:127\./i,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^::ffff:(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./i
] as const;

export function allowsPrivateBridgeTargets(): boolean {
  return process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS === '1';
}
