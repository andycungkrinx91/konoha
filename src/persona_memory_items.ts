'use strict';

import crypto = require('crypto');
import projects = require('./persona_memory_projects');
import canonicalAgents = require('./canonical_agents');
import type Database = require('./sqlite_driver');

type DbOrPath = string | Database | null | undefined;
type ClientDetectionModule = { detectActiveAgent: () => string | null };
type BrainFacade = {
  remember: (opts: Record<string, unknown>) => { id: string };
  recall: (opts: Record<string, unknown>) => unknown;
  listKnowledge: (opts: Record<string, unknown>) => unknown;
  deleteKnowledge: (memoryId: string, opts: { dbPath?: DbOrPath }) => unknown;
};

export interface SessionFilterOptions {
  allSessions?: boolean;
  explicitSession?: boolean;
  pHash?: string | null;
  strictSession?: boolean;
  sessionId?: string | null;
  prefix?: string;
}

export interface PruneOptions {
  projectHash?: string | null;
  projectPath?: string | null;
  agentName?: string | null;
  olderThanDays?: number;
  minImportance?: number;
  memoryType?: string | null;
  clearInvariants?: boolean;
  all?: boolean;
}

function _requireWithSrcFallback<T>(distSpec: string, srcSpec: string): T {
  try {
    return require(distSpec) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'MODULE_NOT_FOUND') {
      return require(srcSpec) as T;
    }
    throw err;
  }
}

function _getBrain(): BrainFacade {
  return _requireWithSrcFallback<BrainFacade>('./memory_brain', '../src/memory_brain');
}

function saveMemory(
  agentName: string | Record<string, unknown> | null,
  content?: string,
  title = '',
  memoryType = 'rule',
  tags = '',
  importance = 1,
  projectPath: string | null = null,
  projectHash: string | null = null,
  sessionId: string | null = null,
  dbPath: DbOrPath = undefined
): string {
  const resolvedDb = dbPath === undefined ? projects.DB_PATH : dbPath;
  const opts = typeof agentName === 'object' && agentName !== null
    ? agentName
    : { agentName, content, title, memoryType, tags, importance, projectPath, projectHash, sessionId, dbPath: resolvedDb };
  return _getBrain().remember(opts).id;
}

function memoryContentExists(
  content: string | Record<string, unknown> | null,
  agentName: string | null = null,
  _projectPath: string | null = null,
  _projectHash: string | null = null,
  dbPath: DbOrPath = undefined
): boolean {
  let targetContent: unknown = content;
  let targetAgent = agentName;
  let targetDb = dbPath === undefined ? projects.DB_PATH : dbPath;
  if (typeof content === 'object' && content !== null) {
    targetAgent = String(content.agentName || content.agent_name || '') || null;
    targetDb = (content.dbPath as DbOrPath) || (content.db_path as DbOrPath) || projects.DB_PATH;
    targetContent = content.content;
  }
  const c = (typeof targetContent === 'string' ? targetContent : String(targetContent || '')).trim();
  if (!c) return false;

  let cleanAgent = (targetAgent || '').toLowerCase().trim();
  if (cleanAgent.startsWith('mcp_')) cleanAgent = cleanAgent.substring(4);

  const conn = projects.getDb(targetDb ?? null);
  try {
    projects.initMemoryTables(conn);
    if (cleanAgent) {
      const row = conn.prepare("SELECT 1 FROM persona_memories WHERE agent_name = ? AND content = ? AND lifecycle_status = 'active' LIMIT 1").get(cleanAgent, c);
      return Boolean(row);
    }
    const row = conn.prepare("SELECT 1 FROM persona_memories WHERE content = ? AND lifecycle_status = 'active' LIMIT 1").get(c);
    return Boolean(row);
  } finally {
    conn.close();
  }
}

