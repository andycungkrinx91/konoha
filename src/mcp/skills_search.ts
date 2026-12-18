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
import { expandBilingualSkillQuery, selectBilingualSkillSection, swallow, type SupportedTaskLanguage } from '@konoha/kernel';
import { resolveResponseLanguageFromContext } from './language_contract_boundary';
import type KernelApi = require('@konoha/kernel');
type Database = KernelApi.SqliteDatabase;

type YamlUtilsMod = typeof import('@konoha/primitives');
type VectorSearchMod = typeof import('@konoha/kernel');

export interface FindSkillOptions {
  limit?: number; agentName?: string; agent_name?: string; compact?: boolean;
  taskId?: string | null; task_id?: string | null; flowHash?: string | null; flow_hash?: string | null;
  language?: string; lang?: string; languageContract?: unknown; taskDir?: string | null; task_dir?: string | null;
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
  score?: number;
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
    rank: typeof r.rank === 'number' ? r.rank : undefined,
    score: typeof r.score === 'number' && Number.isFinite(r.score) ? r.score : undefined
  };
}

const HOME = process.env.HOME || process.env.USERPROFILE || os.homedir();
let yamlUtils: YamlUtilsMod;
try {
  yamlUtils = require('@konoha/primitives') as YamlUtilsMod;
} catch (_) {
  yamlUtils = require(path.join(HOME, '.konoha', 'yaml_utils')) as YamlUtilsMod;
}

interface CachedSkillQuery {
  visibleRows: SkillRow[];
  unsnippetedBaseline: number;
}

const _SKILL_QUERY_CACHE = new Map<string, CachedSkillQuery>();
const MAX_QUERY_CACHE = 150;

export function clearSkillQueryCache(): void {
  _SKILL_QUERY_CACHE.clear();
}

function _canonicalSkillName(name: string): string {
  return String(name || '').replace(/@(?:global-generic|proj-[^/\s]+)/gi, '');
}

function _isProjectScopedRow(row: SkillRow): boolean {
  if (typeof row.tags === 'string' && row.tags.includes('scope:project')) return true;
  if (typeof row.name === 'string' && /@proj-/i.test(row.name)) return true;
  return false;
}

function _isGlobalMirrorRow(row: SkillRow): boolean {
  return typeof row.name === 'string' && /@global-generic/i.test(row.name);
}

function _hydrateMissingRowContent(conn: Database, rows: SkillRow[]): void {
  const missingNames = Array.from(new Set(rows.filter((r) => r.content === undefined && r.name).map((r) => r.name)));
  if (missingNames.length === 0) return;
  try {
    const placeholders = missingNames.map(() => '?').join(',');
    const fetched = conn.prepare(`SELECT name, content FROM skills WHERE name IN (${placeholders})`).all(...missingNames) as Array<{ name?: unknown; content?: unknown }>;
    const contentMap = new Map<string, string>();
    for (const r of fetched) {
      if (typeof r.name === 'string' && typeof r.content === 'string') {
        contentMap.set(r.name, r.content);
      }
    }
    for (const row of rows) {
      if (row.content === undefined && contentMap.has(row.name)) {
        row.content = contentMap.get(row.name);
      }
    }
  } catch (err) {
    swallow(err, 'skills_search:hydrate_content');
  }
}

function _mergeDeduplicatedRows(primary: SkillRow[], secondary: SkillRow[]): SkillRow[] {
  if (secondary.length === 0) return primary;
  const seen = new Set(primary.map((r) => r.name));
  const merged = [...primary];
  for (const row of secondary) { if (!seen.has(row.name)) { seen.add(row.name); merged.push(row); } }
  return merged;
}

