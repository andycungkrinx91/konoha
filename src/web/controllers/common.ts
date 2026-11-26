'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { spawn, type ChildProcess } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import configAccess = require('../../config_access');
import { discoverClientModels, type DiscoveredModel } from '../../client_model_discovery';
import { BodyParseError, sendSafeError, resolveSdlcProjectPath, PRIVATE_TARGET_PATTERNS, allowsPrivateBridgeTargets } from './safety';

interface PathsLib {
  SKILLS_DB_DIR: string;
}

export interface ChunkLimitState {
  bytesCount: number;
  destroyed: boolean;
  maxBytes?: number;
}

export type BridgeUrlValidation =
  | { ok: true; parsed: URL }
  | { ok: false; reason: string };

const { SKILLS_DB_DIR } = configAccess.loadBinLib<PathsLib>('paths');

const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB body size cap

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): true {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8'
  });
  res.end(JSON.stringify(data));
  return true;
}

function handleChunkLimit(
  chunk: Buffer | string,
  state: ChunkLimitState,
  targetRes: ServerResponse | null,
  req: IncomingMessage
): boolean {
  if (state.destroyed) return false;
  state.bytesCount += chunk.length;
  const limit = state.maxBytes || MAX_BODY_BYTES;
  if (state.bytesCount > limit) {
    state.destroyed = true;
    if (targetRes && !targetRes.headersSent) {
      sendJson(targetRes, 413, { error: 'Request body exceeds size limit' });
    }
    req.destroy();
    return false;
  }
  return true;
}

function parseBody(
  req: IncomingMessage & { _res?: ServerResponse | null },
  res: ServerResponse | null = null,
  maxBytes: number = MAX_BODY_BYTES
): Promise<Record<string, unknown>> {
  const targetRes = res || req._res || null;
  return new Promise((resolve, reject) => {
    let raw = '';
    let settled = false;
    const state: ChunkLimitState = { bytesCount: 0, destroyed: false, maxBytes };
    const settleResolve = (val: Record<string, unknown>): void => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const settleReject = (err: Error): void => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk: Buffer | string) => {
      if (!handleChunkLimit(chunk, state, targetRes, req)) {
        settleReject(new BodyParseError('Request body exceeds size limit', 413));
        return;
      }
      raw += String(chunk);
    });
    req.on('end', () => {
      if (state.destroyed || state.bytesCount > (state.maxBytes ?? MAX_BODY_BYTES)) {
        settleReject(new BodyParseError('Request body exceeds size limit', 413));
        return;
      }
      if (!raw) {
        settleResolve({});
        return;
      }
      try {
        settleResolve(JSON.parse(raw) as Record<string, unknown>);
      } catch (err) {
        settleReject(new BodyParseError(err instanceof Error ? err.message : 'Invalid JSON body', 400));
      }
    });
    req.on('error', (err) => {
      settleReject(state.destroyed ? new BodyParseError('Request body exceeds size limit', 413) : err);
    });
    req.on('close', () => {
      if (!settled) {
        settleReject(new BodyParseError(
          state.destroyed ? 'Request body exceeds size limit' : 'Request aborted before body completed',
          state.destroyed ? 413 : 400
        ));
      }
    });
  });
}

async function isDeleteConfirmed(req: IncomingMessage, parsedUrl: URL): Promise<boolean> {
  if (parsedUrl.searchParams.get('confirm') === 'true') return true;
  try {
    const body = await parseBody(req);
    return Boolean(body && body.confirm === true);
  } catch (_) {
    return false;
  }
}

