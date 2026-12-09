#!/usr/bin/env node
'use strict';

/**
 * Lightweight tool-call logger for non-server tool paths (file router, file_tools_mcp.js).
 * Inserts a row into the `tool_calls` table inside ~/.konoha/konoha.db.
 */

import fs = require('fs');
import path = require('path');
import dbModule = require('./db');
import tokenUsage = require('@konoha/primitives');
import kernel = require('@konoha/kernel');
type Database = kernel.SqliteDatabase;

const { acquirePooledConnection, DB_PATH } = dbModule;

const DEFAULT_BASELINE = 550000; // ~140k tokens — matches server.js fallback

function detectActiveClient(): string {
  const ctxClient = typeof kernel.getMcpContext === 'function' ? kernel.getMcpContext()?.client : undefined;
  if (ctxClient) return ctxClient;
  const activeClient = typeof kernel.getActiveClient === 'function' ? kernel.getActiveClient() : undefined;
  if (activeClient && activeClient !== 'unattributed' && activeClient !== 'unknown') return activeClient;
  return kernel.detectClientFromEnv();
}

function _loadBoundedFileToolNames(): readonly string[] {
  for (const candidate of ['./file_tools_router', '../src/file_tools_router']) {
    try {
      const mod = require(candidate) as { BOUNDED_FILE_TOOL_NAMES?: readonly string[] };
      if (Array.isArray(mod.BOUNDED_FILE_TOOL_NAMES)) return mod.BOUNDED_FILE_TOOL_NAMES;
    } catch (_) { /* layout without that candidate */ }
  }
  return [];
}

const [
  TOOL_READ_HEAD,
  TOOL_READ_RANGE,
  TOOL_FILE_INFO,
  TOOL_TOKEN_GREP,
  TOOL_STRUCTURE,
  TOOL_FIND_CLEAN
] = _loadBoundedFileToolNames();

function _resolveTargetFilePath(query: unknown): string | null {
  if (typeof query !== 'string') return null;
  try {
    const parsed = JSON.parse(query) as Record<string, unknown>;
    const raw = parsed.path || parsed.file_path || parsed.filepath || parsed.dir;
    return typeof raw === 'string' ? raw : null;
  } catch (_) {
    return query;
  }
}

function _resolveFileToolBaseline(query: unknown, returnedBytes: number): number {
  let resolvedSize = 0;
  try {
    const rawTarget = _resolveTargetFilePath(query);
    if (rawTarget) {
      const checkPath = path.isAbsolute(rawTarget) ? rawTarget : path.resolve(process.cwd(), rawTarget);
      if (fs.existsSync(checkPath)) {
        const st = fs.statSync(checkPath);
        resolvedSize = st.isFile() ? st.size : 0;
      }
    }
  } catch (_) { /* intentional best-effort fallback */ }
  return Math.max(returnedBytes || 0, resolvedSize);
}

function _extractQueryKeywords(query: unknown): string[] {
  let extracted: unknown = query;
  if (typeof query === 'string' && query.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(query) as Record<string, unknown>;
      extracted = parsed.query || parsed.keyword || parsed.keywords || parsed.name || query;
    } catch (_) { /* intentional best-effort fallback */ }
  }
  return String(extracted || '').replace(/[^\w\s]/g, ' ').trim().split(/\s+/).filter(Boolean);
}

