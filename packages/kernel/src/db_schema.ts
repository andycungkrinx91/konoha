'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  CODE_INTELLIGENCE_DDL,
  CODE_INTELLIGENCE_V7_DDL,
  CODE_INTELLIGENCE_FTS_DDL,
  applyV7AdditiveColumns,
  hasCanonicalCodeChunksLayout,
  ensureCodeChunksCanonicalLayout,
  ensureCodeChunksFts
} from './code_intel_ddl';
import { CORE_SCHEMA_DDL } from './schema_ddl';
import {
  createAndVerifyPreMigrationBackup,
  type BackupConnLike,
  type BackupDatabaseFn
} from './db_migration_safety';
import { hasCanonicalMemoryBrainLayout, applyMemoryBrainMigration } from './memory_brain_ddl';
import { applyChuninKnowledgeSchema } from './chunin_knowledge_ddl';
import { applyVaultSchema } from './vault_schema_ddl';
import { applyCveSchema, CVE_BASE_SCHEMA_TABLES } from './cve_schema_ddl';
import { _renameLegacyClaudeHarnessLabel, _mergeLegacyAgyClientRows, _ensurePersonaMemoriesAdditiveColumns } from './db_schema_repairs';
import { swallow } from './swallowed_error';
import { applyProfileVocabularyMigration } from './three_asset_profile_migration';
import * as threeDSchema from './three_asset_db_ddl';
import { loadOptionalHostModule } from './host_module_loader';

export interface DbSchemaConnection extends BackupConnLike {
  pragma(source: string): unknown;
  _mockFts5Disabled?: boolean;
}

interface SqlRow {
  [key: string]: unknown;
}

const CURRENT_SCHEMA_VERSION = 13;
const _ensuredSchemaInodes = new Map<string, string>();
const REQUIRED_FAST_SCHEMA_TABLES = [
  'skills', 'skills_fts', 'persona_memories', 'persona_memories_fts',
  'memory_audit_events', 'memory_relations', 'projects', 'active_sessions',
  'tool_calls', 'agents', 'prompt_queue', 'provider_usage', 'bridges',
  'sdlc_tasks', 'sdlc_contracts', 'code_edges', 'assets', 'generation_jobs',
  'vault_credentials', 'vault_policies', 'vault_audit', ...CVE_BASE_SCHEMA_TABLES
];

// Kept in sync with CORE_SCHEMA_DDL (`agents`) in src/schema_ddl.ts so older
// databases missing evolved columns (e.g. `icon`, `model_tier`) get backfilled
// before INSERT ... ON CONFLICT(name) writes execute.
const AGENT_SCHEMA_COLUMNS: Array<[string, string]> = [
  ['name', 'ALTER TABLE agents ADD COLUMN name TEXT;'],
  ['icon', 'ALTER TABLE agents ADD COLUMN icon TEXT;'],
  ['title', 'ALTER TABLE agents ADD COLUMN title TEXT;'],
  ['model', 'ALTER TABLE agents ADD COLUMN model TEXT;'],
  ['model_tier', 'ALTER TABLE agents ADD COLUMN model_tier TEXT;'],
  ['purpose', 'ALTER TABLE agents ADD COLUMN purpose TEXT;'],
  ['skills', 'ALTER TABLE agents ADD COLUMN skills TEXT;'],
  ['delegate_when', 'ALTER TABLE agents ADD COLUMN delegate_when TEXT;'],
  ['constraints_text', 'ALTER TABLE agents ADD COLUMN constraints_text TEXT;'],
  ['workflow', 'ALTER TABLE agents ADD COLUMN workflow TEXT;'],
  ['description', 'ALTER TABLE agents ADD COLUMN description TEXT;'],
  ['instructions', 'ALTER TABLE agents ADD COLUMN instructions TEXT;'],
  ['delegation_keywords', 'ALTER TABLE agents ADD COLUMN delegation_keywords TEXT;'],
  ['cursor_fallback_model', 'ALTER TABLE agents ADD COLUMN cursor_fallback_model TEXT;'],
  ['enable_mcp_tools', 'ALTER TABLE agents ADD COLUMN enable_mcp_tools INTEGER NOT NULL DEFAULT 1;']
];

function _hasUniqueIndexOn(conn: DbSchemaConnection, colName: string): boolean {
  const indexes = conn.prepare('PRAGMA index_list(agents)').all() as SqlRow[];
  for (const idx of indexes) {
    if (!idx.unique) continue;
    const cols = conn.prepare(`PRAGMA index_info(${JSON.stringify(idx.name)})`).all() as SqlRow[];
    if (cols.length === 1 && cols[0].name === colName) return true;
  }
  return false;
}

function _hasRequiredAgentSchema(conn: DbSchemaConnection): boolean {
  const colInfo = conn.prepare('PRAGMA table_info(agents)').all() as SqlRow[];
  const cols = new Set(colInfo.map((c) => String(c.name || '')));
  if (!AGENT_SCHEMA_COLUMNS.every(([col]) => cols.has(col))) return false;
  return colInfo.some((c) => c.name === 'name' && Number(c.pk || 0) > 0) || _hasUniqueIndexOn(conn, 'name');
}

