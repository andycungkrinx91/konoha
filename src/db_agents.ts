#!/usr/bin/env node
/**
 * Agent and model storage management for Konoha via SQLite (skills.db).
 * Pure Node.js replacement for db_agents.py using the node:sqlite driver and yaml_utils.
 */

'use strict';

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import db = require('./db');
import type Database = require('./sqlite_driver');

interface YamlUtilsLike {
  parseYaml: (yamlStr: string | null | undefined) => unknown;
  stringifyYaml: (val: unknown, indent?: number) => string;
}

export interface AgentDbRecord {
  name: string;
  icon?: string | null;
  title?: string | null;
  model?: string | null;
  purpose?: string | null;
  skills: string[];
  delegateWhen?: string | null;
  delegate_when?: string | null;
  constraints?: string | null;
  constraints_text?: string | null;
  workflow?: string | null;
  description?: string | null;
  instructions?: string | null;
  delegationKeywords?: string | null;
  delegation_keywords?: string | null;
  enable_mcp_tools?: boolean;
  [key: string]: unknown;
}

function _loadYamlUtils(): YamlUtilsLike {
  const candidates = [
    '../bin/lib/yaml_utils',
    './yaml_utils',
    path.join(os.homedir(), '.konoha', 'yaml_utils')
  ];
  for (const candidate of candidates) {
    try {
      return require(candidate) as YamlUtilsLike;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw err;
    }
  }
  throw new Error('Cannot resolve yaml_utils for db_agents');
}

const { parseYaml, stringifyYaml } = _loadYamlUtils();
const AGENTS_YAML_PATH = path.normalize(path.join(os.homedir(), '.agents', 'agents.yaml'));

// ON CONFLICT DO UPDATE, never INSERT OR REPLACE: REPLACE deletes the row and
// reinserts it, so every column this statement omits becomes NULL. model_tier and
// cursor_fallback_model are not in the YAML, and getMainModel() reads model_tier,
// so a reseed used to erase the configured model. One shared statement keeps the
// four write paths from drifting on which columns they preserve.
const UPSERT_AGENT_SQL = `
  INSERT INTO agents (
    name, icon, title, model, purpose, skills, delegate_when,
    constraints_text, workflow, description, instructions, delegation_keywords,
    enable_mcp_tools
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(name) DO UPDATE SET
    icon = excluded.icon,
    title = excluded.title,
    model = excluded.model,
    purpose = excluded.purpose,
    skills = excluded.skills,
    delegate_when = excluded.delegate_when,
    constraints_text = excluded.constraints_text,
    workflow = excluded.workflow,
    description = excluded.description,
    instructions = excluded.instructions,
    delegation_keywords = excluded.delegation_keywords,
    enable_mcp_tools = excluded.enable_mcp_tools
`;

function getDbConnection(dbPath: string | null = null): Database {
  const target = dbPath !== null ? dbPath : db.DB_PATH;
  const conn = db.getConnection(target, false);
  (db.ensureSchema || db.setupSchema)(conn);
  return conn;
}

function _readYamlAgents(): AgentDbRecord[] | null {
  if (!fs.existsSync(AGENTS_YAML_PATH)) return null;
  try {
    const content = fs.readFileSync(AGENTS_YAML_PATH, 'utf-8');
    const data = parseYaml(content);
    return Array.isArray(data) && data.length > 0 ? (data as AgentDbRecord[]) : null;
  } catch (_) {
    return null;
  }
}

function bindAgentRow(stmt: ReturnType<Database['prepare']>, a: Partial<AgentDbRecord>): void {
  const skillsStr = JSON.stringify(a.skills || []);
  stmt.run(
    a.name,
    a.icon || null,
    a.title || null,
    a.model || null,
    a.purpose || null,
    skillsStr,
    a.delegateWhen || a.delegate_when || null,
    a.constraints || a.constraints_text || null,
    a.workflow || null,
    a.description || null,
    a.instructions || null,
    a.delegationKeywords || a.delegation_keywords || null,
    (a.enable_mcp_tools !== undefined ? a.enable_mcp_tools : true) ? 1 : 0
  );
}