function appendSessionFilter(options: SessionFilterOptions): { clause: string; params: string[] } {
  const { allSessions, explicitSession, pHash, strictSession, sessionId, prefix = '' } = options;
  const col = prefix ? `${prefix}.` : '';
  const projectBoundary = pHash
    ? ` AND ${col}project_hash = ?`
    : ` AND (${col}project_hash = '' OR ${col}project_hash IS NULL)`;
  const projectParams = pHash ? [pHash] : [];
  if (allSessions) {
    return pHash ? { clause: projectBoundary, params: projectParams } : { clause: '', params: [] };
  }
  const sid = String(sessionId).trim();
  if (explicitSession) {
    if (pHash && !strictSession) {
      return {
        clause: ` AND ((${col}session_id = ? AND (${col}project_hash = ? OR ${col}project_hash = '' OR ${col}project_hash IS NULL)) OR (${col}project_hash = ? AND ${col}memory_type != 'episodic'))`,
        params: [sid, pHash, pHash]
      };
    }
    return {
      clause: ` AND (${col}session_id = ? OR (${col}session_id = '' AND (${col}project_hash = '' OR ${col}project_hash IS NULL)))`,
      params: [sid]
    };
  }
  return {
    clause: ` AND (${col}memory_type != 'episodic' OR (${col}session_id = '' AND (${col}project_hash = '' OR ${col}project_hash IS NULL)))`,
    params: []
  };
}

function _resolveMemoryOpts(
  agentNameOrOpts: string | Record<string, unknown> | null,
  fallback: Record<string, unknown>,
  dbPath: DbOrPath
): Record<string, unknown> {
  if (typeof agentNameOrOpts === 'object' && agentNameOrOpts !== null) return agentNameOrOpts;
  return {
    agentName: agentNameOrOpts,
    ...fallback,
    dbPath: dbPath === undefined ? projects.DB_PATH : dbPath
  };
}

function queryMemories(
  agentName: string | Record<string, unknown> | null = null,
  query = '',
  memoryType: string | null = null,
  projectPath: string | null = null,
  projectHash: string | null = null,
  sessionId: string | null = null,
  limit = 5,
  dbPath: DbOrPath = undefined
): unknown {
  return _getBrain().recall(
    _resolveMemoryOpts(agentName, { query, memoryType, projectPath, projectHash, sessionId, limit }, dbPath)
  );
}

function listMemories(
  agentName: string | Record<string, unknown> | null = null,
  memoryType: string | null = null,
  projectPath: string | null = null,
  projectHash: string | null = null,
  sessionId: string | null = null,
  limit = 50,
  dbPath: DbOrPath = undefined
): unknown {
  return _getBrain().listKnowledge(
    _resolveMemoryOpts(agentName, { memoryType, projectPath, projectHash, sessionId, limit }, dbPath)
  );
}

function deleteMemory(memoryId: string, dbPath: DbOrPath = null): unknown {
  return _getBrain().deleteKnowledge(memoryId, { dbPath });
}

function _buildPruneProjectQuery(pHash: string, options: PruneOptions): { sql: string; params: Array<string | number> } {
  let sql = 'DELETE FROM persona_memories WHERE project_hash = ?';
  const params: Array<string | number> = [pHash];
  if (options.olderThanDays && Number(options.olderThanDays) > 0) {
    sql += " AND created_at < datetime('now', '-' || ? || ' days')";
    params.push(Math.floor(Number(options.olderThanDays)));
  }
  if (options.minImportance && Number(options.minImportance) > 0) {
    sql += ' AND importance <= ?';
    params.push(Math.floor(Number(options.minImportance)));
  }
  if (options.memoryType) {
    sql += ' AND memory_type = ?';
    params.push(options.memoryType.trim().toLowerCase());
  }
  return { sql, params };
}

function _executePruneProjectTx(
  conn: Database,
  sql: string,
  params: Array<string | number>,
  pHash: string,
  options: PruneOptions
): { deleted: number; project_hash: string; invariants_cleared: boolean } {
  const tx = conn.transaction(() => {
    const res = conn.prepare(sql).run(...params);
    let invariantsCleared = false;
    if (options.clearInvariants || options.all) {
      conn.prepare("UPDATE projects SET context_summary = '' WHERE project_hash = ?").run(pHash);
      invariantsCleared = true;
    }
    return { deleted: Number(res.changes || 0), project_hash: pHash, invariants_cleared: invariantsCleared };
  });
  return tx();
}