function _ensureAgentsColumns(conn: DbSchemaConnection): void {
  const colInfo = conn.prepare('PRAGMA table_info(agents)').all() as SqlRow[];
  const existing = new Set(colInfo.map((c) => String(c.name || '')));
  for (const [col, alterSql] of AGENT_SCHEMA_COLUMNS) {
    if (!existing.has(col)) conn.prepare(alterSql).run();
  }
  // ON CONFLICT(name) in seedAgents/db_agents requires a PRIMARY KEY or UNIQUE index on name.
  const hasNamePk = colInfo.some((c) => c.name === 'name' && Number(c.pk || 0) > 0);
  if (!hasNamePk && !_hasUniqueIndexOn(conn, 'name')) {
    conn.exec('DELETE FROM agents WHERE rowid NOT IN (SELECT MIN(rowid) FROM agents WHERE name IS NOT NULL GROUP BY name);');
    conn.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_agents_name_unique ON agents(name);');
  }
}

function _getDbFileIdentity(dbPath: string | null): string | null {
  if (!dbPath || dbPath === ':memory:') return null;
  const st = fs.statSync(dbPath, { throwIfNoEntry: false });
  if (!st || !st.isFile()) return null;
  return `${st.dev}:${st.ino}:${st.birthtimeMs}`;
}

function _hasAllRequiredTables(conn: DbSchemaConnection): boolean {
  const rows = conn.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')").all() as SqlRow[];
  const existing = new Set(rows.map((r) => String(r.name || '')));
  if (!REQUIRED_FAST_SCHEMA_TABLES.every((t) => existing.has(t))) return false;
  if (existing.has('code_chunks') && !hasCanonicalCodeChunksLayout(conn)) return false;
  if (existing.has('persona_memories') && !hasCanonicalMemoryBrainLayout(conn)) return false;
  if (existing.has('bridges')) {
    const bridgeCols = new Set((conn.prepare('PRAGMA table_info(bridges)').all() as SqlRow[]).map((c) => String(c.name || '')));
    if (!bridgeCols.has('supports_stream_usage')) return false;
  }
  return _hasRequiredAgentSchema(conn);
}

function ensureSchema(conn: DbSchemaConnection, backupDatabaseFn: BackupDatabaseFn | null = null): void {
  const rawDbPath = conn && typeof conn.name === 'string' ? conn.name : null;
  const dbPath = rawDbPath && rawDbPath !== ':memory:' ? path.resolve(rawDbPath) : rawDbPath;
  const identity = _getDbFileIdentity(dbPath);
  if (identity && getCurrentUserVersion(conn) === CURRENT_SCHEMA_VERSION) {
    if (dbPath && _ensuredSchemaInodes.get(dbPath) === identity) return;
    if (_hasAllRequiredTables(conn) && dbPath) {
      if (_ensuredSchemaInodes.size >= 128) _ensuredSchemaInodes.clear();
      _ensuredSchemaInodes.set(dbPath, identity);
      return;
    }
  }
  setupSchema(conn, backupDatabaseFn);
  const updatedId = _getDbFileIdentity(dbPath);
  if (dbPath && updatedId && getCurrentUserVersion(conn) === CURRENT_SCHEMA_VERSION) {
    if (_ensuredSchemaInodes.size >= 128) _ensuredSchemaInodes.clear();
    _ensuredSchemaInodes.set(dbPath, updatedId);
  }
}

function getCurrentUserVersion(conn: DbSchemaConnection): number {
  try {
    const row = conn.prepare('PRAGMA user_version').get() as SqlRow | undefined;
    if (!row) return 0;
    const raw = row.user_version !== undefined ? row.user_version : Object.values(row)[0] || 0;
    return Number(raw) || 0;
  } catch (err) { swallow(err, 'db_schema#getCurrentUserVersion', { fatal: true }); return 0; }
}

function setUserVersion(conn: DbSchemaConnection, version: number): void {
  conn.pragma(`user_version = ${version}`);
}

function verifyIntegrity(conn: DbSchemaConnection): boolean {
  try {
    const row = conn.prepare('PRAGMA integrity_check').get() as SqlRow | undefined;
    const val = row ? (row.integrity_check || Object.values(row)[0]) : null;
    return val === 'ok';
  } catch (err) { swallow(err, 'db_schema#verifyIntegrity', { fatal: true }); return false; }
}

const _fts5SupportCache = new WeakMap<object, boolean>();

