'use strict';

import fs = require('fs');
import path = require('path');
import crypto = require('crypto');
import { resolveKernelRepoRoot } from './host_module_loader';

export interface SqliteDdlStmt {
  get: (...args: unknown[]) => unknown;
  all: (...args: unknown[]) => unknown[];
  run: (...args: unknown[]) => unknown;
}

export interface SqliteDdlConnection {
  prepare: (sql: string) => SqliteDdlStmt;
  exec: (sql: string) => unknown;
  transaction?: <T>(fn: () => T) => () => T;
}

const MIGRATION_ID = '20261103_001_yamanaka_3d_canonical';
const QUALITY_LADDER_MIGRATION_ID = '20261104_001_quality_level_ladder';
const QUALITY_PRESET_CHECK = /quality_preset TEXT NOT NULL CHECK \(quality_preset IN \([^)]*\)\)/;
const QUALITY_PRESET_WIDE =
  "quality_preset TEXT NOT NULL CHECK (quality_preset IN ('low', 'normal', 'high', 'ultra', 'draft', 'standard', 'medium', 'max', 'maximum'))";
const QUALITY_LADDER_TABLES = ['generation_jobs', 'assets'];
const LADDER_STAGE_SUFFIX = '__ladder_stage';
const SAFE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

const CANONICAL_3D_TABLES = Object.freeze([
  'schema_migrations',
  'generation_jobs',
  'assets',
  'asset_files',
  'validation_results',
  'llm_requests_3d'
]);

const FORBIDDEN_LEGACY_PATTERNS = Object.freeze([
  /^(yamanaka_models_old|three_assets_v1|mesh_cache_alias|roblox_models|assets_backup_v.*|model_assets|model_asset_chunks)$/i
]);

const ADDITIVE_COLUMNS: ReadonlyArray<readonly [string, string, string]> = Object.freeze([
  ['assets', 'dcc_mcp_version', 'TEXT'],
  ['assets', 'output_width', 'INTEGER'],
  ['assets', 'output_height', 'INTEGER'],
  ['assets', 'output_aspect_ratio', 'TEXT'],
  ['assets', 'output_orientation', 'TEXT'],
  ['assets', 'object_brief_json', 'TEXT'],
  ['assets', 'reference_analysis_json', 'TEXT'],
  ['assets', 'iteration_history_json', 'TEXT'],
  ['assets', 'final_score', 'REAL'],
  ['generation_jobs', 'output_width', 'INTEGER'],
  ['generation_jobs', 'output_height', 'INTEGER'],
  ['generation_jobs', 'output_aspect_ratio', 'TEXT'],
  ['generation_jobs', 'output_orientation', 'TEXT'],
  ['generation_jobs', 'object_brief_json', 'TEXT'],
  ['generation_jobs', 'reference_analysis_json', 'TEXT'],
  ['generation_jobs', 'iteration_history_json', 'TEXT'],
  ['generation_jobs', 'parent_job_id', 'TEXT'],
  ['generation_jobs', 'parent_asset_id', 'TEXT'],
  ['generation_jobs', 'refine_instruction', 'TEXT'],
  ['generation_jobs', 'reference_sources_json', 'TEXT'],
  ['assets', 'parent_asset_id', 'TEXT'],
  ['assets', 'refine_instruction', 'TEXT']
]);

interface RebuildStatementSet {
  insert: string;
  drop: string;
  rename: string;
}

const REBUILD_STATEMENTS: Readonly<Record<string, Readonly<RebuildStatementSet>>> = Object.freeze({
  generation_jobs: Object.freeze({
    insert: 'INSERT INTO generation_jobs__ladder_stage SELECT * FROM generation_jobs;',
    drop: 'DROP TABLE generation_jobs;',
    rename: 'ALTER TABLE generation_jobs__ladder_stage RENAME TO generation_jobs;'
  }),
  assets: Object.freeze({
    insert: 'INSERT INTO assets__ladder_stage SELECT * FROM assets;',
    drop: 'DROP TABLE assets;',
    rename: 'ALTER TABLE assets__ladder_stage RENAME TO assets;'
  })
});

