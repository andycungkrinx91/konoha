/**
 * src/workflow/kage-reviewer/sdlc_manager.ts — Konoha Native Medium-Weight SDLC Governance Layer.
 */
'use strict';

import * as path from 'path';
import { CORE_SCHEMA_DDL, dbFacade as db, getConfigValue, swallow, type SqliteDatabase as Database } from '@konoha/kernel';
import { loadClientDetection, loadPersonaMemory, loadRuntimeStateOptional } from '../../host_bridges.js';
import * as contractStore from './sdlc_contract_store';
import {
  checkReadiness,
  detectReviewIndependence,
  evaluateAntiSlopDeliveryGate,
  generateSlopFixTask
} from './sdlc_readiness';

const personaMemory = loadPersonaMemory();
type DbOrPath = string | null;

export interface TaskScope { sessionId?: string | null; client?: string | null; projectPath?: string | null; }

export interface TaskDataInput {
  id?: string;
  description?: string;
  task?: string;
  status?: string;
  dor_result?: unknown;
  review_mode?: string;
  evidence?: unknown;
  slop_result?: unknown;
  slop_cycles?: unknown;
  project_path?: string;
  session_id?: string;
  client?: string;
}

export interface SdlcTaskRecord {
  id: string;
  description: string;
  status: string;
  dor_result: Record<string, unknown>;
  review_mode: string;
  evidence: Record<string, unknown>;
  slop_result: Record<string, unknown>;
  slop_cycles: number;
  project_path: string;
  session_id: string;
  client: string;
  created_at: string;
  updated_at: string;
}

export interface ProjectSdlcConfig {
  dor_mode: string;
  review_mode: string;
  hitl_mode: string;
  advisor_mode: string;
  advisor_max_tokens: number;
  agent_input_token_quota: number;
}

const GateLevel = Object.freeze({
  ADVISORY: 'advisory',
  SOFT_MANDATORY: 'soft-mandatory',
  HARD_MANDATORY: 'hard-mandatory'
});

const SDLC_MIGRATIONS = [
  "ALTER TABLE sdlc_tasks ADD COLUMN session_id TEXT DEFAULT '';",
  "ALTER TABLE sdlc_tasks ADD COLUMN client TEXT DEFAULT '';",
  "ALTER TABLE projects ADD COLUMN hitl_mode TEXT DEFAULT 'enabled';",
  "ALTER TABLE projects ADD COLUMN advisor_mode TEXT DEFAULT 'realtime-idle';",
  "ALTER TABLE projects ADD COLUMN advisor_max_tokens INTEGER DEFAULT 8192;",
  "ALTER TABLE projects ADD COLUMN agent_input_token_quota INTEGER DEFAULT 100000;"
];

function applySdlcMigrations(conn: Database): void {
  for (const s of SDLC_MIGRATIONS) {
    try { conn.exec(s); } catch (alterErr) {
      if (!/duplicate column name/i.test(alterErr instanceof Error ? alterErr.message : String(alterErr))) swallow(alterErr, 'sdlc_manager:alterTable');
    }
  }
}

function getDbConn(dbPath: DbOrPath = null): Database {
  const conn = db.getConnection(dbPath);
  try {
    contractStore.ensureContractsTable(conn);
    conn.exec(`
      CREATE TABLE IF NOT EXISTS sdlc_tasks (
        id TEXT PRIMARY KEY, description TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft',
        dor_result TEXT DEFAULT '{}', review_mode TEXT DEFAULT 'self', evidence TEXT DEFAULT '{}',
        slop_result TEXT DEFAULT '{}', slop_cycles INTEGER DEFAULT 0, project_path TEXT DEFAULT '',
        session_id TEXT DEFAULT '', client TEXT DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sdlc_tasks_status ON sdlc_tasks(status);
      CREATE INDEX IF NOT EXISTS idx_sdlc_tasks_project ON sdlc_tasks(project_path);
      CREATE INDEX IF NOT EXISTS idx_sdlc_tasks_session ON sdlc_tasks(session_id);
      CREATE INDEX IF NOT EXISTS idx_sdlc_tasks_client ON sdlc_tasks(client);
    `);
    // Core schema (`projects`) applies at install; bare KONOHA_DB_PATH lacks it.
    if (!conn.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'projects'").get()) conn.exec(CORE_SCHEMA_DDL);
    applySdlcMigrations(conn);
  } catch (err) { swallow(err, 'sdlc_manager:getDbConn'); }
  return conn;
}

function generateTaskId(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).substring(2, 7);
  return `task_${ts}_${rand}`;
}