function hasFts5Support(conn: Partial<DbSchemaConnection> | null | undefined): boolean {
  if (!conn || typeof conn.exec !== 'function') return false;
  if (conn._mockFts5Disabled === true || (globalThis as { __KONOHA_MOCK_FTS5_DISABLED?: boolean }).__KONOHA_MOCK_FTS5_DISABLED === true) return false;
  const cached = _fts5SupportCache.get(conn);
  if (cached !== undefined) return cached;
  try {
    conn.exec('DROP TABLE IF EXISTS temp._konoha_fts5_probe; CREATE VIRTUAL TABLE temp._konoha_fts5_probe USING fts5(x); DROP TABLE IF EXISTS temp._konoha_fts5_probe;');
    _fts5SupportCache.set(conn, true);
    return true;
  } catch (_) {
    try {
      conn.exec('DROP TABLE IF EXISTS temp._konoha_fts5_probe;');
    } catch (_2) { /* intentional best-effort fallback */ }
    _fts5SupportCache.set(conn, false);
    return false;
  }
}

function _dropLegacyPersonaMemoriesFts(conn: DbSchemaConnection): void {
  try {
    const legacyFtsCols = (conn.prepare('PRAGMA table_info(persona_memories_fts)').all() as SqlRow[]).map((c) => String(c.name || ''));
    if (legacyFtsCols.length > 0 && !legacyFtsCols.includes('project_hash')) {
      conn.exec('DROP TABLE persona_memories_fts');
    }
  } catch (err) { swallow(err, 'db_schema.drop_legacy_persona_memories_fts'); }
}

function _migratePersonaMemoriesForeignKey(conn: DbSchemaConnection): void {
  const tableExists = Boolean(
    conn.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'persona_memories'").get()
  );
  if (!tableExists) return;
  const memFks = conn.prepare('PRAGMA foreign_key_list(persona_memories)').all() as SqlRow[];
  if (memFks.some((fk) => fk.table === 'projects')) return;

  conn.exec('SAVEPOINT konoha_persona_memories_fk');
  try {
    _ensurePersonaMemoriesAdditiveColumns(conn);
    conn.exec(`
      DELETE FROM persona_memories
      WHERE project_hash IS NOT NULL
        AND project_hash != ''
        AND project_hash NOT IN (SELECT project_hash FROM projects);

      DROP TABLE IF EXISTS persona_memories_migrated;
      CREATE TABLE persona_memories_migrated (
          id TEXT PRIMARY KEY, project_hash TEXT DEFAULT NULL, session_id TEXT DEFAULT '',
          agent_name TEXT NOT NULL, memory_type TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL,
          tags TEXT, importance INTEGER DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
          FOREIGN KEY (project_hash) REFERENCES projects(project_hash) ON DELETE CASCADE
      );
      INSERT INTO persona_memories_migrated (id, project_hash, session_id, agent_name, memory_type, title, content, tags, importance, created_at, updated_at)
      SELECT id,
             CASE WHEN project_hash = '' OR project_hash IS NULL THEN NULL ELSE project_hash END,
             COALESCE(session_id, ''), agent_name, memory_type, title, content, tags, importance, created_at, updated_at
      FROM persona_memories;
      DROP TABLE persona_memories;
      ALTER TABLE persona_memories_migrated RENAME TO persona_memories;
    `);
    conn.exec('RELEASE konoha_persona_memories_fk');
  } catch (err) {
    try {
      conn.exec('ROLLBACK TO konoha_persona_memories_fk; RELEASE konoha_persona_memories_fk;');
    } catch (_) { /* ignore nested rollback failure */ }
    throw new Error(`PERSONA_MEMORIES_FK_MIGRATION_FAILED: ${(err as Error).message}`);
  }
}

function _purgeLegacyDbArtifacts(conn: DbSchemaConnection): void {
  try {
    conn.exec(`
      DELETE FROM persona_memories
      WHERE content LIKE '%delegate.md%'
         OR content LIKE '%result.md%'
         OR content LIKE '%prompt.md%'
         OR content LIKE '%report.md%';
    `);
  } catch (err) { swallow(err, 'db_schema.purge_legacy_memories'); }
  try {
    conn.exec(`
      UPDATE agents
      SET instructions = REPLACE(REPLACE(instructions, 'delegate.md', 'structured MCP arguments'), 'prompt.md', 'structured MCP arguments')
      WHERE instructions LIKE '%delegate.md%' OR instructions LIKE '%prompt.md%';
    `);
  } catch (err) { swallow(err, 'db_schema.rewrite_agent_instructions'); }
}

function _backfillActiveSessionsProjectHash(conn: DbSchemaConnection): void {
  try {
    const unhashedRows = conn.prepare("SELECT rowid, workspace_root FROM active_sessions WHERE project_hash IS NULL OR project_hash = ''").all() as SqlRow[];
    if (!unhashedRows.length) return;
    const personaMemory = loadOptionalHostModule<{ computeProjectHash?: (root: string) => string }>('persona_memory');
    if (!personaMemory || typeof personaMemory.computeProjectHash !== 'function') return;
    const updateStmt = conn.prepare('UPDATE active_sessions SET project_hash = ? WHERE rowid = ?');
    for (const r of unhashedRows) {
      if (!r.workspace_root) continue;
      const ph = personaMemory.computeProjectHash(String(r.workspace_root));
      if (ph) updateStmt.run(ph, r.rowid);
    }
  } catch (err) { swallow(err, 'db_schema.backfill_active_sessions_project_hash'); }
}

