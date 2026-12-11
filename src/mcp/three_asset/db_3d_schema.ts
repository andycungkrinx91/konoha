'use strict';

import crypto = require('crypto');
import db3dQueries = require('./db_3d_queries');
import threeAssetDdl = require('@konoha/kernel');

export interface SqlitePreparedStmt {
  get: (...args: unknown[]) => Record<string, unknown> | undefined;
  all: (...args: unknown[]) => Record<string, unknown>[];
  run: (...args: unknown[]) => unknown;
}

export interface SqliteDbConnection extends db3dQueries.AssetQueryConnection {
  prepare: (sql: string) => SqlitePreparedStmt;
  exec: (sql: string) => unknown;
  transaction?: <T>(fn: () => T) => () => T;
}

export interface Llm3DRequestInput {
  request_id?: string;
  job_id?: string;
  request_kind?: string;
  provider?: string;
  model?: string | null;
  client_source?: string;
  input_tokens?: number | string;
  output_tokens?: number | string;
  total_tokens?: number | string;
  token_source?: string;
  est_cost_usd?: number | string;
  created_at?: string;
}

export interface Create3DJobInput {
  job_id: string;
  nonce: string;
  source_mode: string;
  status?: string;
  prompt?: string | null;
  negative_prompt?: string | null;
  input_image_rel_path?: string | null;
  input_image_sha256?: string | null;
  profile?: string;
  quality_preset?: string;
  requested_compute_mode?: string;
  effective_compute_mode?: string;
  compute_fallback_reason?: string | null;
  dsl_version?: string;
  dsl_payload_json?: string;
  domain_archetype?: string;
  manifold_kernel_version?: string | null;
  threejs_version?: string | null;
  raw_base_glb_sha256?: string | null;
  refinement_backend?: string;
  blender_version?: string | null;
  dcc_mcp_version?: string | null;
  model_used?: string | null;
  client_source?: string | null;
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  est_cost_usd?: number;
  staging_rel_dir: string;
  staging_cleaned?: number | boolean;
  repair_attempts?: number;
  error_stage?: string | null;
  error_code?: string | null;
  error_message?: string | null;
  created_at?: string;
  started_at?: string | null;
  completed_at?: string | null;
  parent_job_id?: string | null;
  parent_asset_id?: string | null;
  refine_instruction?: string | null;
  [key: string]: unknown;
}

export interface ValidationRecordInput {
  validation_id?: string;
  job_id?: string;
  asset_id?: string | null;
  validation_stage: string;
  validator_name?: string;
  validator_version?: string;
  attempt_number?: number;
  passed?: boolean | number;
  overall_score?: number;
  score_spec_11_rows_json?: unknown;
  manifold_status?: string;
  non_manifold_edges?: number;
  report_rel_path?: string | null;
  created_at?: string;
}

export interface PromotionInput {
  job?: Record<string, unknown>;
  asset: Record<string, unknown>;
  files?: Array<Record<string, unknown>>;
  validations?: ValidationRecordInput[];
}

const { listReadyAssets, getAssetById, getAssetFileByRole, getJobById } = db3dQueries;
const {
  MIGRATION_ID,
  CANONICAL_3D_TABLES,
  FORBIDDEN_LEGACY_PATTERNS,
  QUALITY_LADDER_MIGRATION_ID,
  QUALITY_LADDER_TABLES,
  safeIdent,
  runGate1PreCheckAudit,
  purgeLegacy3DTables,
  ensureAdditiveColumns,
  verifyAndApplyCanonicalSchema,
  applyQualityLadderMigration
} = threeAssetDdl;

