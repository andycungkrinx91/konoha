'use strict';

/**
 * src/client_task_ingest.ts — Ingest client-side active tasks into sdlc_tasks.
 *
 * Reads only Konoha-produced records in active_sessions (written by client_detection.js).
 * For each live session (<15m), upserts an sdlc_tasks row with:
 *   client=<client>, status='in_progress', id='session:'+session_id,
 *   description='Active <client> session in <project basename>', evidence={"source":"session"}
 * Auto-closes rows (status='completed') when session disappears or goes stale.
 */

import path = require('path');
import dbmod = require('./db');
import type KernelApi = require('@konoha/kernel');
type Database = KernelApi.SqliteDatabase;

type Statement = ReturnType<Database['prepare']>;

export interface IngestClientTasksOptions {
  dbPath?: string | null;
  force?: boolean;
  maxAgeMs?: number;
}

export interface IngestClientTasksResult {
  ingested_count: number;
  closed_count: number;
  memoized?: boolean;
  skipped?: boolean;
}

interface ActiveSessionRow {
  client: string;
  workspace_root: string;
  session_id: string;
  active_time: string | number;
}

interface TaskStatements {
  checkKonoha: Statement;
  checkTask: Statement;
  insertTask: Statement;
  updateTask: Statement;
  touchEvidence: Statement;
}

let lastIngestTime = 0;
const INGEST_MEMO_MS = 10 * 1000;
const DEFAULT_MAX_AGE_MS = 15 * 60 * 1000;

function safeJsonParse(str: unknown, fallback: Record<string, unknown>, context = 'payload'): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(String(str));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : fallback;
  } catch (err) {
    console.warn(`[client_task_ingest] Unparseable ${context}; falling back to defaults: ${(err as Error).message}`);
    return fallback;
  }
}

function parseActiveTime(t: unknown): number {
  if (!t) return 0;
  if (typeof t === 'number') return t;
  const str = String(t).trim();
  const iso = str.includes('T') ? str : str.replace(' ', 'T') + (str.endsWith('Z') ? '' : 'Z');
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? Date.now() : ms;
}

function resolveTimeExpr(cols: string[]): string {
  if (cols.includes('last_active_at') && cols.includes('updated_at')) return 'COALESCE(last_active_at, updated_at)';
  if (cols.includes('last_active_at')) return 'last_active_at';
  if (cols.includes('updated_at')) return 'updated_at';
  return "datetime('now')";
}

function splitLiveSessions(
  sessions: ActiveSessionRow[],
  nowMs: number,
  maxAgeMs: number
): { liveSessionIds: Set<string>; liveSessions: ActiveSessionRow[] } {
  const liveSessionIds = new Set<string>();
  const liveSessions: ActiveSessionRow[] = [];
  for (const s of sessions) {
    const activeMs = parseActiveTime(s.active_time);
    if (nowMs - activeMs <= maxAgeMs) {
      liveSessionIds.add(s.session_id);
      liveSessions.push(s);
    }
  }
  return { liveSessionIds, liveSessions };
}

function insertSessionTask(
  stmts: TaskStatements,
  session: ActiveSessionRow,
  taskId: string,
  desc: string,
  nowIso: string
): void {
  const evidence = JSON.stringify({ source: 'session', last_heartbeat_at: session.active_time || nowIso });
  stmts.insertTask.run(
    taskId,
    desc,
    session.workspace_root || '',
    session.session_id,
    session.client || '',
    evidence,
    nowIso,
    nowIso
  );
}

function applyLiveSession(stmts: TaskStatements, session: ActiveSessionRow, nowIso: string): number {
  if (stmts.checkKonoha.get(session.session_id)) return 0;

  const taskId = `session:${session.session_id}`;
  const projectBase = path.basename(session.workspace_root || '') || 'workspace';
  const desc = `Active ${session.client || 'client'} session in ${projectBase}`;
  const existingTask = stmts.checkTask.get(taskId) as { id?: string; status?: string; evidence?: string } | undefined;

  if (!existingTask) {
    insertSessionTask(stmts, session, taskId, desc, nowIso);
    return 1;
  }

  const ev = safeJsonParse(existingTask.evidence, {}, 'session evidence');
  ev.source = 'session';
  ev.last_heartbeat_at = session.active_time || nowIso;

  if (existingTask.status !== 'in_progress') {
    stmts.updateTask.run('in_progress', JSON.stringify(ev), nowIso, taskId);
    return 1;
  }

  stmts.touchEvidence.run(JSON.stringify(ev), nowIso, taskId);
  return 0;
}