function pruneProjectMemories(
  projectPathOrHash: string | null | undefined,
  options: PruneOptions = {},
  dbPath: DbOrPath = null
): { deleted: number; project_hash: string; invariants_cleared?: boolean } {
  const conn = projects.getDb(dbPath ?? null);
  try {
    projects.initMemoryTables(conn);
    let pHash = '';
    if (projectPathOrHash) {
      const trimmed = projectPathOrHash.trim();
      pHash = trimmed.length === 12 && /^[a-f0-9]+$/i.test(trimmed)
        ? trimmed.toLowerCase()
        : projects.computeProjectHash(trimmed);
    }
    if (!pHash) return { deleted: 0, project_hash: '' };

    const { sql, params } = _buildPruneProjectQuery(pHash, options);
    return _executePruneProjectTx(conn, sql, params, pHash, options);
  } finally {
    conn.close();
  }
}

function _resolvePruneProjectHash(options: PruneOptions): string | null {
  if (options.projectHash) return options.projectHash;
  if (options.projectPath) return projects.computeProjectHash(options.projectPath);
  return null;
}

function _buildPruneMemoriesQuery(options: PruneOptions): { sql: string; params: Array<string | number> } {
  let sql = 'DELETE FROM persona_memories WHERE 1=1';
  const params: Array<string | number> = [];

  const pHash = _resolvePruneProjectHash(options);
  if (pHash) {
    sql += ' AND project_hash = ?';
    params.push(pHash);
  }
  if (options.agentName) {
    let clean = options.agentName.toLowerCase().trim();
    if (clean.startsWith('mcp_')) clean = clean.substring(4);
    sql += ' AND agent_name = ?';
    params.push(clean);
  }
  if (options.olderThanDays && Number(options.olderThanDays) > 0) {
    sql += " AND created_at < datetime('now', '-' || ? || ' days')";
    params.push(Math.floor(Number(options.olderThanDays)));
  }
  if (options.minImportance && Number(options.minImportance) > 0) {
    sql += ' AND importance <= ?';
    params.push(Math.floor(Number(options.minImportance)));
  }
  if (options.memoryType) {
    sql += ' AND memory_type = ?';
    params.push(options.memoryType.trim().toLowerCase());
  }
  return { sql, params };
}

function pruneMemories(options: PruneOptions = {}, dbPath: DbOrPath = undefined): { deleted: number } {
  const conn = projects.getDb(dbPath === undefined ? projects.DB_PATH : dbPath);
  try {
    projects.initMemoryTables(conn);
    const { sql, params } = _buildPruneMemoriesQuery(options);
    const res = conn.prepare(sql).run(...params);
    return { deleted: Number(res.changes || 0) };
  } finally {
    conn.close();
  }
}

function countMemories(
  agentName: string | Record<string, unknown> | null = null,
  projectPath: string | null = null,
  projectHash: string | null = null,
  dbPath: DbOrPath = undefined
): number {
  let targetAgent = agentName;
  let targetPath = projectPath;
  let targetHash = projectHash;
  let targetDb = dbPath === undefined ? projects.DB_PATH : dbPath;
  if (typeof agentName === 'object' && agentName !== null) {
    targetPath = (agentName.projectPath as string | null) || (agentName.project_path as string | null) || null;
    targetHash = (agentName.projectHash as string | null) || (agentName.project_hash as string | null) || null;
    targetDb = (agentName.dbPath as DbOrPath) || (agentName.db_path as DbOrPath) || projects.DB_PATH;
    targetAgent = (agentName.agentName as string | null) || (agentName.agent_name as string | null) || null;
  }

  const conn = projects.getDb(targetDb ?? null);
  try {
    projects.initMemoryTables(conn);
    let sql = "SELECT COUNT(*) as cnt FROM persona_memories WHERE lifecycle_status = 'active'";
    const params: string[] = [];

    if (typeof targetAgent === 'string' && targetAgent) {
      let clean = targetAgent.toLowerCase().trim();
      if (clean.startsWith('mcp_')) clean = clean.substring(4);
      sql += " AND (agent_name = ? OR agent_name = 'global')";
      params.push(clean);
    }

    let pHash = '';
    if (targetHash) pHash = targetHash.trim();
    else if (targetPath) pHash = projects.computeProjectHash(targetPath);

    if (pHash) {
      sql += " AND (project_hash = ? OR project_hash = '')";
      params.push(pHash);
    }

    const row = conn.prepare(sql).get(...params);
    return row ? Number(row.cnt || 0) : 0;
  } catch (_) {
    return 0;
  } finally {
    conn.close();
  }
}

