/**
 * Konoha MCP Subsystem - Skills Search & Project Auto-Migration
 */
'use strict';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import db = require('../db');
import skillsSearchProject = require('./skills_search_project');
import {
  USER_AGENTS_YAML,
  normalizeLegacySkillName,
  contentHash,
  extractSnippet,
  getServedSkillsSet,
  getProjectSkillRoots,
  searchMirrorSkills,
  logToolCall,
  isSkillRowVisible,
  denyIfUnauthorized
} from './skills_common';
import type MigrateHelpersApi = require('@konoha/domain/migrate_helpers');
import { loadWorkspacePackage } from '../workspace_pkg';
const { shieldPromptInjection } = loadWorkspacePackage<typeof MigrateHelpersApi>('@konoha/domain/migrate_helpers', 'domain');
import type KernelApi = require('@konoha/kernel');
type Database = KernelApi.SqliteDatabase;

type YamlUtilsMod = typeof import('@konoha/primitives');
type VectorSearchMod = typeof import('@konoha/kernel');

export interface FindSkillOptions {
  limit?: number;
  agentName?: string;
  agent_name?: string;
  compact?: boolean;
  taskId?: string | null;
  task_id?: string | null;
  flowHash?: string | null;
  flow_hash?: string | null;
}

interface SkillRow {
  name: string;
  skill_name?: string;
  type: string;
  tags?: string;
  content?: string;
  byte_size?: number;
  line_count?: number;
  file_path?: string | null;
  rank?: number;
  redacted?: boolean;
  code?: string;
}


function _toSkillRow(r: Record<string, unknown>): SkillRow {
  return {
    name: String(r.name || ''),
    skill_name: typeof r.skill_name === 'string' ? r.skill_name : undefined,
    type: String(r.type || 'skill'),
    tags: typeof r.tags === 'string' ? r.tags : undefined,
    content: typeof r.content === 'string' ? r.content : undefined,
    byte_size: typeof r.byte_size === 'number' ? r.byte_size : undefined,
    line_count: typeof r.line_count === 'number' ? r.line_count : undefined,
    file_path: typeof r.file_path === 'string' ? r.file_path : null,
    rank: typeof r.rank === 'number' ? r.rank : undefined
  };
}

const HOME = process.env.HOME || process.env.USERPROFILE || os.homedir();
let yamlUtils: YamlUtilsMod;
try {
  yamlUtils = require('@konoha/primitives') as YamlUtilsMod;
} catch (_) {
  try {
    yamlUtils = require('@konoha/primitives') as YamlUtilsMod;
  } catch (_2) {
    yamlUtils = require(path.join(HOME, '.konoha', 'yaml_utils')) as YamlUtilsMod;
  }
}

const _SKILL_QUERY_CACHE = new Map<string, string>();
const MAX_QUERY_CACHE = 150;

export function clearSkillQueryCache(): void {
  _SKILL_QUERY_CACHE.clear();
}

function _fetchCandidateSkillRows(conn: Database | null, normKeyword: string, limit: number): SkillRow[] {
  if (!conn) return [];
  let rows: SkillRow[] = [];
  try {
    const vectorSearch = require('@konoha/kernel') as VectorSearchMod;
    if (vectorSearch.isSemanticSearchEnabled()) {
      const semanticResults = vectorSearch.findSkillSemantic(conn, normKeyword, limit * 2, 25) as SkillRow[];
      if (semanticResults && semanticResults.length > 0) rows = semanticResults;
    }
  } catch (e) {
    process.stderr.write(`  [Warning] Semantic search failed: ${(e as Error).message}. Falling back to FTS5.\n`);
  }
  if (!rows || rows.length === 0) {
    try {
      rows = skillsSearchProject.querySkillsByKeyword(conn, normKeyword, 50).map(_toSkillRow);
    } catch (_) {
      rows = [];
    }
  }
  return rows || [];
}