function isClientConfigured(id: string): boolean {
  try {
    if (id === 'antigravity') {
      const cfgPath = path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json');
      if (!fs.existsSync(cfgPath)) return false;
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { mcpServers?: Record<string, unknown> };
      return Boolean(cfg && cfg.mcpServers && (cfg.mcpServers['konoha'] || cfg.mcpServers['skills-db']));
    }
    if (id === 'cursor') {
      const cfgPath = path.join(os.homedir(), '.cursor', 'mcp.json');
      if (!fs.existsSync(cfgPath)) return false;
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { mcpServers?: Record<string, unknown> };
      return Boolean(cfg && cfg.mcpServers && (cfg.mcpServers['konoha'] || cfg.mcpServers['skills-db']));
    }
    if (id === 'claudecode') {
      const cfgPath = path.join(os.homedir(), '.claude.json');
      if (!fs.existsSync(cfgPath)) return false;
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { mcpServers?: Record<string, unknown> };
      return Boolean(cfg && cfg.mcpServers && (cfg.mcpServers['konoha'] || cfg.mcpServers['skills-db']));
    }
    if (id === 'opencode') {
      const p1 = path.join(os.homedir(), '.config', 'opencode', 'opencode.json');
      const p2 = path.join(os.homedir(), '.opencode', 'config.json');
      const target = fs.existsSync(p1) ? p1 : (fs.existsSync(p2) ? p2 : null);
      if (!target) return false;
      const cfg = JSON.parse(fs.readFileSync(target, 'utf8')) as { mcp?: Record<string, unknown> };
      return Boolean(cfg && cfg.mcp && (cfg.mcp['konoha'] || cfg.mcp['skills-db']));
    }
    if (id === 'commandcode') {
      const cfgPath = path.join(os.homedir(), '.commandcode', 'mcp.json');
      if (!fs.existsSync(cfgPath)) return false;
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { mcpServers?: Record<string, unknown> };
      return Boolean(cfg && cfg.mcpServers && (cfg.mcpServers['konoha'] || cfg.mcpServers['skills-db']));
    }
    if (id === 'codex') {
      const cfgPath = path.join(os.homedir(), '.codex', 'config.toml');
      if (!fs.existsSync(cfgPath)) return false;
      const content = fs.readFileSync(cfgPath, 'utf8');
      return /\[mcp(?:_servers)?\.(?:konoha|skills-db)\]/i.test(content);
    }
    if (id === 'pi') {
      const cfgPath = path.join(os.homedir(), '.pi', 'agent', 'mcp.json');
      if (!fs.existsSync(cfgPath)) return false;
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { mcpServers?: Record<string, unknown> };
      return Boolean(cfg && cfg.mcpServers && (cfg.mcpServers['konoha'] || cfg.mcpServers['skills-db']));
    }
    if (id === 'omp') {
      const ompMgr = require('../../omp_manager') as typeof import('../../omp_manager');
      return ompMgr.getOmpStatus().configured;
    }
  } catch (_) {
    return false;
  }
  return false;
}

function getTrustedClientIp(req: IncomingMessage): string {
  const remoteIp = req.socket?.remoteAddress || '';
  const isLoopbackOrTrusted = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remoteIp);
  // Forwarding headers are caller-controlled. Trusting them from loopback let any local
  // process rotate `X-Forwarded-For` and never accumulate a failed-login count, which
  // defeats the lockout entirely. They are honoured only behind an explicit proxy opt-in.
  const trustProxy = process.env.KONOHA_TRUST_PROXY_HEADERS === '1';
  if (trustProxy && isLoopbackOrTrusted) {
    const cfIp = req.headers['cf-connecting-ip'];
    const xff = req.headers['x-forwarded-for'];
    if (cfIp && typeof cfIp === 'string') return cfIp.trim();
    if (xff && typeof xff === 'string') return xff.split(',')[0].trim();
  }
  return remoteIp || '127.0.0.1';
}

function getClientSessionId(req: IncomingMessage | null | undefined): string | null {
  if (!req || !req.headers) return null;
  const cookieHeader = req.headers.cookie || '';
  const match = cookieHeader.match(/konoha_session=([^;]+)/);
  if (match) return decodeURIComponent(match[1].trim());
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const xSession = req.headers['x-konoha-session'];
  if (xSession) return String(xSession).trim();
  return null;
}

function isBrowserClient(req: IncomingMessage | null | undefined): boolean {
  if (!req || !req.headers) return false;
  if (req.headers['sec-fetch-site'] || req.headers['sec-fetch-mode'] || req.headers['sec-ch-ua']) return true;
  const cookie = req.headers.cookie || '';
  if (cookie.includes('konoha_session=') || cookie.includes('konoha-web-token=')) return true;
  const ua = String(req.headers['user-agent'] || '');
  if (ua.includes('Mozilla/') || ua.includes('Chrome/') || ua.includes('Safari/')) return true;
  return false;
}

