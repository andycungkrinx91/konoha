#!/usr/bin/env node
/**
 * Helper script to query agent tool call statistics as JSON.
 * Pure Node.js replacement for src/agent_stats.py.
 */

'use strict';

import fs = require('fs');
import db = require('./db');

export interface AgentStatBucket {
  today: number;
  last7days: number;
  alltime: number;
}

export type AgentStatsResult = Record<string, AgentStatBucket> | { error: string };

export type PruneAgentStatsResult =
  | { success: true; deleted_count: number }
  | { error: string };

function _resolveDefaultDbPath(): string {
  return process.argv[2] && !process.argv[2].startsWith('--')
    ? process.argv[2]
    : (process.env.KONOHA_DB_PATH || db.DB_PATH);
}

function normalizeAgentName(rawName: unknown): string {
  if (!rawName || typeof rawName !== 'string') return '(direct)';
  let n = rawName.toLowerCase().trim();
  if (!n) return '(direct)';

  if (n.startsWith('mcp_')) n = n.slice(4);
  if (n.startsWith('delegate-to-')) n = n.slice(12);
  if (n.startsWith('delegate_to_')) n = n.slice(12);
  if (n.startsWith('delegate_')) n = n.slice(9);
  if (n.startsWith('delegate-')) n = n.slice(9);
  if (n === 'tokubetsu_jonin') n = 'tokubetsu-jonin';

  return n || '(direct)';
}

function getAgentStats(targetDbPath: string = _resolveDefaultDbPath()): AgentStatsResult {
  if (!fs.existsSync(targetDbPath)) {
    return { error: `Database not found at ${targetDbPath}` };
  }
  const conn = db.getDb(targetDbPath);
  try {
    conn.exec(`
      CREATE TABLE IF NOT EXISTS tool_calls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
        tool TEXT NOT NULL,
        query TEXT,
        returned_bytes INTEGER,
        total_library_bytes INTEGER,
        bytes_saved INTEGER,
        tokens_saved INTEGER,
        agent TEXT,
        client TEXT
      );
    `);

    const query = `
      SELECT
        LOWER(COALESCE(agent, '')) as agent_key,
        COUNT(CASE WHEN date(timestamp, 'localtime') >= date('now', 'localtime') THEN 1 END) as today,
        COUNT(CASE WHEN date(timestamp, 'localtime') >= date('now', '-7 days', 'localtime') THEN 1 END) as last7days,
        COUNT(*) as alltime
      FROM tool_calls
      GROUP BY agent_key
    `;

    const rows = conn.prepare(query).all();
    const results: Record<string, AgentStatBucket> = {};
    for (const row of rows) {
      const canonicalName = normalizeAgentName(row.agent_key);
      if (!results[canonicalName]) {
        results[canonicalName] = { today: 0, last7days: 0, alltime: 0 };
      }
      results[canonicalName].today += Number(row.today || 0);
      results[canonicalName].last7days += Number(row.last7days || 0);
      results[canonicalName].alltime += Number(row.alltime || 0);
    }
    return results;
  } catch (e) {
    return { error: (e as Error).message };
  } finally {
    // Windows keeps the database file locked while a handle is open, so a
    // caller that deletes its temp directory fails with EPERM. Always release.
    try { conn.close(); } catch (_) { /* best-effort */ }
  }
}

function pruneAgentStats(agentToPrune: string, targetDbPath: string = _resolveDefaultDbPath()): PruneAgentStatsResult {
  let conn: ReturnType<typeof db.getDb> | null = null;
  try {
    if (!fs.existsSync(targetDbPath)) {
      return { error: `Database not found at ${targetDbPath}` };
    }
    const norm = normalizeAgentName(agentToPrune);
    conn = db.getDb(targetDbPath);
    const info = conn.prepare(`
      DELETE FROM tool_calls
      WHERE LOWER(agent) = LOWER(?)
         OR LOWER(agent) = 'delegate-to-' || LOWER(?)
         OR LOWER(agent) = 'delegate_to_' || LOWER(?)
         OR LOWER(agent) = 'mcp_' || LOWER(?)
    `).run(norm, norm, norm, norm);
    return { success: true, deleted_count: Number(info.changes) };
  } catch (e) {
    return { error: (e as Error).message };
  } finally {
    try { if (conn) conn.close(); } catch (_) { /* best-effort */ }
  }
}

function _runCli(): void {
  const cliDbPath = _resolveDefaultDbPath();
  if (process.argv.includes('--prune')) {
    const pruneIdx = process.argv.indexOf('--prune');
    const agentToPrune = process.argv[pruneIdx + 1];
    try {
      if (!fs.existsSync(cliDbPath)) {
        console.log(JSON.stringify({ error: `Database not found at ${cliDbPath}` }));
        process.exit(1);
      }
      const conn = db.getDb(cliDbPath);
      const info = conn.prepare('DELETE FROM tool_calls WHERE LOWER(agent) = LOWER(?)').run(agentToPrune);
      console.log(JSON.stringify({ success: true, deleted_count: info.changes }));
      process.exit(0);
    } catch (e) {
      console.log(JSON.stringify({ error: (e as Error).message }));
      process.exit(1);
    }
  }
  const stats = getAgentStats(cliDbPath);
  console.log(JSON.stringify(stats));
  if ('error' in stats && typeof stats.error === 'string') process.exit(1);
}

const isCliEntrypoint =
  require.main === module ||
  Boolean(require.main && /[\\/]agent_stats\.js$/.test(require.main.filename));

if (isCliEntrypoint) {
  _runCli();
}

export {
  getAgentStats,
  getAgentStats as computeStats,
  normalizeAgentName,
  pruneAgentStats
};