function _sortSkillRows(rows: SkillRow[], normKeyword: string): void {
  if (!rows || rows.length <= 1) return;
  const kwLower = normKeyword.toLowerCase();
  rows.sort((a, b) => {
    const aExact = a.name.toLowerCase() === kwLower || Boolean(a.skill_name && a.skill_name.toLowerCase() === kwLower);
    const bExact = b.name.toLowerCase() === kwLower || Boolean(b.skill_name && b.skill_name.toLowerCase() === kwLower);
    if (aExact && !bExact) return -1;
    if (!aExact && bExact) return 1;
    if (a.type === 'skill' && b.type === 'reference') return -1;
    if (a.type === 'reference' && b.type === 'skill') return 1;
    return 0;
  });
}

function _redactedRow(row: SkillRow): SkillRow {
  return {
    name: row.name,
    type: row.type,
    tags: row.tags,
    byte_size: row.byte_size,
    file_path: row.file_path,
    redacted: true,
    code: 'SKILL_AUTHORIZATION_DENIED',
    content: '',
    rank: row.rank
  };
}

function _collectVisibleRows(rows: SkillRow[], agentName: string | null, limit: number): SkillRow[] {
  const visible: SkillRow[] = [];
  for (const row of rows) {
    if (denyIfUnauthorized(row.name, row.tags, agentName)) {
      if (isSkillRowVisible(row) && visible.length < limit) visible.push(_redactedRow(row));
      if (visible.length >= limit) break;
      continue;
    }
    if (isSkillRowVisible(row)) visible.push(row);
    if (visible.length >= limit) break;
  }
  return visible;
}

// Merge workspace project skills with DB rows on every lookup so unmigrated or newly edited project skills remain discoverable.
function _appendProjectSkillFallbacks(normKeyword: string, limit: number, agentName: string | null, visibleRows: SkillRow[]): void {
  if (visibleRows.length >= limit) return;
  const projectRoots = getProjectSkillRoots();
  if (projectRoots.length === 0) return;
  const seen = new Set<string>();
  for (const row of visibleRows) {
    seen.add(row.name);
    if (row.skill_name) seen.add(row.skill_name);
  }
  const rows = searchMirrorSkills(normKeyword, limit, { roots: projectRoots, exclude: seen });
  for (const row of rows) {
    if (visibleRows.length >= limit) break;
    if (denyIfUnauthorized(row.name, row.tags, agentName)) {
      visibleRows.push(_redactedRow(row));
      continue;
    }
    visibleRows.push(row);
  }
}

function _appendMirrorFallbacks(normKeyword: string, limit: number, agentName: string | null, visibleRows: SkillRow[]): void {
  if (visibleRows.length > 0) return;
  const mirrorRows = searchMirrorSkills(normKeyword, limit);
  if (!mirrorRows || mirrorRows.length === 0) return;
  process.stderr.write(`  ⚠️ [find_skill] '${normKeyword}' not found in SQLite FTS5/RAG. Retrieved ${mirrorRows.length} matches from mirror fallback.\n`);
  for (const mRow of mirrorRows) {
    if (denyIfUnauthorized(mRow.name, mRow.tags, agentName)) {
      visibleRows.push(_redactedRow(mRow));
      continue;
    }
    visibleRows.push(mRow);
  }
}

