/**
 * src/workflow/kage-reviewer/sdlc_contract_store.ts
 *
 * Canonical contract store and JSONL record persistence for Konoha SDLC.
 * Replaces internal markdown SDLC artifacts (plan.md, delegated.md, finding.md)
 * with structured contract JSONL records and durable SQLite `sdlc_contracts` state.
 */
'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import db = require('../../db');
import type Database = require('../../sqlite_driver');
import { swallow } from '../../swallowed_error';

export const CONTRACT_JSONL_NAME = 'contract.jsonl';
export const CONTRACT_SCHEMA_VERSION = 1;

export interface SdlcContractRecord {
  id: string;
  task_id: string;
  session_id: string;
  client: string;
  record_type: string;
  payload: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface RecordContractInput {
  id?: string;
  task_id: string;
  session_id?: string;
  client?: string;
  record_type: string;
  payload?: Record<string, unknown>;
}

type DbOrPath = string | Database | null;

export function ensureContractsTable(conn: Database): void {
  try {
    conn.exec(`
      CREATE TABLE IF NOT EXISTS sdlc_contracts (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        session_id TEXT DEFAULT '',
        client TEXT DEFAULT '',
        record_type TEXT NOT NULL,
        payload TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sdlc_contracts_task ON sdlc_contracts(task_id);
      CREATE INDEX IF NOT EXISTS idx_sdlc_contracts_session ON sdlc_contracts(session_id);
      CREATE INDEX IF NOT EXISTS idx_sdlc_contracts_client ON sdlc_contracts(client);
      CREATE INDEX IF NOT EXISTS idx_sdlc_contracts_type ON sdlc_contracts(record_type);
    `);
  } catch (err) {
    swallow(err, 'sdlc_contract_store.ensureContractsTable');
  }
}

function _safeJsonParse(str: unknown, fallback: Record<string, unknown> = {}): Record<string, unknown> {
  if (str === null || str === undefined || str === '') return fallback;
  if (typeof str === 'object') return str as Record<string, unknown>;
  let parsed: unknown = null;
  let parseErr: unknown = null;
  try {
    parsed = JSON.parse(String(str));
  } catch (err) {
    parseErr = err;
  }
  if (parseErr) {
    swallow(parseErr, 'sdlc_contract_store.safeJsonParse');
    return fallback;
  }
  return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : fallback;
}

function _parseContractRow(row: Record<string, unknown>): SdlcContractRecord {
  return {
    id: String(row.id || ''),
    task_id: String(row.task_id || ''),
    session_id: String(row.session_id || ''),
    client: String(row.client || ''),
    record_type: String(row.record_type || ''),
    payload: _safeJsonParse(row.payload, {}),
    created_at: String(row.created_at || ''),
    updated_at: String(row.updated_at || '')
  };
}

export function recordContract(
  input: RecordContractInput,
  dbPath: DbOrPath = null
): SdlcContractRecord | null {
  if (!input || !input.task_id || !input.record_type) return null;
  const ownConn = typeof dbPath === 'string' || dbPath === null;
  const conn = ownConn ? db.getConnection(dbPath) : (dbPath as Database);
  try {
    ensureContractsTable(conn);
    const id = input.id || `ctr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const taskId = String(input.task_id);
    const sessionId = String(input.session_id || '');
    const client = String(input.client || '');
    const recordType = String(input.record_type);
    const payloadStr = JSON.stringify(input.payload || {});
    const now = new Date().toISOString();

    conn.prepare(`
      INSERT OR REPLACE INTO sdlc_contracts
      (id, task_id, session_id, client, record_type, payload, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, taskId, sessionId, client, recordType, payloadStr, now, now);

    return {
      id,
      task_id: taskId,
      session_id: sessionId,
      client,
      record_type: recordType,
      payload: input.payload || {},
      created_at: now,
      updated_at: now
    };
  } finally {
    if (ownConn) {
      try { conn.close(); } catch (err) { swallow(err, 'sdlc_contract_store.closeConn'); }
    }
  }
}

export function getContracts(
  taskId: string | null | undefined,
  dbPath: DbOrPath = null
): SdlcContractRecord[] {
  if (!taskId) return [];
  const ownConn = typeof dbPath === 'string' || dbPath === null;
  const conn = ownConn ? db.getConnection(dbPath) : (dbPath as Database);
  try {
    ensureContractsTable(conn);
    const rows = conn.prepare(`
      SELECT * FROM sdlc_contracts WHERE task_id = ? ORDER BY created_at ASC
    `).all(taskId);
    return rows.map((r) => _parseContractRow(r as Record<string, unknown>));
  } finally {
    if (ownConn) {
      try { conn.close(); } catch (err) { swallow(err, 'sdlc_contract_store.closeConn'); }
    }
  }
}

export function getLatestContract(
  taskId: string | null | undefined,
  recordType?: string,
  dbPath: DbOrPath = null
): SdlcContractRecord | null {
  if (!taskId) return null;
  const ownConn = typeof dbPath === 'string' || dbPath === null;
  const conn = ownConn ? db.getConnection(dbPath) : (dbPath as Database);
  try {
    ensureContractsTable(conn);
    let row: Record<string, unknown> | null = null;
    if (recordType) {
      row = conn.prepare(`
        SELECT * FROM sdlc_contracts WHERE task_id = ? AND record_type = ? ORDER BY created_at DESC LIMIT 1
      `).get(taskId, recordType) as Record<string, unknown> | null;
    } else {
      row = conn.prepare(`
        SELECT * FROM sdlc_contracts WHERE task_id = ? ORDER BY created_at DESC LIMIT 1
      `).get(taskId) as Record<string, unknown> | null;
    }
    return row ? _parseContractRow(row) : null;
  } finally {
    if (ownConn) {
      try { conn.close(); } catch (err) { swallow(err, 'sdlc_contract_store.closeConn'); }
    }
  }
}

/**
 * Append or replace a contract event into `contract.jsonl` in `taskDir`.
 */
export function writeContractJsonlRecord(
  taskDir: string,
  record: Record<string, unknown>
): string {
  if (!taskDir) return '';
  fs.mkdirSync(taskDir, { recursive: true });
  const realDir = fs.realpathSync(taskDir);
  const jsonlPath = path.join(realDir, CONTRACT_JSONL_NAME);

  const entry = {
    schema_version: CONTRACT_SCHEMA_VERSION,
    timestamp: new Date().toISOString(),
    ...record
  };
  const line = `${JSON.stringify(entry)}\n`;
  fs.appendFileSync(jsonlPath, line, 'utf8');
  return jsonlPath;
}

/**
 * Read all parsed contract records from `contract.jsonl` in `taskDir`.
 */
export function readContractJsonlRecords(
  taskDir?: string | null
): Array<Record<string, unknown>> {
  if (!taskDir) return [];
  try {
    const realDir = fs.realpathSync(taskDir);
    const jsonlPath = path.join(realDir, CONTRACT_JSONL_NAME);
    if (!fs.existsSync(jsonlPath) || !fs.lstatSync(jsonlPath).isFile()) return [];
    const lines = fs.readFileSync(jsonlPath, 'utf8').split(/\r?\n/).filter(Boolean);
    const records: Array<Record<string, unknown>> = [];
    for (const l of lines) {
      try {
        const parsed = JSON.parse(l);
        if (parsed && typeof parsed === 'object') records.push(parsed);
      } catch (err) { swallow(err, 'sdlc_contract_store.readJsonlLine'); }
    }
    return records;
  } catch (err) {
    swallow(err, 'sdlc_contract_store.readContractJsonlRecords');
    return [];
  }
}

/**
 * Resolve latest plan text from `contract.jsonl` or SQLite database.
 */
export function getLatestPlanFromContract(
  taskDir?: string | null,
  taskId?: string | null,
  dbPath: DbOrPath = null
): string {
  if (taskDir) {
    const records = readContractJsonlRecords(taskDir);
    for (let i = records.length - 1; i >= 0; i--) {
      const r = records[i];
      if (r && r.record_type === 'plan') {
        const text = r.content || r.plan;
        if (typeof text === 'string' && text.trim()) return text.trim();
      }
    }
  }

  const effTaskId = taskId || (taskDir ? path.basename(taskDir) : null);
  if (effTaskId) {
    const dbRecord = getLatestContract(effTaskId, 'plan', dbPath);
    if (dbRecord && dbRecord.payload) {
      const text = dbRecord.payload.content || dbRecord.payload.plan;
      if (typeof text === 'string' && text.trim()) return text.trim();
    }
  }

  return '';
}

/**
 * Write a plan contract record to `contract.jsonl`, sync to SQLite, and clean up any legacy plan.md.
 */
export function writePlanContract(
  taskDir: string,
  taskId: string,
  planText: string,
  options: { sessionId?: string; client?: string; stage?: string } = {},
  dbPath: DbOrPath = null
): string {
  if (!taskDir || !planText.trim()) return '';
  fs.mkdirSync(taskDir, { recursive: true });
  const realDir = fs.realpathSync(taskDir);

  // Eliminate any legacy markdown plan artifact
  try {
    const legacyPlan = path.join(realDir, 'plan.md');
    if (fs.existsSync(legacyPlan)) fs.unlinkSync(legacyPlan);
  } catch (err) { swallow(err, 'sdlc_contract_store.writePlanContract.unlinkLegacy'); }

  const recordPayload = {
    plan: planText.trim(),
    content: planText.trim(),
    stage: options.stage || 'gate1'
  };

  const jsonlPath = writeContractJsonlRecord(realDir, {
    record_type: 'plan',
    task_id: taskId,
    session_id: options.sessionId || '',
    client: options.client || '',
    ...recordPayload
  });

  try {
    recordContract({
      task_id: taskId,
      session_id: options.sessionId || '',
      client: options.client || '',
      record_type: 'plan',
      payload: recordPayload
    }, dbPath);
  } catch (err) { swallow(err, 'sdlc_contract_store.writePlanContract.recordDb'); }

  return jsonlPath;
}

/**
 * Write a final report contract record to `contract.jsonl`, sync to SQLite, and clean up any legacy final_report.md.
 */
export function writeFinalReportContract(
  taskDir: string,
  taskId: string,
  reportText: string,
  options: { sessionId?: string; client?: string; meta?: Record<string, unknown> } = {},
  dbPath: DbOrPath = null
): string {
  if (!taskDir || !reportText) return '';
  fs.mkdirSync(taskDir, { recursive: true });
  const realDir = fs.realpathSync(taskDir);

  // Eliminate any legacy markdown report artifact
  try {
    const legacyReport = path.join(realDir, 'final_report.md');
    if (fs.existsSync(legacyReport)) fs.unlinkSync(legacyReport);
  } catch (err) { swallow(err, 'sdlc_contract_store.writeFinalReportContract.unlinkLegacy'); }

  const recordPayload = {
    report: reportText.trim(),
    content: reportText.trim(),
    meta: options.meta || {}
  };

  const jsonlPath = writeContractJsonlRecord(realDir, {
    record_type: 'final_report',
    task_id: taskId,
    session_id: options.sessionId || '',
    client: options.client || '',
    ...recordPayload
  });

  try {
    recordContract({
      task_id: taskId,
      session_id: options.sessionId || '',
      client: options.client || '',
      record_type: 'final_report',
      payload: recordPayload
    }, dbPath);
  } catch (err) { swallow(err, 'sdlc_contract_store.writeFinalReportContract.recordDb'); }

  return jsonlPath;
}