function _insertYamlAgents(conn: Database, data: AgentDbRecord[]): void {
  const stmt = conn.prepare(UPSERT_AGENT_SQL);
  const tx = conn.transaction(() => {
    for (const a of data) {
      if (!a.name || a.name.startsWith('mcp_')) continue;
      bindAgentRow(stmt, a);
    }
  });
  tx();
}

function autoMigrateYamlToDb(conn: Database): void {
  const row = conn.prepare('SELECT COUNT(*) as cnt FROM agents').get() as { cnt?: number } | undefined;
  if (row && Number(row.cnt || 0) > 0) return;
  const data = _readYamlAgents();
  if (data) _insertYamlAgents(conn, data);
}

function mapAgentRow(r: Record<string, unknown>): AgentDbRecord {
  let skills: string[] = [];
  try {
    const parsed: unknown = r.skills ? JSON.parse(String(r.skills)) : [];
    if (Array.isArray(parsed)) skills = parsed.map((s) => String(s));
  } catch (_) {
    skills = [];
  }

  return {
    name: String(r.name || ''),
    icon: (r.icon as string | null | undefined) ?? null,
    title: (r.title as string | null | undefined) ?? null,
    model: (r.model as string | undefined) || undefined,
    purpose: (r.purpose as string | null | undefined) ?? null,
    skills,
    delegateWhen: (r.delegate_when as string | null | undefined) ?? null,
    constraints: (r.constraints_text as string | null | undefined) ?? null,
    workflow: (r.workflow as string | null | undefined) ?? null,
    description: (r.description as string | null | undefined) ?? null,
    instructions: (r.instructions as string | null | undefined) ?? null,
    delegationKeywords: (r.delegation_keywords as string | null | undefined) ?? null,
    enable_mcp_tools: Boolean(r.enable_mcp_tools)
  };
}