function pruneSessionMemories(sessionId: string | null | undefined, dbPath: DbOrPath = undefined): { deleted: number } {
  if (!sessionId) return { deleted: 0 };
  const conn = projects.getDb(dbPath === undefined ? projects.DB_PATH : dbPath);
  try {
    projects.initMemoryTables(conn);
    const res = conn.prepare('DELETE FROM persona_memories WHERE session_id = ?').run(sessionId);
    return { deleted: Number(res.changes || 0) };
  } finally {
    conn.close();
  }
}

function resolveMemoryAgent(explicitAgent: unknown): string {
  const explicit = canonicalAgents.normalizeAgentName(explicitAgent);
  if (explicit && canonicalAgents.isCanonicalAgent(explicit)) return explicit;
  try {
    const detection = _requireWithSrcFallback<ClientDetectionModule>('./mcp/client_detection', '../src/mcp/client_detection');
    const detected = canonicalAgents.normalizeAgentName(detection.detectActiveAgent());
    if (detected && canonicalAgents.isCanonicalAgent(detected)) return detected;
  } catch (_) {
    /* detection unavailable: fall through to router */
  }
  return 'sannin';
}

function recordFlowSkill(
  flowHash: string,
  skillName: string,
  taskId: string | null = null,
  sessionId: string | null = null,
  ...rest: [string | null | undefined, DbOrPath?, (string | null)?]
): string | null {
  const [projectPath = null, dbPath = undefined, agentName = null] = rest;
  if (!flowHash || !skillName) return null;
  const cleanSkill = skillName.trim();
  const cleanFlow = flowHash.trim();
  const conn = projects.getDb(dbPath === undefined ? projects.DB_PATH : dbPath);
  try {
    projects.initMemoryTables(conn);
    const existing = conn.prepare(
      "SELECT id FROM persona_memories WHERE memory_type = 'flow_skill' AND tags = ? AND title = ? LIMIT 1"
    ).get(cleanFlow, cleanSkill);
    if (existing) return String(existing.id);

    const now = new Date().toISOString();
    const content = JSON.stringify({ flow_hash: cleanFlow, skill_name: cleanSkill, task_id: taskId, loaded_at: now });
    const pHash = projectPath ? projects.computeProjectHash(projectPath) : null;
    const memId = crypto.randomUUID().substring(0, 8);
    conn.prepare(
      `INSERT INTO persona_memories (id, agent_name, project_hash, session_id, memory_type, title, content, tags, importance, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'flow_skill', ?, ?, ?, 1, ?, ?)`
    ).run(memId, resolveMemoryAgent(agentName), pHash, sessionId || '', cleanSkill, content, cleanFlow, now, now);
    return memId;
  } catch (_) {
    return null;
  } finally {
    conn.close();
  }
}

function getFlowSkills(flowHash: string | null | undefined, dbPath: DbOrPath = undefined): string[] {
  if (!flowHash) return [];
  const cleanFlow = flowHash.trim();
  const conn = projects.getDb(dbPath === undefined ? projects.DB_PATH : dbPath);
  try {
    projects.initMemoryTables(conn);
    const rows = conn.prepare(
      "SELECT title FROM persona_memories WHERE memory_type = 'flow_skill' AND tags = ? ORDER BY id ASC"
    ).all(cleanFlow);
    return rows.map((r) => String(r.title || ''));
  } catch (_) {
    return [];
  } finally {
    conn.close();
  }
}

export {
  saveMemory,
  memoryContentExists,
  appendSessionFilter,
  queryMemories,
  listMemories,
  deleteMemory,
  pruneProjectMemories,
  pruneMemories,
  countMemories,
  pruneSessionMemories,
  recordFlowSkill,
  getFlowSkills
};
