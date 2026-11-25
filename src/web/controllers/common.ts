'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { spawn, type ChildProcess } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import configAccess = require('../../config_access');
import type Database = require('../../sqlite_driver');
import { sendSafeError, resolveSdlcProjectPath, PRIVATE_TARGET_PATTERNS, allowsPrivateBridgeTargets } from './safety';

interface PathsLib {
  SKILLS_DB_DIR: string;
}

export interface ChunkLimitState {
  bytesCount: number;
  destroyed: boolean;
  maxBytes?: number;
}

export interface DiscoveredModel {
  id: string;
  model_name: string;
  bridge: string;
  owned_by: string;
  source: string;
  [key: string]: unknown;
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
    const state: ChunkLimitState = { bytesCount: 0, destroyed: false, maxBytes };
    req.on('data', (chunk: Buffer | string) => {
      if (handleChunkLimit(chunk, state, targetRes, req)) raw += String(chunk);
    });
    req.on('end', () => {
      if (state.destroyed || state.bytesCount > (state.maxBytes ?? MAX_BODY_BYTES)) return;
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw) as Record<string, unknown>);
      } catch (_) {
        resolve({});
      }
    });
    req.on('error', (err) => {
      if (!state.destroyed) reject(err);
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

function _addDiscoveredModel(discovered: DiscoveredModel[], seenIds: Set<string>, item: {
  id?: unknown;
  model_name?: unknown;
  bridge: string;
  owned_by: string;
  source: string;
}): void {
  const id = typeof item.id === 'string' ? item.id : '';
  if (id && !seenIds.has(id)) {
    seenIds.add(id);
    discovered.push({
      id,
      model_name: typeof item.model_name === 'string' && item.model_name ? item.model_name : id,
      bridge: item.bridge,
      owned_by: item.owned_by,
      source: item.source
    });
  }
}

function _parseOmpRowModels(row: Record<string, unknown>, discovered: DiscoveredModel[], seenIds: Set<string>): void {
  if (typeof row.models !== 'string' || !row.models) return;
  try {
    const list: unknown = JSON.parse(row.models);
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      const m = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
      if (!m) continue;
      _addDiscoveredModel(discovered, seenIds, {
        id: m.id,
        model_name: m.name || m.id,
        bridge: typeof m.provider === 'string' && m.provider ? m.provider : 'omp',
        owned_by: typeof m.provider === 'string' && m.provider ? m.provider : 'omp',
        source: 'client:omp'
      });
    }
  } catch (_) { /* ignore */ }
}

function _discoverOmpModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  const ompDbPath = path.join(home, '.omp', 'agent', 'models.db');
  if (!fs.existsSync(ompDbPath)) return;
  const DatabaseCtor = require('../../sqlite_driver') as new (p: string) => Database;
  const ompConn = new DatabaseCtor(ompDbPath);
  try {
    const rows = ompConn.prepare('SELECT models FROM model_cache').all();
    for (const row of rows) _parseOmpRowModels(row, discovered, seenIds);
  } finally {
    ompConn.close();
  }
}

function _discoverClaudeModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  const claudeJsonPath = path.join(home, '.claude.json');
  if (!fs.existsSync(claudeJsonPath)) return;
  const data = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8')) as { models?: unknown; customModels?: unknown } | null;
  const cModels = data?.models || data?.customModels || [];
  if (!Array.isArray(cModels)) return;
  for (const m of cModels) {
    const obj = typeof m === 'object' && m !== null ? (m as Record<string, unknown>) : null;
    const id = typeof m === 'string' ? m : obj?.id;
    _addDiscoveredModel(discovered, seenIds, {
      id,
      model_name: obj && obj.name ? obj.name : id,
      bridge: 'claude',
      owned_by: 'claude',
      source: 'client:claudecode'
    });
  }
}

function _discoverOpenCodeModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  const opencodePath = path.join(home, '.config', 'opencode', 'opencode.json');
  if (!fs.existsSync(opencodePath)) return;
  const data = JSON.parse(fs.readFileSync(opencodePath, 'utf8')) as { models?: unknown } | null;
  if (!Array.isArray(data?.models)) return;
  for (const m of data.models) {
    const obj = typeof m === 'object' && m !== null ? (m as Record<string, unknown>) : null;
    const id = typeof m === 'string' ? m : obj?.id;
    _addDiscoveredModel(discovered, seenIds, {
      id,
      model_name: id,
      bridge: 'opencode',
      owned_by: 'opencode',
      source: 'client:opencode'
    });
  }
}