function _fetchCandidateSkillRows(conn: Database | null, normKeyword: string, limit: number, altQuery = ''): SkillRow[] {
  if (!conn) return [];
  const querySingle = (q: string): SkillRow[] => {
    const candidateTopK = Math.max(limit * 2, 10);
    let rows: SkillRow[] = [];
    try {
      const vectorSearch = require('@konoha/kernel') as VectorSearchMod;
      if (vectorSearch.isSemanticSearchEnabled()) {
        const semanticResults = vectorSearch.findSkillSemantic(conn, q, candidateTopK, 25) as SkillRow[];
        if (semanticResults && semanticResults.length > 0) rows = semanticResults;
      }
    } catch (e) {
      process.stderr.write(`  [Warning] Semantic search failed: ${(e as Error).message}. Falling back to FTS5.\n`);
    }
    if (!rows || rows.length === 0) {
      try { rows = skillsSearchProject.querySkillsByKeyword(conn, q, 50).map(_toSkillRow); } catch (err) { swallow(err, 'skills_search:fts_fallback'); rows = []; }
    }
    return rows || [];
  };
  const primary = querySingle(normKeyword);
  return altQuery && altQuery !== normKeyword ? _mergeDeduplicatedRows(primary, querySingle(altQuery)) : primary;
}

async function _runHybridSkillSearchWithTimeout(
  conn: Database, normKeyword: string, candidateTopK: number, timeoutMs: number,
  onPendingHybrid?: (promise: Promise<unknown>, isSettled: () => boolean) => void
): Promise<Array<Record<string, unknown>>> {
  const vectorSearch = require('@konoha/kernel') as VectorSearchMod;
  if (!vectorSearch.isSemanticSearchEnabled() || typeof vectorSearch.findSkillHybrid !== 'function') return [];
  let timedOut = false;
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const deadlineMs = Date.now() + timeoutMs;
  const hybridPromise = vectorSearch.findSkillHybrid(conn, normKeyword, { topK: candidateTopK, deadlineMs }).catch((err: unknown) => {
    if (timedOut) {
      process.stderr.write(`  [Warning] Timed-out hybrid search rejected: ${(err as Error).message}\n`);
      return [];
    }
    throw err;
  }).finally(() => { settled = true; });
  if (onPendingHybrid) onPendingHybrid(hybridPromise, () => settled);
  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { timedOut = true; reject(new Error(`Hybrid skill search timed out after ${timeoutMs}ms`)); }, timeoutMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    });
    const hybridResults = await Promise.race([hybridPromise, timeoutPromise]);
    return Array.isArray(hybridResults) ? hybridResults : [];
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function _fetchCandidateSkillRowsAsync(
  conn: Database | null, normKeyword: string, limit: number,
  onPendingHybrid?: (promise: Promise<unknown>, isSettled: () => boolean) => void, altQuery = ''
): Promise<SkillRow[]> {
  if (!conn) return [];
  if (!normKeyword.trim()) return _fetchCandidateSkillRows(conn, normKeyword, limit);

  const candidateTopK = Math.max(limit * 2, 10);
  const timeoutMs = Math.max(500, Number(process.env.KONOHA_FIND_SKILL_TIMEOUT_MS) || 5000);
  try {
    const hybridResults = await _runHybridSkillSearchWithTimeout(conn, altQuery || normKeyword, candidateTopK, timeoutMs, onPendingHybrid);
    if (hybridResults.length > 0) {
      const rows = hybridResults.map(_toSkillRow);
      _hydrateMissingRowContent(conn, rows);
      return rows;
    }
  } catch (e) {
    process.stderr.write(`  [Warning] Hybrid skill search degraded: ${(e as Error).message}. Falling back to FTS5/semantic.\n`);
  }
  return _fetchCandidateSkillRows(conn, normKeyword, limit, altQuery);
}