function _buildFindSkillResults(visibleRows: SkillRow[], trackingKey: string): Record<string, unknown>[] {
  const servedSet = getServedSkillsSet(trackingKey);
  const results: Record<string, unknown>[] = [];
  process.stderr.write(`  → Found ${visibleRows.length} matching skill/reference entries:\n`);
  for (const row of visibleRows) {
    process.stderr.write(`    - ${row.name} (${row.type}, ${row.byte_size} bytes)\n`);
    if (row.redacted) {
      results.push({
        id: row.name, name: row.name, type: row.type, score: 1.0, estimated_tokens: 0,
        snippet: '[REDACTED]', content: '[REDACTED]', loaded: false, truncated: true, hash: null,
        redacted: true, code: row.code, requires_lab: true,
        hint: 'Red skill: only @akatsuki inside akatsuki-lab may retrieve it.'
      });
      continue;
    }
    const shielded = shieldPromptInjection(row.content || '');
    const isAlreadyServed = servedSet.has(row.name);
    servedSet.add(row.name);

    const snippet = extractSnippet(shielded, 150);
    const estTokens = Math.ceil(Buffer.byteLength(shielded, 'utf8') / 4);
    const score = row.rank ? Math.round(Math.abs(row.rank) * 100) / 100 : 1.0;

    results.push({
      id: row.name, name: row.name, type: row.type, score, estimated_tokens: estTokens,
      snippet: isAlreadyServed ? '[LOADED]' : snippet, content: isAlreadyServed ? '[LOADED]' : snippet,
      loaded: isAlreadyServed, truncated: true, hash: contentHash(shielded),
      hint: `Use get_skill('${row.name}') for full content`
    });
  }
  return results;
}

export function findSkill(
  keyword: string,
  limitArg: number | FindSkillOptions = 3,
  agentNameArg: string | null = null,
  compactArg = false,
  ...rest: Array<string | null>
): string {
  let limit = 3;
  let agentName = agentNameArg;
  let compact = compactArg;
  let [taskId = null, flowHash = null] = rest;
  if (typeof limitArg === 'object' && limitArg !== null) {
    agentName = limitArg.agentName || limitArg.agent_name || agentName;
    compact = limitArg.compact !== undefined ? limitArg.compact : compact;
    taskId = limitArg.taskId || limitArg.task_id || taskId;
    flowHash = limitArg.flowHash || limitArg.flow_hash || flowHash;
    limit = limitArg.limit !== undefined ? limitArg.limit : 3;
  } else {
    limit = limitArg;
  }
  process.stderr.write(`[mcp konoha] tool_call: find_skill(keyword='${keyword}', limit=${limit}, compact=${compact})\n`);
  try { skillsSearchProject.autoMigrateProjectSkills(); } catch (_) { /* ignore */ }

  const normKeyword = normalizeLegacySkillName(keyword);
  const trackingKey = flowHash || taskId || 'default_session';
  const activeDbPath = String((db as { DB_PATH?: string }).DB_PATH || '');
  const cacheKey = `${activeDbPath}:${process.cwd()}:${normKeyword}:${limit}:${compact}:${agentName || ''}:${trackingKey}`;
  const cached = _SKILL_QUERY_CACHE.get(cacheKey);
  if (cached !== undefined) {
    logToolCall('find_skill', normKeyword || keyword, cached, agentName);
    return cached;
  }

  const keywordDenied = denyIfUnauthorized(normKeyword, null, agentName);
  if (keywordDenied) {
    const res = JSON.stringify(keywordDenied);
    logToolCall('find_skill', keyword, res, agentName);
    return res;
  }

  let conn: Database | null = null;
  try { conn = db.acquirePooledConnection(); } catch (_) { conn = null; }
  try {
    const rows = _fetchCandidateSkillRows(conn, normKeyword, limit);
    _sortSkillRows(rows, normKeyword);
    const visibleRows = _collectVisibleRows(rows, agentName, limit);
    _appendProjectSkillFallbacks(normKeyword, limit, agentName, visibleRows);
    _appendMirrorFallbacks(normKeyword, limit, agentName, visibleRows);

    if (visibleRows.length === 0) {
      process.stderr.write('  → 0 skills found\n');
      const res = JSON.stringify({ found: 0, query: normKeyword, message: `No skills found for '${normKeyword}'. Use list_skills to see available skills.` });
      logToolCall('find_skill', normKeyword, res, agentName);
      return res;
    }

    const results = _buildFindSkillResults(visibleRows, trackingKey);
    const unsnippetedBaseline = visibleRows.reduce((acc, r) => acc + (Number(r.byte_size) || 0), 0);
    const res = JSON.stringify({ found: results.length, query: normKeyword, results });
    logToolCall('find_skill', normKeyword, res, agentName, Math.max(Buffer.byteLength(res, 'utf8'), unsnippetedBaseline));

    if (_SKILL_QUERY_CACHE.size >= MAX_QUERY_CACHE) {
      const firstKey = _SKILL_QUERY_CACHE.keys().next().value;
      if (firstKey !== undefined) _SKILL_QUERY_CACHE.delete(firstKey);
    }
    _SKILL_QUERY_CACHE.set(cacheKey, res);
    return res;
  } finally {
    if (conn) {
      try { conn.close(); } catch (_) { /* best-effort */ }
    }
  }
}