/**
 * Applies the v6 -> v7 code-intelligence schema atomically.
 *
 * Uses SAVEPOINT rather than BEGIN IMMEDIATE: `setupSchema` is called from
 * several entry points (`packages/kernel/src/db.ts`, `src/migrate.ts`, `bin/lib/install_lifecycle.ts`)
 * and at least one of them may already hold a transaction. SAVEPOINT is atomic
 * on its own and also nests correctly, so one code path covers both cases.
 */
function _repairCodeChunksFts(conn: DbSchemaConnection): void {
  if (!hasFts5Support(conn)) return;
  const hasCodeChunks = Boolean(
    conn.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'code_chunks'").get()
  );
  if (!hasCodeChunks) return;
  ensureCodeChunksFts(conn);
}

function _ensureCodeIntelFkIndexes(conn: DbSchemaConnection): void {
  const hasChunks = Boolean(
    conn.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'code_chunks'").get()
  );
  if (hasChunks) {
    conn.exec('CREATE INDEX IF NOT EXISTS idx_fk_code_chunks_sym ON code_chunks(symbol_id);');
  }
  const hasEdges = Boolean(
    conn.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'code_edges'").get()
  );
  if (!hasEdges) return;
  conn.exec([
    'CREATE INDEX IF NOT EXISTS idx_fk_code_edges_src_file ON code_edges(source_file_id);',
    'CREATE INDEX IF NOT EXISTS idx_fk_code_edges_dst_file ON code_edges(target_file_id);',
    'CREATE INDEX IF NOT EXISTS idx_fk_code_edges_src_sym ON code_edges(source_symbol_id);',
    'CREATE INDEX IF NOT EXISTS idx_fk_code_edges_dst_sym ON code_edges(target_symbol_id);'
  ].join('\n'));
}

function _applyCodeIntelligenceMigration(conn: DbSchemaConnection, ftsSupported = hasFts5Support(conn)): void {
  if (getCurrentUserVersion(conn) >= CURRENT_SCHEMA_VERSION) {
    conn.exec(CODE_INTELLIGENCE_DDL);
    applyV7AdditiveColumns(conn);
    if (!hasCanonicalCodeChunksLayout(conn)) {
      conn.exec(CODE_INTELLIGENCE_V7_DDL);
      ensureCodeChunksCanonicalLayout(conn, ftsSupported);
    }
    _ensureCodeIntelFkIndexes(conn);
    _repairCodeChunksFts(conn);
    return;
  }
  conn.exec('SAVEPOINT konoha_code_intel_migration');
  try {
    conn.exec(CODE_INTELLIGENCE_DDL);
    if (ftsSupported) conn.exec(CODE_INTELLIGENCE_FTS_DDL);
    applyV7AdditiveColumns(conn);
    ensureCodeChunksCanonicalLayout(conn, ftsSupported);
    conn.exec(CODE_INTELLIGENCE_V7_DDL);
    const violations = conn.prepare('PRAGMA foreign_key_check').all();
    if (violations.length > 0) {
      throw new Error(`${violations.length} foreign key violation(s) introduced by the code-intelligence migration`);
    }
    conn.exec('RELEASE konoha_code_intel_migration');
  } catch (err) {
    try {
      conn.exec('ROLLBACK TO konoha_code_intel_migration');
      conn.exec('RELEASE konoha_code_intel_migration');
    } catch (_) { /* intentional best-effort fallback */ }
    throw new Error(`CODE_INTEL_MIGRATION_FAILED: ${(err as Error).message}`);
  }
}

function _migrateActiveSessionsPk(conn: DbSchemaConnection): void {
  const sessionCols = conn.prepare('PRAGMA table_info(active_sessions)').all() as SqlRow[];
  if (sessionCols.length === 0) return;
  const hasProjectHash = sessionCols.some((c) => c.name === 'project_hash');
  const pkCols = sessionCols.filter((c) => Number(c.pk || 0) > 0);
  const hasSessionIdPk = pkCols.some((c) => c.name === 'session_id');
  if (hasProjectHash && hasSessionIdPk) return;

  conn.exec('SAVEPOINT konoha_active_sessions_mig');
  try {
    conn.exec(`
      DROP TABLE IF EXISTS active_sessions_migrated;
      CREATE TABLE active_sessions_migrated (
          client TEXT NOT NULL,
          workspace_root TEXT NOT NULL,
          session_id TEXT NOT NULL,
          project_hash TEXT,
          transcript_path TEXT,
          last_active_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (client, workspace_root, session_id)
      );
      INSERT OR IGNORE INTO active_sessions_migrated (client, workspace_root, session_id, transcript_path, last_active_at)
      SELECT client, workspace_root, session_id, transcript_path, last_active_at
      FROM active_sessions;
      DROP TABLE active_sessions;
      ALTER TABLE active_sessions_migrated RENAME TO active_sessions;
    `);
    conn.exec('RELEASE konoha_active_sessions_mig');
  } catch (err) {
    try {
      conn.exec('ROLLBACK TO konoha_active_sessions_mig; RELEASE konoha_active_sessions_mig;');
    } catch (_) { /* ignore nested rollback failure */ }
    throw new Error(`ACTIVE_SESSIONS_MIGRATION_FAILED: ${(err as Error).message}`);
  }
}