function _resolveSkillSearchBaseline(conn: Database, query: unknown, returnedBytes: number): number {
  let baseline = returnedBytes || 0;
  try {
    const words = _extractQueryKeywords(query);
    if (words.length === 0) return baseline;
    let totalMatched = 0;
    try {
      const ftsMatch = words.map((w) => `"${w.replace(/"/g, '""')}*"`).join(' OR ');
      const ftsRow = conn.prepare(`
        SELECT COALESCE(SUM(s.byte_size), 0) as total_matched
        FROM (
          SELECT rowid FROM skills_fts WHERE skills_fts MATCH ? LIMIT 10
        ) f
        JOIN skills s ON s.rowid = f.rowid
      `).get(ftsMatch) as { total_matched?: number } | undefined;
      if (ftsRow && ftsRow.total_matched && ftsRow.total_matched > 0) {
        totalMatched = Number(ftsRow.total_matched);
      }
    } catch (_) {
      const lk = '%' + words[0] + '%';
      const likeRow = conn.prepare(`
        SELECT COALESCE(SUM(byte_size), 0) as total_matched
        FROM (SELECT byte_size FROM skills WHERE tags LIKE ? OR name LIKE ? OR skill_name LIKE ? LIMIT 5)
      `).get(lk, lk, lk) as { total_matched?: number } | undefined;
      if (likeRow && likeRow.total_matched && likeRow.total_matched > 0) {
        totalMatched = Number(likeRow.total_matched);
      }
    }
    if (totalMatched > 0) {
      baseline = Math.max(baseline, totalMatched);
    }
  } catch (_) { /* intentional best-effort fallback */ }
  return baseline;
}

function _resolveGetSkillBaseline(conn: Database, query: unknown, returnedBytes: number): number {
  let baseline = returnedBytes || 0;
  try {
    let skillTarget: unknown = query;
    if (typeof query === 'string' && query.startsWith('{')) {
      try {
        skillTarget = (JSON.parse(query) as Record<string, unknown>).name || query;
      } catch (_) { /* intentional best-effort fallback */ }
    }
    const targetStr = String(skillTarget || '');
    const sRow = conn.prepare('SELECT byte_size FROM skills WHERE name = ? OR name LIKE ? LIMIT 1').get(targetStr, `%/${targetStr}`) as { byte_size?: number } | undefined;
    if (sRow && sRow.byte_size) {
      baseline = Math.max(baseline, Number(sRow.byte_size));
    }
  } catch (_) { /* intentional best-effort fallback */ }
  return baseline;
}

function _resolveCorpusBaseline(_conn: Database, tool: string, query: unknown, returnedBytes: number): number {
  const ret = returnedBytes || 0;
  try {
    if (tool === TOOL_TOKEN_GREP || tool === TOOL_FIND_CLEAN) {
      return _resolveFileToolBaseline(query, ret);
    }
    return ret;
  } catch (_) {
    return ret;
  }
}

function _calculateBaseline(
  conn: Database,
  tool: string,
  query: unknown,
  returnedBytes: number,
  explicitBaseline?: number | null
): number {
  const ret = returnedBytes || 0;
  if (typeof explicitBaseline === 'number' && Number.isFinite(explicitBaseline) && explicitBaseline > 0) {
    return Math.max(ret, explicitBaseline);
  }
  if ([TOOL_READ_HEAD, TOOL_READ_RANGE, TOOL_FILE_INFO, TOOL_STRUCTURE].includes(tool)) {
    return _resolveFileToolBaseline(query, returnedBytes);
  }
  if (tool === 'find_skill') {
    return _resolveSkillSearchBaseline(conn, query, returnedBytes);
  }
  if (tool === 'get_skill') {
    return _resolveGetSkillBaseline(conn, query, returnedBytes);
  }
  if (tool === TOOL_TOKEN_GREP || tool === TOOL_FIND_CLEAN || ['list_skills', 'optimize_report'].includes(tool)) {
    return _resolveCorpusBaseline(conn, tool, query, returnedBytes);
  }
  return ret;
}

export interface ToolLogOptions {
  agent?: string | null;
  client?: string | null;
  usage?: unknown;
}

/**
 * Log a tool call.
 */