function safeJsonParse(str: unknown, fallback: Record<string, unknown> = {}): Record<string, unknown> {
  if (str === null || str === undefined || str === '') {
    return fallback;
  }
  if (typeof str === 'object') {
    return str as Record<string, unknown>;
  }
  let parsed: unknown = null;
  let parseErr: unknown = null;
  try {
    parsed = JSON.parse(String(str));
  } catch (err) {
    parseErr = err;
  }
  if (parseErr) {
    process.stderr.write(`[sdlc] safeJson: parse failed: ${(parseErr as Error).message}\n`);
    return fallback;
  }
  return (parsed !== null && typeof parsed === 'object') ? (parsed as Record<string, unknown>) : fallback;
}

function _resolveSessionId(data: TaskDataInput | string | null | undefined, projectPath?: string): string {
  if (data && typeof data === 'object' && data.session_id) return data.session_id;
  try {
    const cd = loadClientDetection();
    return cd.getActiveSessionId(projectPath || null) || '';
  } catch (_) {
    return '';
  }
}

function _resolveClient(data: TaskDataInput = {}): string {
  if (data.client) return data.client;
  // Consults host runtime_state before falling back to client_detection.
  try {
    const runtimeState = loadRuntimeStateOptional();
    const detected = runtimeState ? runtimeState.getActiveClient() : null;
    if (detected) return detected;
  } catch (_) { /* fall through to detection */ }
  try {
    const cd = loadClientDetection();
    return typeof cd.detectActiveClient === 'function' ? (cd.detectActiveClient() || '') : '';
  } catch (_) {
    return '';
  }
}

function _parseRow(row: Record<string, unknown>): SdlcTaskRecord {
  return {
    id: String(row.id || ''),
    description: String(row.description || ''),
    status: String(row.status || 'draft'),
    dor_result: safeJsonParse(row.dor_result, {}),
    review_mode: String(row.review_mode || 'self'),
    evidence: safeJsonParse(row.evidence, {}),
    slop_result: safeJsonParse(row.slop_result, {}),
    slop_cycles: Number(row.slop_cycles || 0),
    project_path: String(row.project_path || ''),
    session_id: String(row.session_id || ''),
    client: String(row.client || ''),
    created_at: String(row.created_at || ''),
    updated_at: String(row.updated_at || '')
  };
}