function _tryExecSql(conn: DbSchemaConnection, sql: string): void {
  try {
    conn.exec(sql);
  } catch (err) { swallow(err, 'db_schema.try_exec_sql'); }
}

function _syncCoreFts5(conn: DbSchemaConnection, ftsSupported: boolean): void {
  if (!ftsSupported) {
    _tryExecSql(conn, `
      DROP TRIGGER IF EXISTS skills_ai;
      DROP TRIGGER IF EXISTS skills_ad;
      DROP TRIGGER IF EXISTS skills_au;
      DROP TRIGGER IF EXISTS persona_memories_ai;
      DROP TRIGGER IF EXISTS persona_memories_ad;
      DROP TRIGGER IF EXISTS persona_memories_au;
    `);
    return;
  }
  _tryExecSql(conn, `
    CREATE VIRTUAL TABLE IF NOT EXISTS skills_fts
    USING fts5(
        name,
        skill_name,
        tags,
        content,
        content=skills,
        content_rowid=rowid
    );

    CREATE TRIGGER IF NOT EXISTS skills_ai AFTER INSERT ON skills BEGIN
        INSERT INTO skills_fts(rowid, name, skill_name, tags, content)
        VALUES (new.rowid, new.name, new.skill_name, new.tags, new.content);
    END;

    CREATE TRIGGER IF NOT EXISTS skills_ad AFTER DELETE ON skills BEGIN
        INSERT INTO skills_fts(skills_fts, rowid, name, skill_name, tags, content)
        VALUES('delete', old.rowid, old.name, old.skill_name, old.tags, old.content);
    END;

    CREATE TRIGGER IF NOT EXISTS skills_au AFTER UPDATE ON skills BEGIN
        INSERT INTO skills_fts(skills_fts, rowid, name, skill_name, tags, content)
        VALUES('delete', old.rowid, old.name, old.skill_name, old.tags, old.content);
        INSERT INTO skills_fts(rowid, name, skill_name, tags, content)
        VALUES (new.rowid, new.name, new.skill_name, new.tags, new.content);
    END;

    CREATE VIRTUAL TABLE IF NOT EXISTS persona_memories_fts USING fts5(
        id UNINDEXED,
        project_hash,
        agent_name,
        title,
        content,
        tags,
        content='persona_memories',
        content_rowid='rowid'
    );

    CREATE TRIGGER IF NOT EXISTS persona_memories_ai AFTER INSERT ON persona_memories BEGIN
        INSERT INTO persona_memories_fts(rowid, id, project_hash, agent_name, title, content, tags)
        VALUES (new.rowid, new.id, new.project_hash, new.agent_name, new.title, new.content, new.tags);
    END;

    CREATE TRIGGER IF NOT EXISTS persona_memories_ad AFTER DELETE ON persona_memories BEGIN
        INSERT INTO persona_memories_fts(persona_memories_fts, rowid, id, project_hash, agent_name, title, content, tags)
        VALUES('delete', old.rowid, old.id, old.project_hash, old.agent_name, old.title, old.content, old.tags);
    END;

    CREATE TRIGGER IF NOT EXISTS persona_memories_au AFTER UPDATE ON persona_memories BEGIN
        INSERT INTO persona_memories_fts(persona_memories_fts, rowid, id, project_hash, agent_name, title, content, tags)
        VALUES('delete', old.rowid, old.id, old.project_hash, old.agent_name, old.title, old.content, old.tags);
        INSERT INTO persona_memories_fts(rowid, id, project_hash, agent_name, title, content, tags)
        VALUES (new.rowid, new.id, new.project_hash, new.agent_name, new.title, new.content, new.tags);
    END;
  `);
}