function log(
  tool: string,
  query: string,
  returnedBytes: number,
  opts: string | ToolLogOptions | null = null,
  _baselineBytes?: number | null
): unknown {
  const fromOptions = Boolean(opts && typeof opts === 'object' && !Array.isArray(opts));
  const optObj = fromOptions ? (opts as ToolLogOptions) : null;
  const client = (optObj ? optObj.client : (typeof opts === 'string' ? opts : null))
    || detectActiveClient()
    || 'unattributed';
  const usage = optObj ? (optObj.usage ?? null) : null;
  const agent = kernel.resolveAttributedAgent(optObj ? optObj.agent : null, tool, query);
  const conn = acquirePooledConnection(null, false);
  try {
    const retBytes = typeof returnedBytes === 'number' && Number.isFinite(returnedBytes) ? returnedBytes : 0;
    const baseline = _calculateBaseline(conn, tool, query, retBytes, _baselineBytes);
    const bytesSaved = Math.max(baseline - retBytes, 0);
    const tokensSaved = Math.floor(bytesSaved / 4);

    // Usage columns are written only from a provider payload. Absent that they stay NULL.
    const measured = tokenUsage.normalizeUsage(usage);
    const info = conn.prepare(`
      INSERT INTO tool_calls
      (tool, query, returned_bytes, total_library_bytes, bytes_saved, tokens_saved, agent, client,
       input_tokens, output_tokens, cached_tokens)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      String(tool || '').slice(0, 200),
      String(query || '').slice(0, 2000),
      retBytes,
      baseline,
      bytesSaved,
      tokensSaved,
      String(agent || 'sannin').slice(0, 100),
      String(client || 'unattributed').slice(0, 100),
      measured.available ? measured.input_tokens : null,
      measured.available ? measured.output_tokens : null,
      measured.available ? measured.cache_read_input_tokens : null
    );
    return info;
  } catch (err) {
    require('@konoha/kernel').swallow(err, 'tools_savings_logger:log');
    return undefined;
  } finally {
    try { conn.close(); } catch (closeErr) {
      require('@konoha/kernel').swallow(closeErr, 'tools_savings_logger:close');
    }
  }
}

/**
 * Prunes tool_calls records older than the given retention period (default 90 days).
 */
function pruneToolCalls(
  retentionDays = 90,
  dbPath: string | null = null
): { deleted: number; retentionDays: number; error?: string } {
  const days = Math.max(Number(retentionDays) || 90, 1);
  const conn = acquirePooledConnection(dbPath || DB_PATH, false);
  try {
    const res = conn.prepare(`
      DELETE FROM tool_calls
      WHERE timestamp < datetime('now', '-' || ? || ' days')
    `).run(days) as { changes?: number };
    return { deleted: res.changes || 0, retentionDays: days };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { deleted: 0, retentionDays: days, error: msg };
  } finally {
    try { conn.close(); } catch (_) { /* ignore close error */ }
  }
}

const isDirectToolsSavingsCli = (() => {
  if (typeof require === 'undefined' || !require.main) return false;
  try {
    const entry = fs.realpathSync(require.main.filename);
    if (entry === fs.realpathSync(__filename)) return true;
    return entry.endsWith(`${path.sep}src${path.sep}tools_savings_logger.js`)
      || entry.endsWith(`${path.sep}.konoha${path.sep}tools_savings_logger.js`);
  } catch (_) {
    return false;
  }
})();

if (isDirectToolsSavingsCli) {
  if (process.argv.length < 5) {
    process.stderr.write('usage: tools_savings_logger.js <tool> <query> <returned_bytes> [client] [baseline_bytes]\n');
    process.exit(1);
  }
  try {
    const tool = process.argv[2];
    const query = process.argv[3];
    const returnedBytes = parseInt(process.argv[4], 10) || 0;
    const client = process.argv[5] || null;
    const baselineBytes = process.argv[6] ? parseInt(process.argv[6], 10) : null;
    log(tool, query, returnedBytes, client, baselineBytes);
  } catch (exc) {
    const msg = exc instanceof Error ? exc.message : String(exc);
    process.stderr.write(`[tools_savings_logger] ${msg}\n`);
    process.exit(1);
  }
}

export {
  log,
  pruneToolCalls,
  detectActiveClient,
  DEFAULT_BASELINE,
  DB_PATH
};