export interface ListSkillsOptions {
  limit?: number;
  offset?: number;
  type?: string;
  filter?: string;
  include_references?: boolean;
}

const DEFAULT_LIST_SKILLS_LIMIT = 50;
const MAX_LIST_SKILLS_LIMIT = 200;
const MAX_LIST_SKILLS_BYTES = 16384;
const MAX_TAG_STRING_CHARS = 256;

export function listSkills(
  agentName: string | null = null,
  fields: string[] | null = null,
  options: ListSkillsOptions = {}
): string {
  process.stderr.write(`[mcp konoha] tool_call: list_skills(fields=${JSON.stringify(fields)})\n`);
  try { skillsSearchProject.autoMigrateProjectSkills(); } catch (_) { /* ignore */ }

  const explicitFields = Boolean(fields && Array.isArray(fields) && fields.length > 0);
  const effFields = explicitFields ? (fields as string[]) : ['name', 'type', 'size'];

  let conn: Database | null = null;
  try { conn = db.acquirePooledConnection(); } catch (_) { conn = null; }
  try {
    let rows: SkillRow[] = [];
    if (conn) {
      try {
        rows = conn.prepare(`
          SELECT name, skill_name, type, tags, byte_size, line_count, file_path
          FROM skills
          ORDER BY skill_name, type DESC, name
        `).all().map(_toSkillRow);
      } catch (_) { rows = []; }
    }

    const projectRows = searchMirrorSkills('', 100, {
      allowEmpty: true,
      roots: getProjectSkillRoots(),
      exclude: (rows || []).map((r) => r.name)
    });
    if (projectRows.length > 0) rows = [...(rows || []), ...projectRows];
    if (!rows || rows.length === 0) {
      rows = searchMirrorSkills('', 100, { allowEmpty: true });
    }

    const typeFilter = typeof options.type === 'string' && options.type.trim() ? options.type.trim().toLowerCase() : null;
    const textFilter = typeof options.filter === 'string' && options.filter.trim() ? options.filter.trim().toLowerCase() : null;
    const includeRefs = options.include_references !== false;

    const allVisible: Array<{ row: SkillRow; denied: ReturnType<typeof denyIfUnauthorized> }> = [];
    const seenNames = new Set<string>();
    for (const row of rows) {
      if (seenNames.has(row.name)) continue;
      seenNames.add(row.name);
      if (!isSkillRowVisible(row)) continue;
      if (!includeRefs && row.type === 'reference') continue;
      if (typeFilter && String(row.type || '').toLowerCase() !== typeFilter) continue;
      if (textFilter && !`${row.name} ${row.skill_name || ''} ${row.type || ''}`.toLowerCase().includes(textFilter)) continue;
      allVisible.push({ row, denied: denyIfUnauthorized(row.name, row.tags, agentName) });
    }

    allVisible.sort((a, b) => (a.row.type === 'skill' ? 0 : 1) - (b.row.type === 'skill' ? 0 : 1));
    const totalCount = allVisible.length;
    const offset = typeof options.offset === 'number' && options.offset > 0 ? Math.floor(options.offset) : 0;
    const rawLimit = typeof options.limit === 'number' && options.limit > 0
      ? Math.min(MAX_LIST_SKILLS_LIMIT, Math.floor(options.limit))
      : ((explicitFields || Boolean(textFilter) || Boolean(typeFilter)) && totalCount <= 100
          ? Math.max(1, totalCount)
          : DEFAULT_LIST_SKILLS_LIMIT);
    const keepFullTags = Boolean(explicitFields && totalCount <= 25 && effFields.includes('tags'));

    const skills: Record<string, unknown>[] = [];
    let approxBytes = 64;
    for (const item of allVisible.slice(offset, offset + rawLimit)) {
      const { row, denied } = item;
      const entry: Record<string, unknown> = {};
      if (effFields.includes('name')) entry.name = row.name;
      if (effFields.includes('type')) entry.type = row.type;
      if (effFields.includes('size')) entry.size = row.byte_size;
      if (effFields.includes('tags') && row.tags !== undefined) {
        entry.tags = (!keepFullTags && row.tags.length > MAX_TAG_STRING_CHARS)
          ? `${row.tags.slice(0, MAX_TAG_STRING_CHARS - 3)}...`
          : row.tags;
      }
      if (effFields.includes('lines')) entry.lines = row.line_count;
      if (effFields.includes('skill_name')) entry.skill_name = row.skill_name;
      if (denied) {
        entry.redacted = true;
        entry.code = denied.code;
        entry.requires_lab = true;
      }
      const entryBytes = Buffer.byteLength(JSON.stringify(entry), 'utf8') + 1;
      if (skills.length > 0 && approxBytes + entryBytes > MAX_LIST_SKILLS_BYTES) break;
      approxBytes += entryBytes;
      skills.push(entry);
    }

    const truncated = offset + skills.length < totalCount;
    const res = JSON.stringify({
      count: totalCount,
      returned: skills.length,
      total_count: totalCount,
      limit: rawLimit,
      offset,
      truncated,
      ...(truncated ? { next_offset: offset + skills.length } : {}),
      skills
    });
    logToolCall('list_skills', '', res, agentName);
    return res;
  } finally {
    if (conn) {
      try { conn.close(); } catch (_) { /* best-effort */ }
    }
  }
}