function _rowMatchTier(row: SkillRow, kwLower: string): number {
  const nameLower = row.name.toLowerCase();
  const canon = _canonicalSkillName(row.name).toLowerCase();
  const skillLower = row.skill_name ? row.skill_name.toLowerCase() : '';
  const kwSlug = kwLower.replace(/\s+/g, '-');
  if (
    nameLower === kwLower ||
    canon === kwLower ||
    canon.endsWith(`/${kwLower}`) ||
    (kwSlug && (nameLower === kwSlug || canon === kwSlug || canon.endsWith(`/${kwSlug}`))) ||
    (row.type === 'skill' && Boolean(skillLower) && (skillLower === kwLower || (kwSlug && skillLower === kwSlug)))
  ) {
    return 0;
  }
  if (
    kwLower.length >= 2 &&
    (nameLower.startsWith(`${kwLower}/`) ||
      canon.startsWith(`${kwLower}/`) ||
      nameLower.startsWith(kwLower) ||
      canon.startsWith(kwLower))
  ) {
    return 1;
  }
  return 2;
}

function _rowSortScore(row: SkillRow): number {
  if (typeof row.score === 'number' && Number.isFinite(row.score)) return row.score;
  if (typeof row.rank === 'number' && Number.isFinite(row.rank)) return -row.rank;
  return 0;
}