function _applyCoreColumnAndIndexMigrations(conn: DbSchemaConnection, ftsSupported: boolean): void {
  const colSqls = [
    'ALTER TABLE tool_calls ADD COLUMN agent TEXT;',
    'ALTER TABLE tool_calls ADD COLUMN client TEXT;',
    'ALTER TABLE persona_memories ADD COLUMN project_hash TEXT DEFAULT NULL;',
    "ALTER TABLE persona_memories ADD COLUMN session_id TEXT DEFAULT '';",
    "ALTER TABLE sdlc_tasks ADD COLUMN session_id TEXT DEFAULT '';",
    "ALTER TABLE sdlc_tasks ADD COLUMN client TEXT DEFAULT '';",
    'ALTER TABLE sdlc_tasks ADD COLUMN remediation_count INTEGER DEFAULT 0;',
    'ALTER TABLE agents ADD COLUMN model TEXT;',
    "ALTER TABLE projects ADD COLUMN dor_mode TEXT DEFAULT 'advisory';",
    "ALTER TABLE projects ADD COLUMN review_mode TEXT DEFAULT 'self';",
    "ALTER TABLE projects ADD COLUMN advisor_mode TEXT DEFAULT 'realtime-idle';",
    'ALTER TABLE projects ADD COLUMN advisor_max_tokens INTEGER DEFAULT 8192;',
    'ALTER TABLE projects ADD COLUMN agent_input_token_quota INTEGER DEFAULT 100000;',
    'ALTER TABLE tool_calls ADD COLUMN cached_tokens INTEGER;',
    'ALTER TABLE tool_calls ADD COLUMN input_tokens INTEGER;',
    'ALTER TABLE tool_calls ADD COLUMN output_tokens INTEGER;',
    'ALTER TABLE bridges ADD COLUMN supports_stream_usage INTEGER;'
  ];
  for (const sql of colSqls) _tryExecSql(conn, sql);
  _ensureAgentsColumns(conn);

  conn.exec(`
    CREATE INDEX IF NOT EXISTS idx_skills_type ON skills(type);
    CREATE INDEX IF NOT EXISTS idx_skills_skill_name ON skills(skill_name);
    CREATE INDEX IF NOT EXISTS idx_skill_chunks_skill ON skill_chunks(skill_name);
    CREATE INDEX IF NOT EXISTS idx_tool_calls_agent ON tool_calls(agent);
    CREATE INDEX IF NOT EXISTS idx_tool_calls_client ON tool_calls(client);
    CREATE INDEX IF NOT EXISTS idx_tool_calls_timestamp ON tool_calls(timestamp);
    CREATE INDEX IF NOT EXISTS idx_provider_usage_timestamp ON provider_usage(timestamp);
    CREATE INDEX IF NOT EXISTS idx_provider_usage_source ON provider_usage(source);
    CREATE INDEX IF NOT EXISTS idx_projects_path ON projects(project_path);
    CREATE INDEX IF NOT EXISTS idx_mem_agent ON persona_memories(agent_name);
    CREATE INDEX IF NOT EXISTS idx_mem_type ON persona_memories(memory_type);
    CREATE INDEX IF NOT EXISTS idx_mem_project ON persona_memories(project_hash);
    CREATE INDEX IF NOT EXISTS idx_mem_session ON persona_memories(session_id);
    CREATE INDEX IF NOT EXISTS idx_sdlc_tasks_status ON sdlc_tasks(status);
    CREATE INDEX IF NOT EXISTS idx_sdlc_tasks_project ON sdlc_tasks(project_path);
    CREATE INDEX IF NOT EXISTS idx_sdlc_tasks_session ON sdlc_tasks(session_id);
    CREATE INDEX IF NOT EXISTS idx_sdlc_tasks_client ON sdlc_tasks(client);
    CREATE INDEX IF NOT EXISTS idx_sdlc_tasks_updated ON sdlc_tasks(updated_at);
    CREATE INDEX IF NOT EXISTS idx_sdlc_contracts_task ON sdlc_contracts(task_id);
    CREATE INDEX IF NOT EXISTS idx_sdlc_contracts_session ON sdlc_contracts(session_id);
    CREATE INDEX IF NOT EXISTS idx_sdlc_contracts_client ON sdlc_contracts(client);
    CREATE INDEX IF NOT EXISTS idx_sdlc_contracts_type ON sdlc_contracts(record_type);
    CREATE INDEX IF NOT EXISTS idx_active_sessions_ws ON active_sessions(workspace_root);
    CREATE INDEX IF NOT EXISTS idx_active_sessions_client ON active_sessions(client);
    CREATE INDEX IF NOT EXISTS idx_active_sessions_last_active ON active_sessions(last_active_at);
    CREATE INDEX IF NOT EXISTS idx_prompt_queue_status ON prompt_queue(status);
    CREATE INDEX IF NOT EXISTS idx_prompt_queue_created ON prompt_queue(created_at);
  `);

  try {
    const queueCols = (conn.prepare('PRAGMA table_info(prompt_queue)').all() as SqlRow[]).map((c) => String(c.name || ''));
    if (!queueCols.includes('workspace_root')) conn.exec("ALTER TABLE prompt_queue ADD COLUMN workspace_root TEXT DEFAULT ''");
    if (!queueCols.includes('client')) conn.exec("ALTER TABLE prompt_queue ADD COLUMN client TEXT DEFAULT ''");
  } catch (err) { swallow(err, 'db_schema.prompt_queue_columns'); }

  try {
    conn.prepare("INSERT OR IGNORE INTO telegram_config (id, enabled, mode, transport, updated_at) VALUES (1, 0, 'one_way', 'polling', ?)").run(new Date().toISOString());
  } catch (err) { swallow(err, 'db_schema.seed_telegram_config'); }

  _tryExecSql(conn, 'DROP TABLE IF EXISTS tunnel_config; DROP TABLE IF EXISTS persona_memories_migrated; DROP TABLE IF EXISTS active_sessions_migrated;');
  try { conn.prepare('DELETE FROM skill_chunks WHERE embedding IS NOT NULL AND length(embedding) != 1536').run(); } catch (err) { swallow(err, 'db_schema.prune_invalid_embeddings'); }
  try { conn.prepare("DELETE FROM agents WHERE name LIKE 'mcp_%'").run(); } catch (err) { swallow(err, 'db_schema.prune_legacy_mcp_agents'); }

  if (ftsSupported) {
    _tryExecSql(conn, "INSERT INTO skills_fts(skills_fts) VALUES('rebuild')");
    _tryExecSql(conn, "INSERT INTO persona_memories_fts(persona_memories_fts) VALUES('rebuild')");
  }

  try {
    const agentCols = new Set((conn.prepare('PRAGMA table_info(agents)').all() as SqlRow[]).map((c) => String(c.name || '')));
    if (agentCols.has('claude_model')) conn.prepare('ALTER TABLE agents DROP COLUMN claude_model').run();
    if (agentCols.has('cursor_model')) conn.prepare('ALTER TABLE agents DROP COLUMN cursor_model').run();
  } catch (err) { swallow(err, 'db_schema.drop_legacy_agent_model_cols'); }

  _tryExecSql(conn, `
    CREATE INDEX IF NOT EXISTS idx_sdlc_tasks_status_updated ON sdlc_tasks(status, updated_at);
    CREATE INDEX IF NOT EXISTS idx_persona_memories_agent_proj ON persona_memories(agent_name, project_hash);
  `);
}