function spawnGatewayDaemon(): ChildProcess {
  const mcpScript = fs.existsSync(path.join(SKILLS_DB_DIR, 'file_tools_mcp.js'))
    ? path.join(SKILLS_DB_DIR, 'file_tools_mcp.js')
    : path.join(__dirname, '..', '..', 'file_tools_mcp.js');
  const child = spawn(process.execPath || 'node', [mcpScript], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: Object.assign({}, process.env, { KONOHA_DAEMON: 'true' })
  });
  child.unref();
  try {
    fs.writeFileSync(path.join(SKILLS_DB_DIR, 'bridge.pid'), String(child.pid));
  } catch (_) { /* intentional best-effort fallback */ }
  return child;
}

const BLOCKED_HOST_PATTERNS: readonly RegExp[] = [
  /^169\.254\./,
  /^metadata\.google\.internal$/i,
  /^instance-data$/i,
  /^100\.100\.100\.200$/,
  /^fd00:/i,
  /^fe80:/i,
  /^::ffff:169\.254\./i
];

function validateBridgeTargetUrl(urlString: unknown): BridgeUrlValidation {
  if (typeof urlString !== 'string' || !urlString.trim()) {
    return { ok: false, reason: 'Empty or missing target URL' };
  }
  let parsed: URL;
  try {
    parsed = new URL(urlString.trim());
  } catch (err) {
    return { ok: false, reason: `Malformed URL: ${errMessage(err)}` };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: `Disallowed protocol scheme "${parsed.protocol}"` };
  }

  const hostname = parsed.hostname.toLowerCase();
  for (const pattern of BLOCKED_HOST_PATTERNS) {
    if (pattern.test(hostname)) {
      return { ok: false, reason: `Target host "${hostname}" blocked by SSRF protection policy` };
    }
  }
  if (!allowsPrivateBridgeTargets()) {
    for (const pattern of PRIVATE_TARGET_PATTERNS) {
      if (pattern.test(hostname)) {
        return {
          ok: false,
          reason: `Target host "${hostname}" is a loopback or private address; set KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS=1 to permit local routers`
        };
      }
    }
  }

  const port = parsed.port ? parseInt(parsed.port, 10) : (parsed.protocol === 'https:' ? 443 : 80);
  if (port < 80 || (port > 80 && port < 1024 && port !== 443)) {
    return { ok: false, reason: `Target port ${port} is a restricted system port` };
  }

  return { ok: true, parsed };
}

function resolveTokenValidator(sessionToken: string | ((candidate: string) => boolean)): (candidate: string) => boolean {
  if (typeof sessionToken === 'function') return sessionToken;
  return (candidate) => Boolean(candidate) && candidate === sessionToken;
}

function extractRequestTokens(req: IncomingMessage): string[] {
  const headerRaw = req.headers['x-konoha-web-token'];
  const headerToken = typeof headerRaw === 'string' ? headerRaw : null;
  const authHeader = typeof req.headers['authorization'] === 'string'
    ? req.headers['authorization'].replace(/^Bearer\s+/i, '').trim()
    : null;
  const cookieHeader = req.headers.cookie || '';
  const cookieToken = cookieHeader.split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith('konoha-web-token='))
    .map((part) => part.slice('konoha-web-token='.length))[0] || null;
  let queryToken: string | null = null;
  if (typeof req.url === 'string' && req.url.includes('token=')) {
    try {
      queryToken = new URL(req.url, 'http://localhost').searchParams.get('token');
    } catch {
      queryToken = null;
    }
  }
  return [headerToken || authHeader, cookieToken, queryToken].filter((v): v is string => Boolean(v));
}

function isAuthorizedRequest(
  req: IncomingMessage | null | undefined,
  sessionToken: string | ((candidate: string) => boolean)
): boolean {
  if (!req) return false;
  const webAuth = require('../../auth') as typeof import('../../auth');
  const sessionId = getClientSessionId(req);
  if (sessionId && webAuth.getSession(sessionId)) return true;

  const validator = resolveTokenValidator(sessionToken);
  return extractRequestTokens(req).some((candidate) => validator(candidate));
}

export {
  MAX_BODY_BYTES,
  sendJson,
  sendSafeError,
  resolveSdlcProjectPath,
  handleChunkLimit,
  parseBody,
  isDeleteConfirmed,
  isClientConfigured,
  getTrustedClientIp,
  getClientSessionId,
  isBrowserClient,
  spawnGatewayDaemon,
  validateBridgeTargetUrl,
  isAuthorizedRequest,
  discoverClientModels
};
export type { DiscoveredModel };