function prepareTaskStatements(conn: Database): TaskStatements {
  return {
    checkKonoha: conn.prepare(`
      SELECT id FROM sdlc_tasks
      WHERE session_id = ? AND id NOT LIKE 'session:%'
      LIMIT 1
    `),
    checkTask: conn.prepare('SELECT id, status, evidence FROM sdlc_tasks WHERE id = ?'),
    insertTask: conn.prepare(`
      INSERT INTO sdlc_tasks (id, description, status, project_path, session_id, client, evidence, created_at, updated_at)
      VALUES (?, ?, 'in_progress', ?, ?, ?, ?, ?, ?)
    `),
    updateTask: conn.prepare(`
      UPDATE sdlc_tasks SET status = ?, evidence = ?, updated_at = ? WHERE id = ?
    `),
    touchEvidence: conn.prepare('UPDATE sdlc_tasks SET evidence = ?, updated_at = ? WHERE id = ?')
  };
}

function applyLiveSessions(
  conn: Database,
  sessions: ActiveSessionRow[],
  nowIso: string
): { ingestedCount: number; stmts: TaskStatements } {
  const stmts = prepareTaskStatements(conn);
  let ingestedCount = 0;
  for (const session of sessions) {
    ingestedCount += applyLiveSession(stmts, session, nowIso);
  }
  return { ingestedCount, stmts };
}

function closeStaleSessionTasks(
  conn: Database,
  stmts: TaskStatements,
  liveSessionIds: Set<string>,
  nowIso: string
): number {
  const activeTasks = conn.prepare(`
    SELECT id, session_id, evidence FROM sdlc_tasks
    WHERE id LIKE 'session:%' AND status = 'in_progress'
  `).all() as Array<{ id: string; session_id: string; evidence: string }>;

  let closedCount = 0;
  for (const task of activeTasks) {
    if (liveSessionIds.has(task.session_id)) continue;
    const ev = safeJsonParse(task.evidence, {}, 'session evidence');
    ev.source = 'session';
    ev.closed_at = nowIso;
    ev.close_reason = 'session_inactivity';
    stmts.updateTask.run('completed', JSON.stringify(ev), nowIso, task.id);
    closedCount += 1;
  }
  return closedCount;
}

function toActiveSessionRow(row: Record<string, unknown>): ActiveSessionRow {
  const active = row.active_time;
  return {
    client: String(row.client || ''),
    workspace_root: String(row.workspace_root || ''),
    session_id: String(row.session_id || ''),
    active_time: typeof active === 'number' ? active : String(active ?? '')
  };
}

function loadLiveSessions(
  conn: Database,
  nowMs: number,
  maxAgeMs: number
): { liveSessionIds: Set<string>; liveSessions: ActiveSessionRow[] } {
  const cols = conn.prepare('PRAGMA table_info(active_sessions)').all().map((c) => String(c.name || ''));
  const wsCol = cols.includes('workspace_root') ? 'workspace_root' : (cols.includes('project_path') ? 'project_path' : "''");
  const rawRows = conn.prepare(`
    SELECT client, ${wsCol} AS workspace_root, session_id, ${resolveTimeExpr(cols)} AS active_time
    FROM active_sessions
  `).all();
  return splitLiveSessions(rawRows.map(toActiveSessionRow), nowMs, maxAgeMs);
}

function closeConnection(conn: Database): void {
  try { conn.close(); } catch (_) { /* intentional best-effort fallback */ }
}

function ingestClientTasks(
  { dbPath = null, force = false, maxAgeMs = DEFAULT_MAX_AGE_MS }: IngestClientTasksOptions = {}
): IngestClientTasksResult {
  const nowMs = Date.now();
  if (!force && (nowMs - lastIngestTime < INGEST_MEMO_MS)) {
    return { ingested_count: 0, closed_count: 0, memoized: true };
  }
  lastIngestTime = nowMs;

  let conn: Database | null = null;
  try {
    conn = dbmod.getConnection(dbPath, false);

    const hasActiveSessions = conn.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'active_sessions'"
    ).get();
    const hasSdlcTasks = conn.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sdlc_tasks'"
    ).get();

    if (!hasActiveSessions || !hasSdlcTasks) {
      return { ingested_count: 0, closed_count: 0, skipped: true };
    }

    const { liveSessionIds, liveSessions } = loadLiveSessions(conn, nowMs, maxAgeMs);
    const nowIso = new Date(nowMs).toISOString();
    const { ingestedCount, stmts } = applyLiveSessions(conn, liveSessions, nowIso);
    const closedCount = closeStaleSessionTasks(conn, stmts, liveSessionIds, nowIso);

    return { ingested_count: ingestedCount, closed_count: closedCount };
  } finally {
    if (conn) closeConnection(conn);
  }
}

function resetIngestMemo(): void {
  lastIngestTime = 0;
}

export {
  ingestClientTasks,
  resetIngestMemo
};