function _collectPathModels(
  discovered: DiscoveredModel[],
  seenIds: Set<string>,
  paths: readonly string[],
  fields: readonly string[],
  meta: { bridge: string; owned_by: string; source: string }
): void {
  for (const candidate of paths) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(candidate, 'utf8')) as Record<string, unknown>;
      const extra = Array.isArray(data.models) ? data.models : [];
      const models = [...fields.map((field) => data[field]), ...extra].filter(Boolean);
      for (const m of models) {
        const obj = typeof m === 'object' && m !== null ? (m as Record<string, unknown>) : null;
        const id = typeof m === 'string' ? m : obj?.id;
        _addDiscoveredModel(discovered, seenIds, {
          id,
          model_name: obj && obj.name ? obj.name : id,
          bridge: meta.bridge,
          owned_by: meta.owned_by,
          source: meta.source
        });
      }
    } catch (err) {
      process.stderr.write(`[common] model discovery skipped for ${candidate}: ${errMessage(err)}\n`);
    }
  }
}

function _discoverCursorModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  _collectPathModels(
    discovered,
    seenIds,
    [
      path.join(home, '.cursor', 'argv.json'),
      path.join(home, '.cursor', 'mcp.json'),
      path.join(home, '.config', 'Cursor', 'User', 'settings.json')
    ],
    ['cursor.general.model', 'cursor.chat.defaultModel', 'model'],
    { bridge: 'cursor', owned_by: 'cursor', source: 'client:cursor' }
  );
}

function _discoverAntigravityModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  _collectPathModels(
    discovered,
    seenIds,
    [
      path.join(home, '.gemini', 'settings.json'),
      path.join(home, '.gemini', 'antigravity', 'config.json'),
      path.join(home, '.gemini', 'antigravity-cli', 'settings.json')
    ],
    ['model', 'defaultModel'],
    { bridge: 'antigravity', owned_by: 'antigravity', source: 'client:antigravity' }
  );
}

function _discoverCodexModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  const tomlPath = path.join(home, '.codex', 'config.toml');
  if (fs.existsSync(tomlPath)) {
    try {
      const text = fs.readFileSync(tomlPath, 'utf8');
      const match = text.match(/model\s*=\s*["']([^"']+)["']/);
      if (match && match[1]) {
        _addDiscoveredModel(discovered, seenIds, {
          id: match[1],
          model_name: match[1],
          bridge: 'codex',
          owned_by: 'codex',
          source: 'client:codex'
        });
      }
    } catch { /* intentional best-effort fallback: response already sent or client disconnected; nothing left to do */ }
  }
}

function _discoverCommandCodeModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  _collectPathModels(
    discovered,
    seenIds,
    [
      path.join(home, '.commandcode', 'config.json'),
      path.join(home, '.commandcode', 'settings.json')
    ],
    ['model'],
    { bridge: 'commandcode', owned_by: 'commandcode', source: 'client:command-code' }
  );
}

function _discoverPiModels(discovered: DiscoveredModel[], seenIds: Set<string>, home: string): void {
  _collectPathModels(
    discovered,
    seenIds,
    [
      path.join(home, '.pi', 'agent', 'settings.json'),
      path.join(home, '.pi', 'agent', 'models.json')
    ],
    ['defaultModel'],
    { bridge: 'pi', owned_by: 'pi', source: 'client:pi' }
  );
}

function _discoverKonohaAgentModels(discovered: DiscoveredModel[], seenIds: Set<string>): void {
  try {
    const { getConnection } = require('../../db') as typeof import('../../db');
    const conn = getConnection();
    const rows = conn.prepare("SELECT DISTINCT model FROM agents WHERE model IS NOT NULL AND model != ''").all();
    for (const r of rows) {
      if (r.model) {
        _addDiscoveredModel(discovered, seenIds, {
          id: r.model,
          model_name: r.model,
          bridge: 'konoha-agent',
          owned_by: 'konoha',
          source: 'client:konoha-agents'
        });
      }
    }
  } catch { /* intentional best-effort fallback: response already sent or client disconnected; nothing left to do */ }
}

function discoverClientModels(): DiscoveredModel[] {
  const discovered: DiscoveredModel[] = [];
  const seenIds = new Set<string>();
  const home = os.homedir();

  try { _discoverOmpModels(discovered, seenIds, home); } catch (_) { /* non-fatal */ }
  try { _discoverClaudeModels(discovered, seenIds, home); } catch (_) { /* non-fatal */ }
  try { _discoverCursorModels(discovered, seenIds, home); } catch (_) { /* non-fatal */ }
  try { _discoverAntigravityModels(discovered, seenIds, home); } catch (_) { /* non-fatal */ }
  try { _discoverCodexModels(discovered, seenIds, home); } catch (_) { /* non-fatal */ }
  try { _discoverOpenCodeModels(discovered, seenIds, home); } catch (_) { /* non-fatal */ }
  try { _discoverCommandCodeModels(discovered, seenIds, home); } catch (_) { /* non-fatal */ }
  try { _discoverPiModels(discovered, seenIds, home); } catch (_) { /* non-fatal */ }
  try { _discoverKonohaAgentModels(discovered, seenIds); } catch (_) { /* non-fatal */ }

  return discovered;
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