function _sortSkillRows(rows: SkillRow[], normKeyword: string): void {
  if (!rows || rows.length <= 1) return;
  const kwLower = normKeyword.toLowerCase();
  rows.sort((a, b) => {
    const tierA = _rowMatchTier(a, kwLower);
    const tierB = _rowMatchTier(b, kwLower);
    if (tierA !== tierB) return tierA - tierB;
    const aCanon = _canonicalSkillName(a.name).toLowerCase();
    const bCanon = _canonicalSkillName(b.name).toLowerCase();
    if (aCanon === bCanon) {
      const aProj = _isProjectScopedRow(a) ? 0 : (_isGlobalMirrorRow(a) ? 2 : 1);
      const bProj = _isProjectScopedRow(b) ? 0 : (_isGlobalMirrorRow(b) ? 2 : 1);
      if (aProj !== bProj) return aProj - bProj;
    }
    const scoreA = _rowSortScore(a);
    const scoreB = _rowSortScore(b);
    if (Math.abs(scoreB - scoreA) >= 0.02) {
      return scoreB - scoreA;
    }
    if (a.type === 'skill' && b.type === 'reference') return -1;
    if (a.type === 'reference' && b.type === 'skill') return 1;
    return scoreB - scoreA;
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
    rank: row.rank,
    score: row.score
  };
}

function _collectVisibleRows(rows: SkillRow[], agentName: string | null, limit: number): SkillRow[] {
  const visible: SkillRow[] = [];
  const seenBaseNames = new Set<string>();
  const seenHashes = new Set<string>();
  for (const row of rows) {
    if (!isSkillRowVisible(row)) continue;
    const baseName = _canonicalSkillName(row.name).toLowerCase();
    const hash = row.content ? contentHash(row.content) : '';
    if (seenBaseNames.has(baseName) || (hash && seenHashes.has(hash))) continue;
    seenBaseNames.add(baseName);
    if (hash) seenHashes.add(hash);

    if (denyIfUnauthorized(row.name, row.tags, agentName)) {
      visible.push(_redactedRow(row));
    } else {
      visible.push(row);
    }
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

function _buildFindSkillResults(visibleRows: SkillRow[], trackingKey: string, compact = false, targetLang: SupportedTaskLanguage = 'en'): Record<string, unknown>[] {
  const servedSet = getServedSkillsSet(trackingKey);
  const results: Record<string, unknown>[] = [];
  process.stderr.write(`  → Found ${visibleRows.length} matching skill/reference entries:\n`);
  for (const row of visibleRows) {
    process.stderr.write(`    - ${row.name} (${row.type}, ${row.byte_size} bytes)\n`);
    if (row.redacted) {
      results.push(compact
        ? {
            id: row.name, name: row.name, type: row.type, score: 1.0, estimated_tokens: 0,
            snippet: '[REDACTED]', loaded: false, redacted: true, code: row.code, requires_lab: true
          }
        : {
            id: row.name, name: row.name, type: row.type, score: 1.0, estimated_tokens: 0,
            snippet: '[REDACTED]', content: '[REDACTED]', loaded: false, truncated: true, hash: null,
            redacted: true, code: row.code, requires_lab: true,
            hint: 'Red skill: only @akatsuki inside akatsuki-lab may retrieve it.'
          });
      continue;
    }
    const shielded = selectBilingualSkillSection(shieldPromptInjection(row.content || ''), targetLang).content;
    const isAlreadyServed = servedSet.has(row.name);
    servedSet.add(row.name);

    const snippet = extractSnippet(shielded, compact ? 80 : 150);
    const estTokens = Math.ceil(Buffer.byteLength(shielded, 'utf8') / 4);
    const score = typeof row.score === 'number' && Number.isFinite(row.score)
      ? Math.round(row.score * 1000) / 1000
      : (row.rank ? Math.round(Math.abs(row.rank) * 100) / 100 : 1.0);
    const hash = contentHash(shielded);

    if (compact) {
      results.push({
        id: row.name, name: row.name, type: row.type, score, estimated_tokens: estTokens,
        snippet: isAlreadyServed ? '[LOADED]' : snippet,
        loaded: isAlreadyServed, hash
      });
    } else {
      results.push({
        id: row.name, name: row.name, type: row.type, score, estimated_tokens: estTokens,
        snippet: isAlreadyServed ? '[LOADED]' : snippet, content: isAlreadyServed ? '[LOADED]' : snippet,
        loaded: isAlreadyServed, truncated: true, hash,
        hint: `Use get_skill('${row.name}') for full content`
      });
    }
  }
  return results;
}

function _resolveActiveWorkspaceKey(): string {
  try {
    const rt = require('@konoha/kernel') as VectorSearchMod;
    if (typeof rt.getWorkspaceRoot === 'function') {
      const ws = rt.getWorkspaceRoot();
      if (ws) return String(ws);
    }
  } catch (err) { swallow(err, 'skills_search:resolve_workspace_root'); }
  return process.env.KONOHA_WORKSPACE || process.env.WORKSPACE_ROOT || process.cwd();
}

interface ParsedFindSkillRequest {
  limit: number; agentName: string | null; compact: boolean; normKeyword: string; searchQuery: string;
  targetLang: SupportedTaskLanguage; trackingKey: string; cacheKey: string; deniedResponse: string | null; cachedResponse: string | null;
}

function _prepareFindSkillRequest(
  mode: 'sync' | 'hybrid',
  keyword: string,
  limitArg: number | FindSkillOptions = 3,
  agentNameArg: string | null = null,
  compactArg = false,
  ...rest: Array<string | null>
): ParsedFindSkillRequest {
  let rawLimit: unknown = 3;
  let agentName = agentNameArg;
  let compact = compactArg;
  let [taskId = null, flowHash = null] = rest;
  const optObj = (typeof limitArg === 'object' && limitArg !== null) ? limitArg : null;
  if (optObj) {
    agentName = optObj.agentName || optObj.agent_name || agentName;
    compact = optObj.compact !== undefined ? optObj.compact : compact;
    taskId = optObj.taskId || optObj.task_id || taskId;
    flowHash = optObj.flowHash || optObj.flow_hash || flowHash;
    rawLimit = optObj.limit !== undefined ? optObj.limit : 3;
  } else {
    rawLimit = limitArg;
  }
  const parsedLimit = Number(rawLimit);
  const limit = Math.min(Math.max(Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.floor(parsedLimit) : 3, 1), 10);
  process.stderr.write(`[mcp konoha] tool_call: find_skill(keyword='${keyword}', limit=${limit}, compact=${compact})\n`);
  try {
    const migrated = skillsSearchProject.autoMigrateProjectSkills();
    if (Array.isArray(migrated) && migrated.length > 0) clearSkillQueryCache();
  } catch (err) { swallow(err, 'skills_search:auto_migrate_find'); }

  const normKeyword = normalizeLegacySkillName(keyword);
  const bilingual = expandBilingualSkillQuery(normKeyword);
  const searchQuery = bilingual.translated_only_query || normKeyword;
  const targetLang = resolveResponseLanguageFromContext({ language: optObj?.language ?? optObj?.lang, languageContract: optObj?.languageContract, taskDir: optObj?.taskDir ?? optObj?.task_dir });
  const trackingKey = flowHash || taskId || 'default_session';
  const activeDbPath = String((db as { DB_PATH?: string }).DB_PATH || '');
  const wsKey = _resolveActiveWorkspaceKey();
  const cacheKey = `${mode}:${activeDbPath}:${wsKey}:${normKeyword}:${targetLang}:${limit}:${agentName || ''}`;

  const keywordDenied = denyIfUnauthorized(normKeyword, null, agentName);
  if (keywordDenied) {
    const deniedResponse = JSON.stringify(keywordDenied);
    logToolCall('find_skill', keyword, deniedResponse, agentName);
    return { limit, agentName, compact, normKeyword, searchQuery, targetLang, trackingKey, cacheKey, deniedResponse, cachedResponse: null };
  }

  const cached = _SKILL_QUERY_CACHE.get(cacheKey);
  if (cached !== undefined) {
    const results = _buildFindSkillResults(cached.visibleRows, trackingKey, compact, targetLang);
    const cachedResponse = JSON.stringify({ found: results.length, query: normKeyword, results });
    logToolCall('find_skill', normKeyword || keyword, cachedResponse, agentName, Math.max(Buffer.byteLength(cachedResponse, 'utf8'), cached.unsnippetedBaseline));
    return { limit, agentName, compact, normKeyword, searchQuery, targetLang, trackingKey, cacheKey, deniedResponse: null, cachedResponse };
  }

  return { limit, agentName, compact, normKeyword, searchQuery, targetLang, trackingKey, cacheKey, deniedResponse: null, cachedResponse: null };
}

function _finalizeFindSkillRows(rows: SkillRow[], req: ParsedFindSkillRequest): string {
  _sortSkillRows(rows, req.normKeyword);
  const visibleRows = _collectVisibleRows(rows, req.agentName, req.limit);
  _appendProjectSkillFallbacks(req.searchQuery, req.limit, req.agentName, visibleRows);
  _appendMirrorFallbacks(req.searchQuery, req.limit, req.agentName, visibleRows);

  if (visibleRows.length === 0) {
    process.stderr.write('  → 0 skills found\n');
    const res = JSON.stringify({ found: 0, query: req.normKeyword, message: `No skills found for '${req.normKeyword}'. Use list_skills to see available skills.` });
    logToolCall('find_skill', req.normKeyword, res, req.agentName);
    return res;
  }

  const unsnippetedBaseline = visibleRows.reduce((acc, r) => acc + (Number(r.byte_size) || 0), 0);
  if (_SKILL_QUERY_CACHE.size >= MAX_QUERY_CACHE) {
    const firstKey = _SKILL_QUERY_CACHE.keys().next().value;
    if (firstKey !== undefined) _SKILL_QUERY_CACHE.delete(firstKey);
  }
  _SKILL_QUERY_CACHE.set(req.cacheKey, { visibleRows, unsnippetedBaseline });

  const results = _buildFindSkillResults(visibleRows, req.trackingKey, req.compact, req.targetLang);
  const res = JSON.stringify({ found: results.length, query: req.normKeyword, results });
  logToolCall('find_skill', req.normKeyword, res, req.agentName, Math.max(Buffer.byteLength(res, 'utf8'), unsnippetedBaseline));
  return res;
}

export function findSkill(
  keyword: string,
  limitArg: number | FindSkillOptions = 3,
  agentNameArg: string | null = null,
  compactArg = false,
  ...rest: Array<string | null>
): string {
  const req = _prepareFindSkillRequest('sync', keyword, limitArg, agentNameArg, compactArg, ...rest);
  if (req.deniedResponse !== null) return req.deniedResponse;
  if (req.cachedResponse !== null) return req.cachedResponse;

  let conn: Database | null = null;
  try { conn = db.acquirePooledConnection(); } catch (err) { swallow(err, 'skills_search:acquire_conn_sync'); conn = null; }
  try {
    const rows = _fetchCandidateSkillRows(conn, req.normKeyword, req.limit, req.searchQuery);
    return _finalizeFindSkillRows(rows, req);
  } finally {
    if (conn) {
      try { conn.close(); } catch (err) { swallow(err, 'skills_search:close_conn_sync'); }
    }
  }
}

export async function findSkillAsync(
  keyword: string, limitArg: number | FindSkillOptions = 3, agentNameArg: string | null = null,
  compactArg = false, ...rest: Array<string | null>
): Promise<string> {
  const req = _prepareFindSkillRequest('hybrid', keyword, limitArg, agentNameArg, compactArg, ...rest);
  if (req.deniedResponse !== null) return req.deniedResponse;
  if (req.cachedResponse !== null) return req.cachedResponse;

  let conn: Database | null = null;
  try { conn = db.acquirePooledConnection(); } catch (err) { swallow(err, 'skills_search:acquire_conn_async'); conn = null; }
  let pendingHybrid: Promise<unknown> | null = null;
  let isHybridSettled: () => boolean = () => true;
  try {
    const rows = await _fetchCandidateSkillRowsAsync(conn, req.normKeyword, req.limit, (p, s) => { pendingHybrid = p; isHybridSettled = s; }, req.searchQuery);
    return _finalizeFindSkillRows(rows, req);
  } finally {
    if (conn) {
      const closeConn = (): void => { try { conn?.close(); } catch (err) { swallow(err, 'skills_search:close_conn_async'); } };
      if (pendingHybrid && !isHybridSettled()) Promise.resolve(pendingHybrid).then(closeConn, closeConn);
      else closeConn();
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
  try {
    const migrated = skillsSearchProject.autoMigrateProjectSkills();
    if (Array.isArray(migrated) && migrated.length > 0) clearSkillQueryCache();
  } catch (err) { swallow(err, 'skills_search:auto_migrate_list'); }

  const explicitFields = Boolean(fields && Array.isArray(fields) && fields.length > 0);
  const effFields = explicitFields ? (fields as string[]) : ['name', 'type', 'size'];

  let conn: Database | null = null;
  try { conn = db.acquirePooledConnection(); } catch (err) { swallow(err, 'skills_search:acquire_conn_list'); conn = null; }
  try {
    let rows: SkillRow[] = [];
    if (conn) {
      try {
        rows = conn.prepare(`
          SELECT name, skill_name, type, tags, byte_size, line_count, file_path
          FROM skills
          ORDER BY skill_name, type DESC, name
        `).all().map(_toSkillRow);
      } catch (err) { swallow(err, 'skills_search:list_query'); rows = []; }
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
      try { conn.close(); } catch (err) { swallow(err, 'skills_search:close_conn_list'); }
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
  } catch (err) { swallow(err, 'skills_search:yaml_agent_skills'); }
  return null;
}

export function getAgentSkills(agentName: string | null | undefined): unknown[] | null {
  if (!agentName) return null;
  let conn: Database | null = null;
  try {
    conn = db.acquirePooledConnection();
    const row = conn.prepare('SELECT skills FROM agents WHERE name = ?').get(agentName);
    if (row && typeof row.skills === 'string' && row.skills) {
      try { return JSON.parse(row.skills) as unknown[]; } catch (err) { swallow(err, 'skills_search:parse_agent_skills'); }
    }
    return _getSkillsFromYaml(agentName);
  } catch (e) {
    process.stderr.write(`[mcp konoha] Error reading agent skills: ${(e as Error).message}\n`);
    return null;
  } finally {
    if (conn) {
      try { conn.close(); } catch (err) { swallow(err, 'skills_search:close_conn_agent_skills'); }
    }
  }
}

export const autoDetectSkills = skillsSearchProject.autoDetectSkills;
export const autoMigrateProjectSkills = skillsSearchProject.autoMigrateProjectSkills;
export const querySkillsByKeyword = skillsSearchProject.querySkillsByKeyword;