function _verifyPostMigrationOrThrow(conn: DbSchemaConnection): void {
  if (!verifyIntegrity(conn)) {
    let detail = 'unknown';
    try {
      const row = conn.prepare('PRAGMA integrity_check').get() as SqlRow | undefined;
      detail = String(row ? (row.integrity_check !== undefined ? row.integrity_check : Object.values(row)[0]) : 'no result');
    } catch (err) { swallow(err, 'db_schema.integrity_check_detail'); }
    throw new Error(`SCHEMA INTEGRITY FAILURE: PRAGMA integrity_check returned '${detail}'`);
  }
  const fkViolations = conn.prepare('PRAGMA foreign_key_check').all();
  if (fkViolations.length > 0) {
    throw new Error(`FOREIGN KEY VIOLATION: ${fkViolations.length} constraint violation(s) remain after migration`);
  }
  const canonicalCheck = validateCanonicalSchema(conn);
  if (!canonicalCheck.valid) {
    throw new Error(`CANONICAL SCHEMA FAILURE: ${canonicalCheck.errors.join('; ')}`);
  }
}

function setupSchema(conn: DbSchemaConnection, backupDatabaseFn: BackupDatabaseFn | null = null): DbSchemaConnection {
  const ftsSupported = hasFts5Support(conn);
  const initialVersion = getCurrentUserVersion(conn);
  const backupInfo = createAndVerifyPreMigrationBackup(conn, backupDatabaseFn, {
    currentVersion: initialVersion,
    targetVersion: CURRENT_SCHEMA_VERSION
  });

  conn.exec('SAVEPOINT konoha_setup_schema');
  try {
    if (ftsSupported) _dropLegacyPersonaMemoriesFts(conn);
    conn.exec(CORE_SCHEMA_DDL);
    _migratePersonaMemoriesForeignKey(conn);
    _ensurePersonaMemoriesAdditiveColumns(conn);
    _tryExecSql(conn, "ALTER TABLE projects ADD COLUMN hitl_mode TEXT DEFAULT 'enabled';");
    _migrateActiveSessionsPk(conn);
    _backfillActiveSessionsProjectHash(conn);
    _renameLegacyClaudeHarnessLabel(conn);
    _mergeLegacyAgyClientRows(conn);
    _purgeLegacyDbArtifacts(conn);
    _syncCoreFts5(conn, ftsSupported);
    _applyCoreColumnAndIndexMigrations(conn, ftsSupported);

    // Yamanaka 3D Subsystem Canonical Schema & Legacy Table Purge
    threeDSchema.purgeLegacy3DTables(conn);
    threeDSchema.verifyAndApplyCanonicalSchema(conn);
    threeDSchema.applyQualityLadderMigration(conn);
    applyProfileVocabularyMigration(conn);
    // The ladder rebuild copies columns by position, so post-rebuild additive columns
    // (including the refine-fork lineage columns) are re-applied afterwards.
    threeDSchema.ensureAdditiveColumns(conn);

    // Migration v6/v7: native code intelligence index + canonical layout verification.
    _applyCodeIntelligenceMigration(conn, ftsSupported);
    // Migration v8: provenance-aware knowledge brain tables & additive columns.
    applyMemoryBrainMigration(conn);
    // Migration v11: Chunin research knowledge store (FTS5 + vector column).
    applyChuninKnowledgeSchema(conn);
    // Migration v12: Encrypted Credentials Vault (credentials, policies, audit).
    applyVaultSchema(conn);
    // Migration v13: Isolated Native CVE Intelligence tables + FTS5.
    applyCveSchema(conn, ftsSupported);
    _verifyPostMigrationOrThrow(conn);

    setUserVersion(conn, CURRENT_SCHEMA_VERSION);
    conn.exec('RELEASE konoha_setup_schema');
  } catch (err) {
    try {
      conn.exec('ROLLBACK TO konoha_setup_schema; RELEASE konoha_setup_schema;');
    } catch (rollbackErr) {
      const rbMsg = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
      process.stderr.write(`[db_schema] rollback failed during setupSchema: ${rbMsg}\n`);
      if (err && typeof err === 'object') {
        (err as Error & { rollbackError?: string }).rollbackError = rbMsg;
      }
    }
    if (backupInfo && backupInfo.backupPath && err && typeof err === 'object') {
      (err as Error & { backupPath?: string }).backupPath = backupInfo.backupPath;
    }
    throw err;
  }

  return conn;
}