function safeIdent(name: unknown): string {
  const value = String(name);
  if (!SAFE_IDENTIFIER.test(value)) throw new Error(`Unsafe SQL identifier: ${value}`);
  return value;
}

function runGate1PreCheckAudit(conn: SqliteDdlConnection): {
  ok: boolean;
  existingTables: string[];
  foreignKeyCheck: Record<string, unknown>[];
  integrityCheck: string;
} {
  if (!conn || typeof conn.prepare !== 'function') {
    throw new Error('Valid SQLite connection required for Gate 1 Pre-Check Audit');
  }
  const existingTables = (conn.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Record<string, unknown>[]).map((r) => String(r.name));
  const foreignKeyCheck = conn.prepare('PRAGMA foreign_key_check').all() as Record<string, unknown>[];
  const integrityRow = conn.prepare('PRAGMA integrity_check').get() as Record<string, unknown> | undefined;
  const integrityCheck = integrityRow
    ? String(integrityRow.integrity_check || Object.values(integrityRow)[0] || 'unknown')
    : 'unknown';
  return {
    ok: integrityCheck === 'ok' && foreignKeyCheck.length === 0,
    existingTables,
    foreignKeyCheck,
    integrityCheck
  };
}

function purgeLegacy3DTables(conn: SqliteDdlConnection): void {
  if (!conn || typeof conn.prepare !== 'function') return;
  const existingTables = (conn.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Record<string, unknown>[]).map((r) => String(r.name));
  for (const tbl of existingTables) {
    switch (tbl) {
      case 'yamanaka_models_old': conn.exec('DROP TABLE IF EXISTS yamanaka_models_old'); break;
      case 'three_assets_v1': conn.exec('DROP TABLE IF EXISTS three_assets_v1'); break;
      case 'mesh_cache_alias': conn.exec('DROP TABLE IF EXISTS mesh_cache_alias'); break;
      case 'roblox_models': conn.exec('DROP TABLE IF EXISTS roblox_models'); break;
      case 'model_assets': conn.exec('DROP TABLE IF EXISTS model_assets'); break;
      case 'model_asset_chunks': conn.exec('DROP TABLE IF EXISTS model_asset_chunks'); break;
      default: break;
    }
  }
}

function ensureAdditiveColumns(conn: SqliteDdlConnection): string[] {
  if (!conn || typeof conn.prepare !== 'function') return [];
  const added: string[] = [];
  for (const [table, column, ddlType] of ADDITIVE_COLUMNS) {
    const tableRow = conn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(table);
    if (!tableRow) continue;
    const columns = (conn.prepare(`PRAGMA table_info(${table})`).all() as Record<string, unknown>[]).map((c) => String(c.name));
    if (!columns.includes(column)) {
      conn.exec(['ALTER TABLE', table, 'ADD COLUMN', column, ddlType].join(' '));
      added.push(`${table}.${column}`);
    }
  }
  return added;
}