/** Record per-request LLM token and cost telemetry */
function record3DLlmRequest(conn: SqliteDbConnection, reqRecord: Llm3DRequestInput | null | undefined): void {
  if (!conn || !reqRecord) return;
  const requestId = reqRecord.request_id || `req_3d_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const nowIso = reqRecord.created_at || new Date().toISOString();
  const inputTokens = Math.max(0, parseInt(String(reqRecord.input_tokens || 0), 10));
  const outputTokens = Math.max(0, parseInt(String(reqRecord.output_tokens || 0), 10));
  const totalTokens = Math.max(0, parseInt(String(reqRecord.total_tokens || (inputTokens + outputTokens)), 10));
  const estCostUsd = Math.max(0, Number(reqRecord.est_cost_usd || 0.0));

  const stmt = conn.prepare(`
    INSERT INTO llm_requests_3d (
      request_id, job_id, request_kind, provider, model, client_source,
      input_tokens, output_tokens, total_tokens, token_source, est_cost_usd, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let requestKind = reqRecord.request_kind || 'dsl_synthesis';
  if (requestKind === 'visual_critique') requestKind = 'image_vision';
  if (!['dsl_synthesis', 'image_vision', 'blender_agent_step', 'procedural_synthesis'].includes(requestKind)) {
    requestKind = 'image_vision';
  }

  stmt.run(
    requestId,
    reqRecord.job_id,
    requestKind,
    reqRecord.provider || 'default',
    reqRecord.model || 'inherited',
    reqRecord.client_source || 'yamanaka',
    inputTokens,
    outputTokens,
    totalTokens,
    reqRecord.token_source || 'provider_usage',
    estCostUsd,
    nowIso
  );
}

/** Aggregated 3D token and cost metrics across 6 filter windows */
function get3DTokenTelemetry(conn: SqliteDbConnection, range = 'today'): {
  range: string;
  total_requests: number;
  total_input_tokens: number;
  total_output_tokens: number;
  total_tokens: number;
  est_cost_usd: number;
} {
  if (!conn || typeof conn.prepare !== 'function') {
    return { range, total_requests: 0, total_input_tokens: 0, total_output_tokens: 0, total_tokens: 0, est_cost_usd: 0.0 };
  }

  let whereClause = '';
  const now = new Date();

  switch (range) {
    case 'today': {
      const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
      whereClause = `WHERE created_at >= '${startOfDay}'`;
      break;
    }
    case '24h': {
      const since24h = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
      whereClause = `WHERE created_at >= '${since24h}'`;
      break;
    }
    case '7d': {
      const since7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
      whereClause = `WHERE created_at >= '${since7d}'`;
      break;
    }
    case '30d': {
      const since30d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
      whereClause = `WHERE created_at >= '${since30d}'`;
      break;
    }
    case '60d': {
      const since60d = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000).toISOString();
      whereClause = `WHERE created_at >= '${since60d}'`;
      break;
    }
    case 'all':
    default:
      whereClause = '';
      break;
  }

  try {
    const row = conn.prepare(`
      SELECT
        COUNT(*) as total_requests,
        COALESCE(SUM(input_tokens), 0) as total_input_tokens,
        COALESCE(SUM(output_tokens), 0) as total_output_tokens,
        COALESCE(SUM(total_tokens), 0) as total_tokens,
        COALESCE(SUM(est_cost_usd), 0.0) as est_cost_usd
      FROM llm_requests_3d
      ${whereClause}
    `).get();

    return {
      range,
      total_requests: row ? Number(row.total_requests || 0) : 0,
      total_input_tokens: row ? Number(row.total_input_tokens || 0) : 0,
      total_output_tokens: row ? Number(row.total_output_tokens || 0) : 0,
      total_tokens: row ? Number(row.total_tokens || 0) : 0,
      est_cost_usd: row ? Number(Number(row.est_cost_usd || 0.0).toFixed(4)) : 0.0
    };
  } catch (_) {
    return { range, total_requests: 0, total_input_tokens: 0, total_output_tokens: 0, total_tokens: 0, est_cost_usd: 0.0 };
  }
}

function readDependencyVersion(pkgName: string): string | null {
  try {
    return (require(`${pkgName}/package.json`) as { version?: string }).version || null;
  } catch (_) {
    return null;
  }
}

function normalizeDbRefinementBackend(raw: unknown): 'dcc_mcp_blender' | 'deterministic_only' {
  return String(raw || '').trim() === 'dcc_mcp_blender' ? 'dcc_mcp_blender' : 'deterministic_only';
}

