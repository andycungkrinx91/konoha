/**
 * Shared SDLC task types, JSON normalization, schema migrations, and row mapping
 * for `sdlc_manager.ts`.
 */
'use strict';

import { swallow, type SqliteDatabase as Database } from '@konoha/kernel';

export interface TaskScope {
  sessionId?: string | null;
  client?: string | null;
  projectPath?: string | null;
}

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
  remediation_count?: unknown;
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
  remediation_count: number;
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

export const SDLC_MIGRATIONS = [
  "ALTER TABLE sdlc_tasks ADD COLUMN session_id TEXT DEFAULT '';",
  "ALTER TABLE sdlc_tasks ADD COLUMN client TEXT DEFAULT '';",
  'ALTER TABLE sdlc_tasks ADD COLUMN remediation_count INTEGER DEFAULT 0;',
  "ALTER TABLE projects ADD COLUMN hitl_mode TEXT DEFAULT 'enabled';",
  "ALTER TABLE projects ADD COLUMN advisor_mode TEXT DEFAULT 'realtime-idle';",
  'ALTER TABLE projects ADD COLUMN advisor_max_tokens INTEGER DEFAULT 8192;',
  'ALTER TABLE projects ADD COLUMN agent_input_token_quota INTEGER DEFAULT 100000;'
];

export function applySdlcMigrations(conn: Database): void {
  for (const s of SDLC_MIGRATIONS) {
    try {
      conn.exec(s);
    } catch (alterErr) {
      if (!/duplicate column name/i.test(alterErr instanceof Error ? alterErr.message : String(alterErr))) {
        swallow(alterErr, 'sdlc_manager:alterTable');
      }
    }
  }
}

export function safeJsonParse(str: unknown, fallback: Record<string, unknown> = {}): Record<string, unknown> {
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

export function parseSdlcTaskRow(row: Record<string, unknown>): SdlcTaskRecord {
  return {
    id: String(row.id || ''),
    description: String(row.description || ''),
    status: String(row.status || 'draft'),
    dor_result: safeJsonParse(row.dor_result, {}),
    review_mode: String(row.review_mode || 'self'),
    evidence: safeJsonParse(row.evidence, {}),
    slop_result: safeJsonParse(row.slop_result, {}),
    slop_cycles: Number(row.slop_cycles || 0),
    remediation_count: Number(row.remediation_count || 0),
    project_path: String(row.project_path || ''),
    session_id: String(row.session_id || ''),
    client: String(row.client || ''),
    created_at: String(row.created_at || ''),
    updated_at: String(row.updated_at || '')
  };
}