function _resolveCanonicalMigrationPath(migrationId: string): string {
  const filename = `${migrationId}.sql`;
  const candidates = [
    path.join(__dirname, '..', 'migrations', filename),
    path.join(__dirname, '..', '..', 'migrations', filename),
    path.join(__dirname, '..', '..', '..', 'migrations', filename),
    path.join(resolveKernelRepoRoot(__dirname), 'migrations', filename),
    path.join(__dirname, 'migrations', filename)
  ];
  try {
    const configAccess = require('./config_access') as typeof import('./config_access');
    const pathsMod = configAccess.loadBinLib('paths') as { PROJECT_ROOT?: string };
    if (pathsMod.PROJECT_ROOT) candidates.push(path.join(pathsMod.PROJECT_ROOT, 'migrations', filename));
  } catch (_) { /* optional config fallback */ }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

function _applyCanonicalDdl(conn: SqliteDdlConnection, migrationId: string, ddlSql: string, checksumSha256: string, startMs: number): void {
  const hasMigrationsTable = conn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get();
  if (hasMigrationsTable) {
    const existing = conn.prepare('SELECT migration_id, checksum_sha256 FROM schema_migrations WHERE migration_id = ?').get(migrationId) as { checksum_sha256?: unknown } | undefined;
    if (existing) {
      if (existing.checksum_sha256 !== checksumSha256) {
        throw new Error(`[SCHEMA DRIFT ERROR]: Checksum mismatch for migration '${migrationId}'. Expected ${checksumSha256}, found ${existing.checksum_sha256}`);
      }
      return;
    }
  }
  conn.exec(ddlSql);
  conn.prepare(`
    INSERT OR REPLACE INTO schema_migrations (migration_id, checksum_sha256, applied_at, execution_ms)
    VALUES (?, ?, ?, ?)
  `).run(migrationId, checksumSha256, new Date().toISOString(), Math.max(0, Date.now() - startMs));
}

function verifyAndApplyCanonicalSchema(
  conn: SqliteDdlConnection,
  migrationId = MIGRATION_ID,
  canonicalDdlSql: string | null = null
): { success: boolean; migrationId: string; checksumSha256: string } {
  if (!conn || typeof conn.prepare !== 'function') {
    throw new Error('Valid SQLite connection required for verifyAndApplyCanonicalSchema');
  }
  let ddlSql = canonicalDdlSql;
  if (!ddlSql) {
    const migrationPath = _resolveCanonicalMigrationPath(migrationId);
    if (!fs.existsSync(migrationPath)) {
      throw new Error(`Canonical migration SQL file not found at ${migrationPath}`);
    }
    ddlSql = fs.readFileSync(migrationPath, 'utf8');
  }
  const checksumSha256 = crypto.createHash('sha256').update(ddlSql).digest('hex');
  const existingTables = new Set((conn.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Record<string, unknown>[]).map((r) => String(r.name)));
  for (const tbl of existingTables) {
    for (const pattern of FORBIDDEN_LEGACY_PATTERNS) {
      if (pattern.test(tbl)) {
        throw new Error(`[FORBIDDEN LEGACY TABLE DETECTED]: Table '${tbl}' must be removed before applying canonical 3D schema`);
      }
    }
  }
  const startMs = Date.now();
  const sqlToApply = ddlSql;
  const applyTx = typeof conn.transaction === 'function'
    ? conn.transaction(() => _applyCanonicalDdl(conn, migrationId, sqlToApply, checksumSha256, startMs))
    : () => {
        conn.exec('BEGIN IMMEDIATE;');
        try {
          _applyCanonicalDdl(conn, migrationId, sqlToApply, checksumSha256, startMs);
          conn.exec('COMMIT;');
        } catch (err) {
          try { conn.exec('ROLLBACK;'); } catch { /* intentional best-effort fallback */ }
          throw err;
        }
      };
  applyTx();
  ensureAdditiveColumns(conn);
  const fkCheck = conn.prepare('PRAGMA foreign_key_check').all();
  if (fkCheck.length > 0) {
    throw new Error(`[FOREIGN KEY VIOLATION]: Post-migration foreign key check failed with ${fkCheck.length} violations`);
  }
  const integRow = conn.prepare('PRAGMA integrity_check').get() as Record<string, unknown> | undefined;
  const integVal = integRow ? String(integRow.integrity_check || Object.values(integRow)[0] || 'unknown') : 'unknown';
  if (integVal !== 'ok') {
    throw new Error(`[INTEGRITY ERROR]: Post-migration database integrity check returned '${integVal}'`);
  }
  return { success: true, migrationId, checksumSha256 };
}

function rebuildStatements(table: string, stage: string): Readonly<RebuildStatementSet> {
  const tableIdent = safeIdent(table);
  if (stage !== tableIdent + LADDER_STAGE_SUFFIX) throw new Error(`Unexpected ladder stage for ${tableIdent}`);
  const statements = REBUILD_STATEMENTS[tableIdent];
  if (!statements) throw new Error(`No rebuild statements registered for ${tableIdent}`);
  return statements;
}

function _planQualityLadderRebuild(conn: SqliteDdlConnection): Array<{ table: string; stage: string; createSql: string }> {
  const plan: Array<{ table: string; stage: string; createSql: string }> = [];
  for (const table of QUALITY_LADDER_TABLES) {
    const row = conn.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql?: unknown } | undefined;
    if (!row || typeof row.sql !== 'string' || !row.sql) continue;
    const hits = row.sql.match(new RegExp(QUALITY_PRESET_CHECK.source, 'g')) || [];
    if (hits.length === 0) {
      if (row.sql.includes('quality_preset')) {
        throw new Error(`[SCHEMA DRIFT]: ${table} declares quality_preset without the canonical CHECK shape`);
      }
      continue;
    }
    if (hits.length > 1) {
      throw new Error(`[SCHEMA DRIFT]: ${table} declares ${hits.length} quality_preset constraints, expected one`);
    }
    if (hits[0] && /\('low'/.test(hits[0])) continue;
    const stage = `${table}__ladder_stage`;
    const createSql = row.sql
      .replace(QUALITY_PRESET_CHECK, QUALITY_PRESET_WIDE)
      .replace(new RegExp(`^(CREATE TABLE (?:IF NOT EXISTS )?)${table}\\b`), `$1${stage}`);
    if (createSql === row.sql) throw new Error(`[SCHEMA DRIFT]: ${table} could not be staged for rebuild`);
    plan.push({ table, stage, createSql });
  }
  return plan;
}

function _recordQualityLadderMigration(conn: SqliteDdlConnection): void {
  const hasTable = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
  if (!hasTable) return;
  const checksum = crypto.createHash('sha256').update('quality-ladder-v1').digest('hex');
  conn.prepare(
    'INSERT OR REPLACE INTO schema_migrations (migration_id, checksum_sha256, applied_at, execution_ms) VALUES (?, ?, ?, ?)'
  ).run(QUALITY_LADDER_MIGRATION_ID, checksum, new Date().toISOString(), 0);
}

function applyQualityLadderMigration(conn: SqliteDdlConnection): { applied: boolean; tables: string[]; execution_ms?: number } {
  if (!conn || typeof conn.prepare !== 'function') {
    throw new Error('Valid SQLite connection required for applyQualityLadderMigration');
  }
  const plan = _planQualityLadderRebuild(conn);
  if (plan.length === 0) {
    _recordQualityLadderMigration(conn);
    return { applied: false, tables: [] };
  }
  const placeholders = QUALITY_LADDER_TABLES.map(() => '?').join(', ');
  const dependents = conn.prepare(
    `SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND tbl_name IN (${placeholders}) AND type IN ('index', 'trigger')`
  ).all(...QUALITY_LADDER_TABLES) as Record<string, unknown>[];
  const fkRow = conn.prepare('PRAGMA foreign_keys').get() as Record<string, unknown> | undefined;
  const fkWasOn = Boolean(fkRow && Object.values(fkRow)[0]);
  if (fkWasOn) conn.exec('PRAGMA foreign_keys = OFF;');
  const startMs = Date.now();
  try {
    const rebuild = (): void => {
      for (const step of plan) {
        const statements = rebuildStatements(step.table, step.stage);
        conn.exec(step.createSql);
        conn.exec(statements.insert);
        conn.exec(statements.drop);
        conn.exec(statements.rename);
      }
      for (const dependent of dependents) {
        if (typeof dependent.sql === 'string') conn.exec(dependent.sql);
      }
    };
    if (typeof conn.transaction === 'function') {
      conn.transaction(rebuild)();
    } else {
      conn.exec('BEGIN IMMEDIATE;');
      try {
        rebuild();
        conn.exec('COMMIT;');
      } catch (err) {
        conn.exec('ROLLBACK;');
        throw err;
      }
    }
  } finally {
    if (fkWasOn) conn.exec('PRAGMA foreign_keys = ON;');
  }
  ensureAdditiveColumns(conn);
  const violations = conn.prepare('PRAGMA foreign_key_check').all();
  if (violations.length > 0) {
    throw new Error(`[FOREIGN KEY VIOLATION]: quality ladder rebuild produced ${violations.length} violations`);
  }
  _recordQualityLadderMigration(conn);
  return { applied: true, tables: plan.map((step) => step.table), execution_ms: Math.max(0, Date.now() - startMs) };
}

export {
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
};