function normalizeDbRequestedComputeMode(mode: unknown): 'auto' | 'cpu' | 'gpu' {
  const norm = String(mode || 'auto').trim().toLowerCase();
  if (norm === 'cpu' || norm === 'gpu' || norm === 'auto') return norm;
  if (norm === 'igpu') return 'gpu';
  return 'auto';
}

function normalizeDbEffectiveComputeMode(mode: unknown): 'cpu' | 'gpu' {
  const norm = String(mode || 'cpu').trim().toLowerCase();
  if (norm === 'gpu' || norm === 'igpu') return 'gpu';
  return 'cpu';
}

/** Transactional Repository Helper: Create initial generation job record */
function createJobRecord(conn: SqliteDbConnection, job: Create3DJobInput): void {
  ensureAdditiveColumns(conn);
  const stmt = conn.prepare(`
    INSERT INTO generation_jobs (
      job_id, nonce, source_mode, status, prompt, negative_prompt,
      input_image_rel_path, input_image_sha256, profile, quality_preset,
      requested_compute_mode, effective_compute_mode, compute_fallback_reason,
      dsl_version, dsl_payload_json, domain_archetype, manifold_kernel_version,
      threejs_version, raw_base_glb_sha256, refinement_backend, blender_version,
      dcc_mcp_version, model_used, client_source, input_tokens, output_tokens,
      total_tokens, est_cost_usd, staging_rel_dir, staging_cleaned, repair_attempts,
      error_stage, error_code, error_message, created_at, started_at, completed_at,
      parent_job_id, parent_asset_id, refine_instruction
    ) VALUES (
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?
    )
  `);

  stmt.run(
    job.job_id, job.nonce, job.source_mode, job.status || 'pending', job.prompt || null, job.negative_prompt || null,
    job.input_image_rel_path || null, job.input_image_sha256 || null, job.profile || 'production_pbr', job.quality_preset || 'standard',
    normalizeDbRequestedComputeMode(job.requested_compute_mode), normalizeDbEffectiveComputeMode(job.effective_compute_mode), job.compute_fallback_reason || null,
    job.dsl_version || '1.0.0', job.dsl_payload_json || '{}', job.domain_archetype || 'game-prop', job.manifold_kernel_version || readDependencyVersion('manifold-3d'),
    job.threejs_version || readDependencyVersion('three'), job.raw_base_glb_sha256 || null, normalizeDbRefinementBackend(job.refinement_backend), job.blender_version || null,
    job.dcc_mcp_version || null, job.model_used || null, job.client_source || null, job.input_tokens || 0, job.output_tokens || 0,
    job.total_tokens || 0, job.est_cost_usd || 0.0, job.staging_rel_dir, job.staging_cleaned ? 1 : 0, job.repair_attempts || 0,
    job.error_stage || null, job.error_code || null, job.error_message || null, job.created_at || new Date().toISOString(),
    job.started_at || null, job.completed_at || null,
    job.parent_job_id || null, job.parent_asset_id || null, job.refine_instruction || null
  );
  const extraJobFields: Record<string, unknown> = {};
  for (const k of ['output_width', 'output_height', 'output_aspect_ratio', 'output_orientation', 'object_brief_json', 'reference_analysis_json', 'iteration_history_json']) {
    if (job[k] !== undefined) extraJobFields[k] = job[k];
  }
  if (Object.keys(extraJobFields).length > 0) {
    ensureAdditiveColumns(conn);
    updateJobStage(conn, job.job_id, extraJobFields);
  }
}