function createTask(data: TaskDataInput = {}, dbPath: DbOrPath = null): SdlcTaskRecord | null {
  const conn = getDbConn(dbPath);
  try {
    const id = data.id || generateTaskId();
    const description = (data.description || data.task || '').trim();
    const status = data.status || 'draft';
    const dorResult = (data.dor_result && typeof data.dor_result === 'object') ? JSON.stringify(data.dor_result) : String(data.dor_result || '{}');
    const reviewMode = data.review_mode || 'self';
    const evidence = (data.evidence && typeof data.evidence === 'object') ? JSON.stringify(data.evidence) : String(data.evidence || '{}');
    const slopResult = (data.slop_result && typeof data.slop_result === 'object') ? JSON.stringify(data.slop_result) : String(data.slop_result || '{}');
    const slopCycles = typeof data.slop_cycles === 'number' ? data.slop_cycles : 0;
    const projectPath = data.project_path || '';
    const sessionId = _resolveSessionId(data, projectPath);
    const client = _resolveClient(data);
    const now = new Date().toISOString();
    const stmt = conn.prepare(`
      INSERT OR REPLACE INTO sdlc_tasks
      (id, description, status, dor_result, review_mode, evidence, slop_result, slop_cycles, project_path, session_id, client, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(id, description, status, dorResult, reviewMode, evidence, slopResult, slopCycles, projectPath, sessionId, client, now, now);
    contractStore.recordContract({
      task_id: id, session_id: sessionId, client,
      record_type: 'task_created', payload: { description, status, project_path: projectPath }
    }, dbPath === ':memory:' ? conn : dbPath);
    const row = conn.prepare('SELECT * FROM sdlc_tasks WHERE id = ?').get(id);
    return row ? _parseRow(row) : null;
  } finally {
    try { conn.close(); } catch (_) { /* intentional best-effort fallback */ }
  }
}

function _matchesScope(row: Record<string, unknown>, scope: TaskScope | null): boolean {
  if (!scope || typeof scope !== 'object' || !row) return true;
  if (scope.sessionId && row.session_id && row.session_id !== scope.sessionId) return false;
  if (scope.client && row.client && row.client !== scope.client) return false;
  if (scope.projectPath && typeof row.project_path === 'string' && row.project_path) {
    const normScope = path.resolve(scope.projectPath);
    const normRow = path.resolve(row.project_path);
    if (normRow !== normScope && !normRow.startsWith(normScope + path.sep)) return false;
  }
  return true;
}

function getTask(id: string | null | undefined, dbPath: DbOrPath = null, scope: TaskScope | null = null): SdlcTaskRecord | null {
  if (!id) return null;
  const conn = getDbConn(dbPath);
  try {
    const row = conn.prepare('SELECT * FROM sdlc_tasks WHERE id = ?').get(id);
    if (!row || (scope && !_matchesScope(row, scope))) return null;
    return _parseRow(row);
  } finally {
    try { conn.close(); } catch (_) { /* intentional best-effort fallback */ }
  }
}

function _statusContract(taskId: string, row: Record<string, unknown>, status: string, evidence: Record<string, unknown>): contractStore.RecordContractInput {
  return { task_id: taskId, session_id: String(row.session_id || ''), client: String(row.client || ''), record_type: `status_${status}`, payload: { status, evidence } };
}

function _applyReconcileUpdates(conn: Database, staleRows: Record<string, unknown>[], maxAgeMs: number): contractStore.RecordContractInput[] {
  const now = new Date().toISOString();
  const updateStmt = conn.prepare(`UPDATE sdlc_tasks SET status = 'timed_out', evidence = ?, updated_at = ? WHERE id = ?`);
  const contractEvents: contractStore.RecordContractInput[] = [];
  for (const row of staleRows) {
    const ev = safeJsonParse(row.evidence, {});
    ev.reconciliation = { previous_status: row.status, reconciled_at: now, reason: `Task lease expired (inactivity > ${Math.round(maxAgeMs / 60000)}m)`, last_heartbeat_at: row.updated_at };
    const rowId = String(row.id);
    updateStmt.run(JSON.stringify(ev), now, rowId);
    contractEvents.push(_statusContract(rowId, row, 'timed_out', ev));
  }
  return contractEvents;
}

const HUMAN_GATED_STATUSES = Object.freeze(['pending_plan_approval', 'pending_human_signoff']);
const LEASE_STATUSES = Object.freeze(['in_progress', 'remediating']);

function reconcileStaleTasks(options: { maxAgeMs?: number } | number = {}, dbPath: DbOrPath = null): { reconciled_count: number; reconciled_ids: string[] } {
  const maxAgeMs = typeof options === 'number' ? options : (options.maxAgeMs || 30 * 60 * 1000);
  const conn = getDbConn(dbPath);
  let contractEvents: contractStore.RecordContractInput[] = [];
  try {
    const cutoff = new Date(Date.now() - maxAgeMs).toISOString();
    const candidateRows = conn.prepare(
      `SELECT id, status, evidence, updated_at, session_id, client FROM sdlc_tasks WHERE status IN (${LEASE_STATUSES.map(() => '?').join(', ')})`
    ).all(...LEASE_STATUSES);
    const claimable = candidateRows.filter((row) => {
      if (HUMAN_GATED_STATUSES.includes(String(row.status))) return false;
      const ev = safeJsonParse(row.evidence, {});
      const heartbeat = typeof ev.last_heartbeat_at === 'string' && ev.last_heartbeat_at ? ev.last_heartbeat_at : String(row.updated_at || '');
      return heartbeat < cutoff;
    });
    if (claimable.length > 0) contractEvents = _applyReconcileUpdates(conn, claimable, maxAgeMs);
  } finally {
    try { conn.close(); } catch (_) { /* intentional best-effort fallback */ }
  }
  for (const event of contractEvents) contractStore.recordContract(event, dbPath);
  return { reconciled_count: contractEvents.length, reconciled_ids: contractEvents.map((e) => e.task_id) };
}

function restartTask(taskId: string, options: { status?: string } = {}, dbPath: DbOrPath = null): SdlcTaskRecord | null {
  const conn = getDbConn(dbPath);
  let contractInput: contractStore.RecordContractInput | null = null;
  try {
    const task = conn.prepare('SELECT * FROM sdlc_tasks WHERE id = ?').get(taskId);
    if (!task) return null;
    const now = new Date().toISOString();
    const ev = safeJsonParse(task.evidence, {});
    ev.restarts = (Number(ev.restarts) || 0) + 1;
    ev.last_restart_at = now;
    const newStatus = options.status || 'in_progress';
    conn.prepare('UPDATE sdlc_tasks SET status = ?, evidence = ?, updated_at = ? WHERE id = ?').run(newStatus, JSON.stringify(ev), now, taskId);
    contractInput = _statusContract(taskId, task, newStatus, ev);
  } finally {
    try { conn.close(); } catch (_) { /* intentional best-effort fallback */ }
  }
  if (contractInput) contractStore.recordContract(contractInput, dbPath);
  return getTask(taskId, dbPath);
}

function listTasks(
  { projectPath = null, sessionId = null, client = null, status = null, limit = 50 }: {
    projectPath?: string | null;
    sessionId?: string | null;
    client?: string | null;
    status?: string | null;
    limit?: unknown;
  } = {},
  dbPath: DbOrPath = null
): SdlcTaskRecord[] {
  try { reconcileStaleTasks({}, dbPath); } catch (err) {
    swallow(err, 'sdlc_manager:listTasks_reconcile');
  }
  const conn = getDbConn(dbPath);
  try {
    let sql = 'SELECT * FROM sdlc_tasks WHERE 1=1';
    const params: Array<string | number> = [];

    if (projectPath) {
      const normProj = path.resolve(projectPath);
      sql += ' AND (project_path = ? OR project_path LIKE ?)';
      params.push(normProj, `${normProj}${path.sep}%`);
    }
    if (sessionId) {
      sql += ' AND session_id = ?';
      params.push(sessionId);
    }
    if (client) {
      sql += ' AND client = ?';
      params.push(client);
    }
    if (status) {
      sql += ' AND status = ?';
      params.push(status);
    }

    sql += ' ORDER BY updated_at DESC LIMIT ?';
    params.push(parseInt(String(limit), 10) || 50);

    const rows = conn.prepare(sql).all(...params);
    return rows.map(_parseRow);
  } finally {
    try { conn.close(); } catch (_) { /* intentional best-effort fallback */ }
  }
}

function updateTask(
  id: string | null | undefined,
  updates: TaskDataInput = {},
  dbPath: DbOrPath = null,
  scope: TaskScope | null = null
): SdlcTaskRecord | null {
  if (!id) return null;
  const conn = getDbConn(dbPath);
  try {
    const existing = conn.prepare('SELECT * FROM sdlc_tasks WHERE id = ?').get(id);
    if (!existing) {
      return createTask({
        id,
        description: updates.description || `Task ${id}`,
        status: updates.status || 'in_progress',
        dor_result: updates.dor_result || null,
        review_mode: updates.review_mode || 'self',
        evidence: updates.evidence || null,
        slop_result: updates.slop_result || null,
        slop_cycles: updates.slop_cycles || 0,
        project_path: updates.project_path || '',
        session_id: updates.session_id || _resolveSessionId(updates, updates.project_path || ''),
        client: updates.client || _resolveClient()
      }, dbPath);
    }

    if (scope && !_matchesScope(existing, scope)) return null;

    const fields: string[] = [];
    const values: Array<string | number> = [];

    const assignStr = (col: string, val: string): void => { fields.push(`${col} = ?`); values.push(val); };
    if (updates.description !== undefined) assignStr('description', updates.description);
    if (updates.status !== undefined) assignStr('status', updates.status);
    if (updates.dor_result !== undefined) assignStr('dor_result', typeof updates.dor_result === 'object' ? JSON.stringify(updates.dor_result) : String(updates.dor_result));
    if (updates.review_mode !== undefined) assignStr('review_mode', updates.review_mode);
    if (updates.evidence !== undefined) {
      const existingEvidence = safeJsonParse(existing.evidence, {});
      const mergedEvidence = (typeof updates.evidence === 'object' && updates.evidence !== null)
        ? { ...existingEvidence, ...updates.evidence }
        : updates.evidence;
      assignStr('evidence', typeof mergedEvidence === 'object' ? JSON.stringify(mergedEvidence) : String(mergedEvidence));
    }
    if (updates.slop_result !== undefined) assignStr('slop_result', typeof updates.slop_result === 'object' ? JSON.stringify(updates.slop_result) : String(updates.slop_result));
    if (updates.slop_cycles !== undefined) {
      fields.push('slop_cycles = ?');
      values.push(parseInt(String(updates.slop_cycles), 10) || 0);
    }
    if (updates.project_path !== undefined) assignStr('project_path', updates.project_path);
    if (updates.session_id !== undefined) assignStr('session_id', updates.session_id);
    if (updates.client !== undefined) assignStr('client', updates.client);

    assignStr('updated_at', new Date().toISOString());
    values.push(id);

    conn.prepare(`UPDATE sdlc_tasks SET ${fields.join(', ')} WHERE id = ?`).run(...values);
    if (updates.status !== undefined || updates.evidence !== undefined) {
      contractStore.recordContract({
        task_id: id,
        session_id: updates.session_id || String(existing.session_id || ''),
        client: updates.client || String(existing.client || ''),
        record_type: updates.status ? `status_${updates.status}` : 'task_updated',
        payload: {
          status: updates.status || existing.status,
          evidence: updates.evidence !== undefined ? updates.evidence : safeJsonParse(existing.evidence, {})
        }
      }, dbPath === ':memory:' ? conn : dbPath);
    }
    const updatedRow = conn.prepare('SELECT * FROM sdlc_tasks WHERE id = ?').get(id);
    return updatedRow ? _parseRow(updatedRow) : null;
  } finally {
    try { conn.close(); } catch (_) { /* intentional best-effort fallback */ }
  }
}

function deleteTask(id: string | null | undefined, dbPath: DbOrPath = null, scope: TaskScope | null = null): boolean {
  if (!id) return false;
  const conn = getDbConn(dbPath);
  try {
    if (scope) {
      const existing = conn.prepare('SELECT * FROM sdlc_tasks WHERE id = ?').get(id);
      if (!existing || !_matchesScope(existing, scope)) return false;
    }
    const info = conn.prepare('DELETE FROM sdlc_tasks WHERE id = ?').run(id);
    return info.changes > 0;
  } finally {
    try { conn.close(); } catch (_) { /* intentional best-effort fallback */ }
  }
}

function deleteTasks(
  { projectPath = null, sessionId = null, client = null, status = null, all = false }: {
    projectPath?: string | null;
    sessionId?: string | null;
    client?: string | null;
    status?: string | null;
    all?: boolean;
  } = {},
  dbPath: DbOrPath = null
): { deleted: number } {
  const conn = getDbConn(dbPath);
  try {
    if (all) {
      const info = conn.prepare('DELETE FROM sdlc_tasks').run();
      return { deleted: Number(info.changes) };
    }

    let sql = 'DELETE FROM sdlc_tasks WHERE 1=1';
    const params: string[] = [];

    if (projectPath) {
      const normProj = path.resolve(projectPath);
      sql += ' AND (project_path = ? OR project_path LIKE ?)';
      params.push(normProj, `${normProj}${path.sep}%`);
    }
    if (sessionId) {
      sql += ' AND session_id = ?';
      params.push(sessionId);
    }
    if (client) {
      sql += ' AND client = ?';
      params.push(client);
    }
    if (status) {
      sql += ' AND status = ?';
      params.push(status);
    }

    if (params.length === 0) {
      return { deleted: 0 };
    }

    const info = conn.prepare(sql).run(...params);
    return { deleted: Number(info.changes) };
  } finally {
    try { conn.close(); } catch (_) { /* intentional best-effort fallback */ }
  }
}

function clearTasks(dbPath: DbOrPath = null): { deleted: number } {
  return deleteTasks({ all: true }, dbPath);
}

function recordEvidence(
  id: string | null | undefined,
  evidenceData: Record<string, unknown> & { is_phase_dispatch?: unknown; verified?: unknown; project_path?: string; session_id?: string; client?: string },
  dbPath: DbOrPath = null,
  scope: TaskScope | null = null
): SdlcTaskRecord | null {
  if (!id) return null;
  const existing = getTask(id, dbPath, scope);
  if (!existing) {
    return createTask({
      id,
      description: `Task ${id}`,
      status: evidenceData.is_phase_dispatch ? 'in_progress' : (evidenceData.verified ? 'completed' : 'unverified'),
      evidence: evidenceData,
      project_path: evidenceData.project_path || '',
      session_id: evidenceData.session_id || '',
      client: evidenceData.client || ''
    }, dbPath);
  }

  const existingEv = (typeof existing.evidence === 'object' && existing.evidence !== null) ? existing.evidence : {};
  const mergedEv = { ...existingEv, ...evidenceData };

  return updateTask(id, {
    evidence: mergedEv,
    status: evidenceData.is_phase_dispatch ? (existing.status || 'in_progress') : (evidenceData.verified ? 'completed' : (existing.status === 'completed' ? 'completed' : 'unverified')),
    project_path: existing.project_path || evidenceData.project_path || '',
    session_id: existing.session_id || evidenceData.session_id || '',
    client: existing.client || evidenceData.client || ''
  }, dbPath, scope);
}

function recordSlopResult(
  id: string | null | undefined,
  slopResult: unknown,
  slopCycles: number | null = null,
  dbPath: DbOrPath = null
): SdlcTaskRecord | null {
  if (!id) return null;
  const existing = getTask(id, dbPath);
  const cycles = slopCycles !== null ? slopCycles : (existing ? existing.slop_cycles : 0);

  if (!existing) {
    return createTask({
      id,
      description: `Task ${id}`,
      slop_result: slopResult,
      slop_cycles: cycles
    }, dbPath);
  }

  return updateTask(id, {
    slop_result: slopResult,
    slop_cycles: cycles
  }, dbPath);
}

// Derive the same canonicalized keys the writer stored so win32/relative lookups match.
function projectLookupKeys(projectPath: string): { hash: string; canonical: string } {
  return {
    hash: personaMemory.computeProjectHash(projectPath),
    canonical: path.resolve(projectPath)
  };
}

const AGENT_INPUT_QUOTA_MIN = 1000;
const AGENT_INPUT_QUOTA_MAX = 2000000;

function _clampAgentInputQuota(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < AGENT_INPUT_QUOTA_MIN) return null;
  return Math.min(AGENT_INPUT_QUOTA_MAX, Math.max(AGENT_INPUT_QUOTA_MIN, Math.floor(num)));
}

function _resolveDefaultAgentInputQuota(): number {
  const envQuota = _clampAgentInputQuota(process.env.KONOHA_AGENT_INPUT_TOKEN_QUOTA);
  if (envQuota !== null) return envQuota;
  const cfgQuota = _clampAgentInputQuota(getConfigValue('agent_input_token_quota', 100000));
  return cfgQuota !== null ? cfgQuota : 100000;
}

function getProjectSdlcConfig(projectPath: string | null | undefined, dbPath: DbOrPath = null): ProjectSdlcConfig {
  const envHitl = process.env.KONOHA_HITL_MODE;
  const envAdvisor = process.env.KONOHA_ADVISOR_MODE;
  const envQuota = _clampAgentInputQuota(process.env.KONOHA_AGENT_INPUT_TOKEN_QUOTA);
  const defaultQuota = _resolveDefaultAgentInputQuota();
  const fallbackCfg = (): ProjectSdlcConfig => ({
    dor_mode: 'advisory',
    review_mode: 'self',
    hitl_mode: envHitl || 'enabled',
    advisor_mode: envAdvisor || 'realtime-idle',
    advisor_max_tokens: 8192,
    agent_input_token_quota: defaultQuota
  });
  if (!projectPath) return fallbackCfg();
  const conn = getDbConn(dbPath);
  try {
    const keys = projectLookupKeys(projectPath);
    const row = conn.prepare(`
      SELECT dor_mode, review_mode, hitl_mode, advisor_mode, advisor_max_tokens, agent_input_token_quota FROM projects
      WHERE project_hash = ? OR project_path = ?
      LIMIT 1
    `).get(keys.hash, keys.canonical);

    const rowQuota = row ? _clampAgentInputQuota(row.agent_input_token_quota) : null;
    return {
      dor_mode: row && typeof row.dor_mode === 'string' && row.dor_mode ? row.dor_mode : 'advisory',
      review_mode: row && typeof row.review_mode === 'string' && row.review_mode ? row.review_mode : 'self',
      hitl_mode: envHitl || (row && typeof row.hitl_mode === 'string' && row.hitl_mode ? row.hitl_mode : 'enabled'),
      advisor_mode: envAdvisor || (row && typeof row.advisor_mode === 'string' && row.advisor_mode ? row.advisor_mode : 'realtime-idle'),
      advisor_max_tokens: row && Number.isFinite(Number(row.advisor_max_tokens))
        ? Math.min(8192, Math.max(250, Number(row.advisor_max_tokens))) : 8192,
      agent_input_token_quota: envQuota !== null ? envQuota : (rowQuota !== null ? rowQuota : defaultQuota)
    };
  } catch (err) {
    swallow(err, 'sdlc_manager:getProjectSdlcConfig');
    return fallbackCfg();
  } finally {
    try { conn.close(); } catch (_) { /* intentional best-effort fallback */ }
  }
}

function setProjectSdlcConfig(
  projectPath: string,
  {
    dor_mode = null,
    review_mode = null,
    hitl_mode = null,
    advisor_mode = null,
    advisor_max_tokens = null,
    agent_input_token_quota = null
  }: {
    dor_mode?: string | null;
    review_mode?: string | null;
    hitl_mode?: string | null;
    advisor_mode?: string | null;
    advisor_max_tokens?: unknown;
    agent_input_token_quota?: unknown;
  },
  dbPath: DbOrPath = null
): ProjectSdlcConfig {
  if (!projectPath) throw new Error('Project path is required to set SDLC configuration.');
  const conn = getDbConn(dbPath);
  try {
    const keys = projectLookupKeys(projectPath);
    const selectRow = 'SELECT project_hash, dor_mode, review_mode, hitl_mode, advisor_mode, advisor_max_tokens, agent_input_token_quota FROM projects WHERE project_hash = ? OR project_path = ?';
    let row = conn.prepare(selectRow).get(keys.hash, keys.canonical);
    if (!row) {
      personaMemory.saveOrUpdateProject(projectPath, '', null, dbPath || db.DB_PATH);
      row = conn.prepare(selectRow).get(keys.hash, keys.canonical);
    }

    const updates: string[] = [];
    const params: Array<string | number> = [];
    const pushUpdate = (col: string, val: string | number): void => { updates.push(`${col} = ?`); params.push(val); };
    if (dor_mode !== null) pushUpdate('dor_mode', (dor_mode === 'enforced' || dor_mode === 'hard-mandatory') ? 'enforced' : 'advisory');
    if (review_mode !== null) pushUpdate('review_mode', review_mode === 'cross-provider' ? 'cross-provider' : 'self');
    if (hitl_mode !== null) pushUpdate('hitl_mode', (hitl_mode === 'disabled' || hitl_mode === 'autonomous') ? 'disabled' : 'enabled');
    if (advisor_mode !== null) pushUpdate('advisor_mode', ['realtime-idle', 'turn-gate', 'off'].includes(String(advisor_mode)) ? String(advisor_mode) : 'realtime-idle');
    if (advisor_max_tokens !== null && Number.isFinite(Number(advisor_max_tokens))) pushUpdate('advisor_max_tokens', Math.min(8192, Math.max(250, Math.floor(Number(advisor_max_tokens)))));
    if (agent_input_token_quota !== null && agent_input_token_quota !== undefined && Number.isFinite(Number(agent_input_token_quota))) {
      pushUpdate('agent_input_token_quota', Math.min(AGENT_INPUT_QUOTA_MAX, Math.max(AGENT_INPUT_QUOTA_MIN, Math.floor(Number(agent_input_token_quota)))));
    }
    if (updates.length > 0 && row) {
      pushUpdate('updated_at', new Date().toISOString());
      params.push(String(row.project_hash));
      conn.prepare(`UPDATE projects SET ${updates.join(', ')} WHERE project_hash = ?`).run(...params);
    }
    return getProjectSdlcConfig(projectPath, dbPath);
  } finally {
    try { conn.close(); } catch (_) { /* intentional best-effort fallback */ }
  }
}

function hasExplicitHitlEnabled(projectPath: string | null | undefined, dbPath: DbOrPath = null): boolean {
  if (!projectPath) return false;
  let conn: Database | null = null;
  try {
    conn = getDbConn(dbPath);
    const hash = personaMemory.computeProjectHash(projectPath);
    const row = conn.prepare('SELECT hitl_mode FROM projects WHERE project_hash = ?').get(hash);
    if (!row) return false;
    return String(row.hitl_mode || 'enabled').toLowerCase() !== 'disabled';
  } catch (_) {
    return false;
  } finally {
    if (conn) {
      try { conn.close(); } catch (_) { /* intentional best-effort fallback */ }
    }
  }
}

function resumeTask(taskId: string, scope: TaskScope | null = null, dbPath: DbOrPath = null): SdlcTaskRecord | null {
  const task = getTask(taskId, dbPath, scope);
  if (!task) return null;
  const now = new Date().toISOString();
  const ev = { ...task.evidence, last_heartbeat_at: now, resumed_at: now };
  updateTask(taskId, { evidence: ev }, dbPath, scope);
  return getTask(taskId, dbPath, scope);
}

const { recordContract, getContracts, getLatestContract, writePlanContract, getLatestPlanFromContract, writeFinalReportContract } = contractStore;

export {
  GateLevel, generateTaskId, createTask, getTask, listTasks, updateTask,
  deleteTask, deleteTasks, clearTasks, recordEvidence, recordSlopResult,
  getProjectSdlcConfig, setProjectSdlcConfig, hasExplicitHitlEnabled,
  checkReadiness, detectReviewIndependence, evaluateAntiSlopDeliveryGate,
  generateSlopFixTask, reconcileStaleTasks, restartTask, resumeTask,
  safeJsonParse, recordContract, getContracts, getLatestContract,
  writePlanContract, getLatestPlanFromContract, writeFinalReportContract
};