function _validateAgentsColumns(conn: DbSchemaConnection, errors: string[]): void {
  const agentCols = new Set((conn.prepare('PRAGMA table_info(agents)').all() as SqlRow[]).map((c) => String(c.name || '')));
  if (agentCols.has('claude_model')) errors.push("Legacy column 'agents.claude_model' must not exist");
  if (agentCols.has('cursor_model')) errors.push("Legacy column 'agents.cursor_model' must not exist");
  for (const [col] of AGENT_SCHEMA_COLUMNS) {
    if (!agentCols.has(col)) errors.push(`Required column 'agents.${col}' is missing`);
  }
}

/**
 * Validate that the database contains strictly canonical tables, columns,
 * vector dimensions (384 float32), and zero orphaned or duplicate records.
 */
function validateCanonicalSchema(conn: DbSchemaConnection): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  try {
    const tables = new Set(
      (conn.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as SqlRow[]).map((r) => String(r.name || ''))
    );

    const forbiddenTables = ['tunnel_config', 'persona_memories_migrated', 'active_sessions_migrated', 'skills_legacy', 'model_assets', 'model_asset_chunks', 'yamanaka_models_old', 'three_assets_v1', 'mesh_cache_alias', 'roblox_models'];
    for (const forbidden of forbiddenTables) {
      if (tables.has(forbidden)) errors.push(`Legacy table '${forbidden}' must not exist`);
    }

    const requiredTables = [
      'skills', 'skill_chunks', 'tool_calls', 'active_sessions',
      'provider_usage', 'agents', 'bridges', 'projects', 'sdlc_tasks', 'sdlc_contracts', 'persona_memories',
      'memory_audit_events', 'memory_relations', 'telegram_config', 'webhooks', 'prompt_queue',
      'telegram_session_targets', 'schema_migrations', 'generation_jobs', 'assets',
      'asset_files', 'validation_results', 'llm_requests_3d',
      'code_index_roots', 'code_files', 'code_symbols', 'code_refs', 'code_chunks', 'code_edges',
      'vault_credentials', 'vault_policies', 'vault_audit', ...CVE_BASE_SCHEMA_TABLES
    ];
    for (const req of requiredTables) {
      if (!tables.has(req)) errors.push(`Required canonical table '${req}' is missing`);
    }
    if (hasFts5Support(conn)) {
      for (const fts of ['skills_fts', 'persona_memories_fts', 'code_chunks_fts', 'cve_fts']) {
        if (!tables.has(fts)) errors.push(`Required FTS5 table '${fts}' is missing`);
      }
    }

    if (tables.has('persona_memories') && !hasCanonicalMemoryBrainLayout(conn)) {
      errors.push("Canonical layout mismatch on 'persona_memories' v8 columns");
    }
    if (tables.has('agents')) _validateAgentsColumns(conn, errors);
    if (tables.has('code_chunks') && !hasCanonicalCodeChunksLayout(conn)) {
      errors.push("Canonical layout mismatch on 'code_chunks' columns");
    }

    // Assert vector chunk dimension (384 float32 = 1536 bytes)
    if (tables.has('skill_chunks')) {
      const invalidChunks = conn.prepare(
        'SELECT COUNT(*) as count FROM skill_chunks WHERE embedding IS NOT NULL AND length(embedding) != 1536'
      ).get() as SqlRow | undefined;
      const count = invalidChunks ? Number(invalidChunks.count || 0) : 0;
      if (count > 0) errors.push(`Found ${count} stale vector chunk(s) not matching 384 dimensions (1536 bytes)`);
    }

    if (tables.has('skills')) {
      const dupSkills = conn.prepare(
        'SELECT name, COUNT(*) as count FROM skills GROUP BY name HAVING COUNT(*) > 1'
      ).all() as SqlRow[];
      if (dupSkills.length > 0) {
        errors.push(`Found duplicate skill name(s): ${dupSkills.map((d) => String(d.name || '')).join(', ')}`);
      }
    }
  } catch (err) {
    errors.push(`Schema validation threw exception: ${(err as Error).message}`);
  }

  return { valid: errors.length === 0, errors };
}

export {
  CURRENT_SCHEMA_VERSION,
  getCurrentUserVersion,
  setUserVersion,
  verifyIntegrity,
  hasFts5Support,
  setupSchema,
  ensureSchema,
  validateCanonicalSchema
};
