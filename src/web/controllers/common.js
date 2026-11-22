'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { SKILLS_DB_DIR } = require('../../../bin/lib/paths');

const { sendSafeError, resolveSdlcProjectPath, PRIVATE_TARGET_PATTERNS, allowsPrivateBridgeTargets } = require('./safety');

const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB body size cap

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8'
  });
  res.end(JSON.stringify(data));
  return true;
}

function handleChunkLimit(chunk, state, targetRes, req) {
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

function parseBody(req, res = null, maxBytes = MAX_BODY_BYTES) {
  const targetRes = res || req._res || null;
  return new Promise((resolve, reject) => {
    let raw = '';
    const state = { bytesCount: 0, destroyed: false, maxBytes };
    req.on('data', chunk => {
      if (handleChunkLimit(chunk, state, targetRes, req)) raw += chunk;
    });
    req.on('end', () => {
      if (state.destroyed || state.bytesCount > state.maxBytes) return;
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (_) { resolve({}); }
    });
    req.on('error', err => {
      if (!state.destroyed) reject(err);
    });
  });
}

async function isDeleteConfirmed(req, parsedUrl) {
  if (parsedUrl.searchParams.get('confirm') === 'true') return true;
  try {
    const body = await parseBody(req);
    return Boolean(body && body.confirm === true);
  } catch (_) {
    return false;
  }
}

function isClientConfigured(id) {
  try {
    if (id === 'antigravity') {
      const cfgPath = path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json');
      if (!fs.existsSync(cfgPath)) return false;
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      return !!(cfg && cfg.mcpServers && (cfg.mcpServers['konoha'] || cfg.mcpServers['skills-db']));
    }
    if (id === 'cursor') {
      const cfgPath = path.join(os.homedir(), '.cursor', 'mcp.json');
      if (!fs.existsSync(cfgPath)) return false;
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      return !!(cfg && cfg.mcpServers && (cfg.mcpServers['konoha'] || cfg.mcpServers['skills-db']));
    }
    if (id === 'claudecode') {
      const cfgPath = path.join(os.homedir(), '.claude.json');
      if (!fs.existsSync(cfgPath)) return false;
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      return !!(cfg && cfg.mcpServers && (cfg.mcpServers['konoha'] || cfg.mcpServers['skills-db']));
    }
    if (id === 'opencode') {
      const p1 = path.join(os.homedir(), '.config', 'opencode', 'opencode.json');
      const p2 = path.join(os.homedir(), '.opencode', 'config.json');
      const target = fs.existsSync(p1) ? p1 : (fs.existsSync(p2) ? p2 : null);
      if (!target) return false;
      const cfg = JSON.parse(fs.readFileSync(target, 'utf8'));
      return !!(cfg && cfg.mcp && (cfg.mcp['konoha'] || cfg.mcp['skills-db']));
    }
    if (id === 'commandcode') {
      const cfgPath = path.join(os.homedir(), '.commandcode', 'mcp.json');
      if (!fs.existsSync(cfgPath)) return false;
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      return !!(cfg && cfg.mcpServers && (cfg.mcpServers['konoha'] || cfg.mcpServers['skills-db']));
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
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      return !!(cfg && cfg.mcpServers && (cfg.mcpServers['konoha'] || cfg.mcpServers['skills-db']));
    }
    if (id === 'omp') {
      const ompMgr = require('../../omp_manager');
      return ompMgr.getOmpStatus().configured;
    }
  } catch (_) {
    return false;
  }
  return false;
}

function getTrustedClientIp(req) {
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

function getClientSessionId(req) {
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

function isBrowserClient(req) {
  if (!req || !req.headers) return false;
  if (req.headers['sec-fetch-site'] || req.headers['sec-fetch-mode'] || req.headers['sec-ch-ua']) return true;
  const cookie = req.headers.cookie || '';
  if (cookie.includes('konoha_session=') || cookie.includes('konoha-web-token=')) return true;
  const ua = String(req.headers['user-agent'] || '');
  if (ua.includes('Mozilla/') || ua.includes('Chrome/') || ua.includes('Safari/')) return true;
  return false;
}

function spawnGatewayDaemon() {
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

const BLOCKED_HOST_PATTERNS = [
  /^169\.254\./,
  /^metadata\.google\.internal$/i,
  /^instance-data$/i,
  /^100\.100\.100\.200$/,
  /^fd00:/i,
  /^fe80:/i,
  /^::ffff:169\.254\./i
];

function validateBridgeTargetUrl(urlString) {
  if (typeof urlString !== 'string' || !urlString.trim()) {
    return { ok: false, reason: 'Empty or missing target URL' };
  }
  let parsed;
  try {
    parsed = new URL(urlString.trim());
  } catch (err) {
    return { ok: false, reason: `Malformed URL: ${err.message}` };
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

function resolveTokenValidator(sessionToken) {
  if (typeof sessionToken === 'function') return sessionToken;
  return (candidate) => Boolean(candidate) && candidate === sessionToken;
}

function extractRequestTokens(req) {
  const headerToken = req.headers['x-konoha-web-token'] ||
    (typeof req.headers['authorization'] === 'string' ? req.headers['authorization'].replace(/^Bearer\s+/i, '').trim() : null);
  const cookieHeader = req.headers.cookie || '';
  const cookieToken = cookieHeader.split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith('konoha-web-token='))
    .map((part) => part.slice('konoha-web-token='.length))[0] || null;
  let queryToken = null;
  if (typeof req.url === 'string' && req.url.includes('token=')) {
    try {
      queryToken = new URL(req.url, 'http://localhost').searchParams.get('token');
    } catch {
      queryToken = null;
    }
  }
  return [headerToken, cookieToken, queryToken].filter(Boolean);
}

function isAuthorizedRequest(req, sessionToken) {
  if (!req) return false;
  const webAuth = require('../../auth');
  const sessionId = getClientSessionId(req);
  if (sessionId && webAuth.getSession(sessionId)) return true;

  const validator = resolveTokenValidator(sessionToken);
  return extractRequestTokens(req).some((candidate) => validator(candidate));
}

function _addDiscoveredModel(discovered, seenIds, item) {
  if (item?.id && !seenIds.has(item.id)) {
    seenIds.add(item.id);
    discovered.push(item);
  }
}

function _parseOmpRowModels(row, discovered, seenIds) {
  if (!row.models) return;
  try {
    const list = JSON.parse(row.models);
    if (!Array.isArray(list)) return;
    for (const m of list) {
      _addDiscoveredModel(discovered, seenIds, {
        id: m?.id,
        model_name: m?.name || m?.id,
        bridge: m?.provider || 'omp',
        owned_by: m?.provider || 'omp',
        source: 'client:omp'
      });
    }
  } catch (_) { /* ignore */ }
}

function _discoverOmpModels(discovered, seenIds, HOME) {
  const ompDbPath = path.join(HOME, '.omp', 'agent', 'models.db');
  if (!fs.existsSync(ompDbPath)) return;
  const Database = require('../../sqlite_driver');
  const ompConn = new Database(ompDbPath);
  try {
    const rows = ompConn.prepare('SELECT models FROM model_cache').all();
    for (const row of rows) _parseOmpRowModels(row, discovered, seenIds);
  } finally {
    ompConn.close();
  }
}

function _discoverClaudeModels(discovered, seenIds, HOME) {
  const claudeJsonPath = path.join(HOME, '.claude.json');
  if (!fs.existsSync(claudeJsonPath)) return;
  const data = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8'));
  const cModels = data?.models || data?.customModels || [];
  if (!Array.isArray(cModels)) return;
  for (const m of cModels) {
    const id = typeof m === 'string' ? m : m?.id;
    _addDiscoveredModel(discovered, seenIds, {
      id,
      model_name: typeof m === 'object' && m.name ? m.name : id,
      bridge: 'claude',
      owned_by: 'claude',
      source: 'client:claudecode'
    });
  }
}

function _discoverOpenCodeModels(discovered, seenIds, HOME) {
  const opencodePath = path.join(HOME, '.config', 'opencode', 'opencode.json');
  if (!fs.existsSync(opencodePath)) return;
  const data = JSON.parse(fs.readFileSync(opencodePath, 'utf8'));
  if (!Array.isArray(data?.models)) return;
  for (const m of data.models) {
    const id = typeof m === 'string' ? m : m?.id;
    _addDiscoveredModel(discovered, seenIds, {
      id,
      model_name: id,
      bridge: 'opencode',
      owned_by: 'opencode',
      source: 'client:opencode'
    });
  }
}

function _collectPathModels(discovered, seenIds, paths, fields, meta) {
  for (const candidate of paths) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      const extra = Array.isArray(data.models) ? data.models : [];
      const models = [...fields.map((field) => data[field]), ...extra].filter(Boolean);
      for (const m of models) {
        const id = typeof m === 'string' ? m : m && m.id;
        _addDiscoveredModel(discovered, seenIds, {
          id,
          model_name: typeof m === 'object' && m.name ? m.name : id,
          bridge: meta.bridge,
          owned_by: meta.owned_by,
          source: meta.source
        });
      }
    } catch (err) {
      process.stderr.write(`[common] model discovery skipped for ${candidate}: ${err.message}\n`);
    }
  }
}

function _discoverCursorModels(discovered, seenIds, HOME) {
  _collectPathModels(
    discovered,
    seenIds,
    [
      path.join(HOME, '.cursor', 'argv.json'),
      path.join(HOME, '.cursor', 'mcp.json'),
      path.join(HOME, '.config', 'Cursor', 'User', 'settings.json')
    ],
    ['cursor.general.model', 'cursor.chat.defaultModel', 'model'],
    { bridge: 'cursor', owned_by: 'cursor', source: 'client:cursor' }
  );
}

function _discoverAntigravityModels(discovered, seenIds, HOME) {
  _collectPathModels(
    discovered,
    seenIds,
    [
      path.join(HOME, '.gemini', 'settings.json'),
      path.join(HOME, '.gemini', 'antigravity', 'config.json'),
      path.join(HOME, '.gemini', 'antigravity-cli', 'settings.json')
    ],
    ['model', 'defaultModel'],
    { bridge: 'antigravity', owned_by: 'antigravity', source: 'client:antigravity' }
  );
}

function _discoverCodexModels(discovered, seenIds, HOME) {
  const tomlPath = path.join(HOME, '.codex', 'config.toml');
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

function _discoverCommandCodeModels(discovered, seenIds, HOME) {
  _collectPathModels(
    discovered,
    seenIds,
    [
      path.join(HOME, '.commandcode', 'config.json'),
      path.join(HOME, '.commandcode', 'settings.json')
    ],
    ['model'],
    { bridge: 'commandcode', owned_by: 'commandcode', source: 'client:command-code' }
  );
}

function _discoverPiModels(discovered, seenIds, HOME) {
  _collectPathModels(
    discovered,
    seenIds,
    [
      path.join(HOME, '.pi', 'agent', 'settings.json'),
      path.join(HOME, '.pi', 'agent', 'models.json')
    ],
    ['defaultModel'],
    { bridge: 'pi', owned_by: 'pi', source: 'client:pi' }
  );
}

function _discoverKonohaAgentModels(discovered, seenIds) {
  try {
    const { getConnection } = require('../../db');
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

function discoverClientModels() {
  const discovered = [];
  const seenIds = new Set();
  const HOME = os.homedir();

  try { _discoverOmpModels(discovered, seenIds, HOME); } catch (_) { /* non-fatal */ }
  try { _discoverClaudeModels(discovered, seenIds, HOME); } catch (_) { /* non-fatal */ }
  try { _discoverCursorModels(discovered, seenIds, HOME); } catch (_) { /* non-fatal */ }
  try { _discoverAntigravityModels(discovered, seenIds, HOME); } catch (_) { /* non-fatal */ }
  try { _discoverCodexModels(discovered, seenIds, HOME); } catch (_) { /* non-fatal */ }
  try { _discoverOpenCodeModels(discovered, seenIds, HOME); } catch (_) { /* non-fatal */ }
  try { _discoverCommandCodeModels(discovered, seenIds, HOME); } catch (_) { /* non-fatal */ }
  try { _discoverPiModels(discovered, seenIds, HOME); } catch (_) { /* non-fatal */ }
  try { _discoverKonohaAgentModels(discovered, seenIds); } catch (_) { /* non-fatal */ }

  return discovered;
}

module.exports = {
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