function _getSkillsFromYaml(agentName: string): unknown[] | null {
  if (!fs.existsSync(USER_AGENTS_YAML)) return null;
  try {
    const parsed = yamlUtils.parseYaml(fs.readFileSync(USER_AGENTS_YAML, 'utf8'));
    if (!Array.isArray(parsed)) return null;
    for (const ag of parsed) {
      const rec = ag as { name?: string; skills?: unknown[] } | null;
      if (rec?.name === agentName) {
        return Array.isArray(rec.skills) ? rec.skills : [];
      }
    }
  } catch (_) { /* ignore */ }
  return null;
}

export function getAgentSkills(agentName: string | null | undefined): unknown[] | null {
  if (!agentName) return null;
  let conn: Database | null = null;
  try {
    conn = db.acquirePooledConnection();
    const row = conn.prepare('SELECT skills FROM agents WHERE name = ?').get(agentName);
    if (row && typeof row.skills === 'string' && row.skills) {
      try { return JSON.parse(row.skills) as unknown[]; } catch (_) { /* ignore */ }
    }
    return _getSkillsFromYaml(agentName);
  } catch (e) {
    process.stderr.write(`[mcp konoha] Error reading agent skills: ${(e as Error).message}\n`);
    return null;
  } finally {
    if (conn) {
      try { conn.close(); } catch (_) { /* intentional fallback */ }
    }
  }
}

export const autoDetectSkills = skillsSearchProject.autoDetectSkills;
export const autoMigrateProjectSkills = skillsSearchProject.autoMigrateProjectSkills;
export const querySkillsByKeyword = skillsSearchProject.querySkillsByKeyword;