/** Transactional Repository Helper: Update job lifecycle stage */
function updateJobStage(conn: SqliteDbConnection, jobId: string, stageData: Record<string, unknown> = {}): void {
  const fields: string[] = [];
  const params: unknown[] = [];

  const ALLOWED_JOB_STATUSES = new Set([
    'pending', 'synthesizing_spec', 'parsing_dsl', 'building_base_mesh',
    'validating_base_mesh', 'refining_blender', 'validating_final_asset',
    'generating_previews', 'promoting_asset', 'completed', 'failed', 'recovering'
  ]);
  const STATUS_MAP: Record<string, string> = {
    inspecting: 'validating_final_asset',
    fixing: 'refining_blender',
    refining_forma: 'refining_blender'
  };

  for (const [key, rawVal] of Object.entries(stageData)) {
    let val = rawVal;
    if (key === 'status' && !ALLOWED_JOB_STATUSES.has(String(val))) {
      val = STATUS_MAP[String(val)] || 'validating_final_asset';
    } else if (key === 'refinement_backend') {
      val = normalizeDbRefinementBackend(val);
    }
    fields.push(`${key} = ?`);
    params.push(val);
  }

  if (fields.length === 0) return;
  params.push(jobId);

  conn.prepare(`UPDATE generation_jobs SET ${fields.join(', ')} WHERE job_id = ?`).run(...params);
}

/** Transactional Repository Helper: Record validation scoreSpec results */
function recordValidationResult(conn: SqliteDbConnection, val: ValidationRecordInput): void {
  const stmt = conn.prepare(`
    INSERT INTO validation_results (
      validation_id, job_id, asset_id, validation_stage, validator_name,
      validator_version, attempt_number, passed, overall_score,
      score_spec_11_rows_json, manifold_status, non_manifold_edges,
      report_rel_path, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const STAGE_MAP: Record<string, string> = {
    pre_forma_base: 'pre_blender_base',
    post_forma_final: 'post_blender_final'
  };
  const dbStage = STAGE_MAP[String(val.validation_stage || '')] || val.validation_stage;

  stmt.run(
    val.validation_id || `val_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    val.job_id,
    val.asset_id || null,
    dbStage,
    val.validator_name || 'yamanaka_spec_scorer',
    val.validator_version || '2.2.22',
    val.attempt_number || 1,
    val.passed ? 1 : 0,
    val.overall_score || 0.0,
    typeof val.score_spec_11_rows_json === 'string' ? val.score_spec_11_rows_json : JSON.stringify(val.score_spec_11_rows_json || []),
    val.manifold_status || 'watertight',
    val.non_manifold_edges || 0,
    val.report_rel_path || null,
    val.created_at || new Date().toISOString()
  );
}

function _runImmediateTransaction<T>(conn: SqliteDbConnection, fn: () => T): T {
  conn.exec('BEGIN IMMEDIATE;');
  try {
    const out = fn();
    conn.exec('COMMIT;');
    return out;
  } catch (err) {
    try { conn.exec('ROLLBACK;'); } catch { /* intentional best-effort fallback: schema drift is corrected on the next migration */ }
    throw err;
  }
}

/** Atomic Promotion Transaction: Commits asset, asset_files, validation_results, and generation_jobs */
function promoteAssetTransaction(conn: SqliteDbConnection, { job, asset, files = [], validations = [] }: PromotionInput): unknown {
  const promotionMod = require('./db_3d_promotion') as typeof import('./db_3d_promotion');
  const runPromotion = (): unknown => promotionMod.executePromotion(conn, { job, asset, files, validations });
  if (typeof conn.transaction === 'function') {
    return conn.transaction(runPromotion)();
  }
  return _runImmediateTransaction(conn, runPromotion);
}

export {
  MIGRATION_ID,
  CANONICAL_3D_TABLES,
  FORBIDDEN_LEGACY_PATTERNS,
  runGate1PreCheckAudit,
  purgeLegacy3DTables,
  ensureAdditiveColumns,
  verifyAndApplyCanonicalSchema,
  applyQualityLadderMigration,
  QUALITY_LADDER_MIGRATION_ID,
  QUALITY_LADDER_TABLES,
  safeIdent,
  record3DLlmRequest,
  get3DTokenTelemetry,
  createJobRecord,
  updateJobStage,
  recordValidationResult,
  promoteAssetTransaction,
  listReadyAssets,
  getAssetById,
  getAssetFileByRole,
  getJobById
};