function syncDbToYaml(conn: Database): void {
  const rows = conn.prepare(`
    SELECT name, icon, title, model, purpose, skills, delegate_when,
           constraints_text, workflow, description, instructions, delegation_keywords,
           enable_mcp_tools
    FROM agents
    WHERE name NOT LIKE 'mcp_%'
  `).all();

  const agentsList = rows.map(mapAgentRow);
  const dir = path.dirname(AGENTS_YAML_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(AGENTS_YAML_PATH, stringifyYaml(agentsList), 'utf-8');
}

function listAgents(dbPath: string | null = null): AgentDbRecord[] {
  const conn = getDbConnection(dbPath);
  try {
    autoMigrateYamlToDb(conn);
    const rows = conn.prepare(`
      SELECT name, icon, title, model, purpose, skills, delegate_when,
             constraints_text, workflow, description, instructions, delegation_keywords,
             enable_mcp_tools
      FROM agents
      WHERE name NOT LIKE 'mcp_%'
    `).all();
    return rows.map(mapAgentRow);
  } finally {
    conn.close();
  }
}

function upsertAgent(agentDict: Partial<AgentDbRecord>, dbPath: string | null = null): void {
  const conn = getDbConnection(dbPath);
  try {
    autoMigrateYamlToDb(conn);
    const name = agentDict.name;
    if (!name) throw new Error('Agent name is required');
    bindAgentRow(conn.prepare(UPSERT_AGENT_SQL), agentDict);
    syncDbToYaml(conn);
  } finally {
    conn.close();
  }
}

function deleteAgent(name: string, dbPath: string | null = null): void {
  const conn = getDbConnection(dbPath);
  try {
    autoMigrateYamlToDb(conn);
    conn.prepare('DELETE FROM agents WHERE name = ? OR LOWER(name) = ?').run(name, (name || '').toLowerCase());
    syncDbToYaml(conn);
  } finally {
    conn.close();
  }
}

function _replaceAgentsInDb(conn: Database, data: AgentDbRecord[]): void {
  const tx = conn.transaction(() => {
    // Delete only the agents the YAML dropped. A blanket DELETE FROM agents
    // followed by a reinsert erased model_tier and cursor_fallback_model for
    // every agent, since the YAML does not carry them.
    const keep = data.filter((a) => a.name).map((a) => a.name);
    if (keep.length > 0) {
      const placeholders = keep.map(() => '?').join(',');
      conn.prepare(`DELETE FROM agents WHERE name NOT IN (${placeholders})`).run(...keep);
    }
    const stmt = conn.prepare(UPSERT_AGENT_SQL);
    for (const a of data) {
      if (!a.name) continue;
      bindAgentRow(stmt, a);
    }
  });
  tx();
}

function importYamlToDb(dbPath: string | null = null): void {
  const conn = getDbConnection(dbPath);
  try {
    const data = _readYamlAgents();
    if (data !== null) _replaceAgentsInDb(conn, data);
  } finally {
    conn.close();
  }
}

function bulkImportAgents(agentsList: Partial<AgentDbRecord>[], dbPath: string | null = null): void {
  const conn = getDbConnection(dbPath);
  try {
    const stmt = conn.prepare(UPSERT_AGENT_SQL);
    const insertMany = conn.transaction((list: Partial<AgentDbRecord>[]) => {
      for (const a of list) {
        if (!a.name || a.name.startsWith('mcp_')) continue;
        bindAgentRow(stmt, a);
      }
    });
    insertMany(agentsList);
  } finally {
    conn.close();
  }
}

function _compactAgents(agents: AgentDbRecord[]): AgentDbRecord[] {
  for (const a of agents) {
    for (const k of ['instructions', 'constraints', 'workflow', 'description', 'constraints_text']) {
      if (a[k]) a[k] = '';
    }
  }
  return agents;
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.length < 1) {
    console.log(JSON.stringify(listAgents()));
    return;
  }

  const cmd = args[0];
  if (cmd === '--list' || cmd === 'list') {
    console.log(JSON.stringify(listAgents()));
  } else if (cmd === '--list-compact' || cmd === 'list-compact') {
    console.log(JSON.stringify(_compactAgents(listAgents())));
  } else if (cmd === '--bulk-import') {
    if (args.length < 2) process.exit(1);
    const agents: unknown = JSON.parse(args[1]);
    if (Array.isArray(agents)) {
      bulkImportAgents(agents as Partial<AgentDbRecord>[]);
      console.log(JSON.stringify({ ok: true }));
    } else {
      process.exit(1);
    }
  } else if (cmd === '--upsert' || cmd === 'upsert') {
    if (args.length < 2) process.exit(1);
    const a = JSON.parse(args[1]) as Partial<AgentDbRecord>;
    upsertAgent(a);
    console.log(JSON.stringify({ ok: true }));
  } else if (cmd === '--delete' || cmd === 'delete') {
    if (args.length < 2) process.exit(1);
    deleteAgent(args[1]);
    console.log(JSON.stringify({ ok: true }));
  } else if (cmd === '--sync' || cmd === 'sync') {
    const conn = getDbConnection();
    try {
      autoMigrateYamlToDb(conn);
      syncDbToYaml(conn);
    } finally {
      conn.close();
    }
    console.log(JSON.stringify({ ok: true }));
  } else if (cmd === '--import' || cmd === 'import') {
    importYamlToDb();
    console.log(JSON.stringify({ ok: true }));
  } else {
    console.log(JSON.stringify(listAgents()));
  }
}

const isCliEntrypoint =
  require.main === module ||
  Boolean(require.main && /[\\/]db_agents\.js$/.test(require.main.filename));

if (isCliEntrypoint) {
  main();
}

export {
  listAgents,
  listAgents as list_agents,
  upsertAgent,
  upsertAgent as upsert_agent,
  deleteAgent,
  deleteAgent as delete_agent,
  importYamlToDb,
  importYamlToDb as import_yaml_to_db,
  bulkImportAgents,
  bulkImportAgents as bulk_import_agents,
  autoMigrateYamlToDb,
  autoMigrateYamlToDb as auto_migrate_yaml_to_db,
  syncDbToYaml,
  syncDbToYaml as sync_db_to_yaml,
  getDbConnection,
  getDbConnection as get_db_connection
};
