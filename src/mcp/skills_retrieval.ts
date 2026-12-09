'use strict';

import * as fs from 'fs';
import * as path from 'path';
import db = require('../db');
import type MigrateHelpersApi = require('@konoha/domain/migrate_helpers');
import { loadWorkspacePackage } from '../workspace_pkg';
const { shieldPromptInjection } = loadWorkspacePackage<typeof MigrateHelpersApi>('@konoha/domain/migrate_helpers', 'domain');
import {
  MAX_CONTENT_SIZE,
  MAX_MULTI_SKILL_TOTAL_BYTES,
  normalizeLegacySkillName,
  validateSkillPath,
  contentHash,
  smartTruncate,
  compileSkillDigest,
  isDisciplineSkillName,
  extractSectionTitle,
  getServedSkillsSet,
  resolveFlowHashFromTask,
  findInMirror,
  logToolCall,
  isSkillRowVisible,
  denyIfUnauthorized
} from './skills_common';
import { autoMigrateProjectSkills, querySkillsByKeyword } from './skills_search';
import { swallow } from '@konoha/kernel';
import type KernelApi = require('@konoha/kernel');
type Database = KernelApi.SqliteDatabase;

type AgentContractMod = typeof import('../agent_contract');
type RuntimeStateMod = typeof import('@konoha/kernel');
type ClientDetectionMod = typeof import('./client_detection');
type PersonaMemoryMod = typeof import('@konoha/domain').personaMemory;
type SdlcManagerMod = typeof import('../workflow/kage-reviewer/sdlc_manager');

export interface SkillRetrievalOptions {
  agentName?: string;
  agent_name?: string;
  tokenBudget?: number | string;
  token_budget?: number | string;
  section?: string;
  full?: boolean;
  forceFull?: boolean;
  taskId?: string | null;
  task_id?: string | null;
  sessionId?: string | null;
  session_id?: string | null;
  flowHash?: string | null;
  flow_hash?: string | null;
}

interface RetrievalRow {
  name: string;
  skill_name?: string;
  type: string;
  tags?: string;
  content?: string;
  byte_size?: number;
  line_count?: number;
  file_path?: string;
  source_provenance?: string;
}

interface LoadedSkillEntry {
  name?: string;
  type?: string;
  status?: string;
  error?: string;
  source: string;
  content?: string;
  skillType?: string;
  warning?: string | null;
  code?: string;
  requires_lab?: boolean;
  deduplicated?: boolean;
  byte_size?: number;
  line_count?: number;
  truncated?: boolean;
  hash?: string;
  remaining_sections?: string[];
}


function _toRetrievalRow(r: Record<string, unknown>): RetrievalRow {
  return {
    name: String(r.name || ''),
    skill_name: typeof r.skill_name === 'string' ? r.skill_name : undefined,
    type: String(r.type || 'skill'),
    tags: typeof r.tags === 'string' ? r.tags : undefined,
    content: typeof r.content === 'string' ? r.content : undefined,
    byte_size: typeof r.byte_size === 'number' ? r.byte_size : undefined,
    line_count: typeof r.line_count === 'number' ? r.line_count : undefined,
    file_path: typeof r.file_path === 'string' ? r.file_path : undefined
  };
}

function denyResolvedRow(row: RetrievalRow | null | undefined, agentName: string | null): ReturnType<typeof denyIfUnauthorized> {
  if (!row) return null;
  const candidates = [row.skill_name, row.name].filter((n): n is string => typeof n === 'string' && Boolean(n.trim()));
  for (const candidate of candidates) {
    const denied = denyIfUnauthorized(candidate, row.tags, agentName);
    if (denied) return denied;
  }
  return null;
}

function _sliceSectionContent(
  rawSections: string[],
  requestedSection: string,
  normName: string
): { finalContent: string; remainingSections: string[]; matched: boolean } {
  const reqLower = requestedSection.toLowerCase().replace(/^#+/, '').trim();
  const foundIdx = rawSections.findIndex((s) => extractSectionTitle(s).toLowerCase().includes(reqLower));
  if (foundIdx !== -1) {
    return {
      finalContent: rawSections[foundIdx],
      remainingSections: rawSections.filter((_, idx) => idx !== foundIdx).map(extractSectionTitle).filter(Boolean).slice(0, 10),
      matched: true
    };
  }
  const available = rawSections.map(extractSectionTitle).filter(Boolean).slice(0, 10);
  return {
    finalContent: `[Section '${requestedSection}' not found in '${normName}'. Available sections: ${available.join(', ') || '(none)'}.]`,
    remainingSections: available,
    matched: false
  };
}

function _sectionHasBodyInKept(keptText: string, title: string): boolean {
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = keptText.match(new RegExp(`^#{1,3}\\s+${escaped}\\s*$`, 'm'));
  if (!match || match.index === undefined) return false;
  const after = keptText.slice(match.index + match[0].length);
  for (const rawLine of after.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^#{1,3}\s+/.test(trimmed) || trimmed.startsWith('...[')) return false;
    return true;
  }
  return false;
}

function _extractOmittedSections(shielded: string, keptText: string): string[] {
  const keptTitles = new Set((keptText.match(/^#{1,3}\s.+$/gm) || []).map((h) => h.replace(/^#+\s*/, '').trim()));
  const allTitles = shielded.split(/\n(?=##\s)/).slice(1).map(extractSectionTitle).filter(Boolean);
  const completelyMissing = allTitles.filter((t) => !keptTitles.has(t.trim()));
  if (completelyMissing.length > 0) return completelyMissing.slice(0, 10);
  return allTitles.filter((t) => !_sectionHasBodyInKept(keptText, t.trim())).slice(0, 10);
}

export function truncateSkillContent(
  content: string,
  normName: string,
  tokenBudget: number,
  requestedSection: string | null
): { finalContent: string; truncated: boolean; remainingSections: string[]; hash: string } {
  const shielded = shieldPromptInjection(content);
  let finalContent = shielded;
  let truncated = false;
  let remainingSections: string[] = [];
  const isContract = normName === 'konoha/contract' || normName === 'contract';
  const maxBytes = tokenBudget > 0
    ? Math.min(tokenBudget * 4, MAX_CONTENT_SIZE)
    : (isContract ? 12000 : MAX_CONTENT_SIZE);

  if (requestedSection) {
    const rawSections = shielded.split(/\n(?=#{1,3}\s)/);
    const sliced = _sliceSectionContent(rawSections, requestedSection, normName);
    finalContent = sliced.finalContent;
    remainingSections = sliced.remainingSections;
    truncated = !sliced.matched || remainingSections.length > 0;
    if (Buffer.byteLength(finalContent, 'utf8') > maxBytes) {
      const truncRes = smartTruncate(finalContent, maxBytes, normName);
      finalContent = truncRes.text;
      truncated = true;
    } else if (sliced.matched && truncated) {
      finalContent += `\n\n[+${remainingSections.length} remaining sections: ${remainingSections.map((s) => '#' + s).join(', ')}. Pass section parameter to read each.]`;
    }
  } else if (tokenBudget > 0) {
    const digestSource = shielded.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
    const digest = smartTruncate(digestSource, maxBytes, normName);
    finalContent = digest.text;
    truncated = digest.truncated;
    if (truncated) remainingSections = _extractOmittedSections(shielded, finalContent);
  } else if (Buffer.byteLength(finalContent, 'utf8') > maxBytes && !isContract) {
    const truncRes = smartTruncate(finalContent, maxBytes, normName);
    finalContent = truncRes.text;
    truncated = truncRes.truncated;
    if (truncated) remainingSections = _extractOmittedSections(shielded, finalContent);
  }

  return { finalContent, truncated, remainingSections, hash: contentHash(shielded) };
}

function resolveContractRow(normName: string): RetrievalRow | null {
  if (normName !== 'konoha/contract' && normName !== 'contract') return null;
  try {
    const { getClientContract } = require('../agent_contract') as AgentContractMod;
    const { getActiveClient } = require('@konoha/kernel') as RuntimeStateMod;
    const { detectActiveClient } = require('./client_detection') as ClientDetectionMod;
    const cl = getActiveClient() || detectActiveClient() || 'generic';
    const contractContent = getClientContract(cl);
    return {
      name: 'konoha/contract', skill_name: 'konoha', type: 'reference',
      tags: 'contract,runtime,orchestration', content: contractContent,
      byte_size: Buffer.byteLength(contractContent, 'utf8'),
      line_count: (contractContent.match(/\n/g) || []).length + 1,
      file_path: path.resolve(__dirname, '../agent_contract.js'),
      source_provenance: 'runtime_contract'
    };
  } catch (_) {
    return null;
  }
}

function loadSkillFromMirrorFallback(normName: string): RetrievalRow | null {
  const mirrorHit = findInMirror(normName);
  if (!mirrorHit) return null;
  try {
    const mirrorContent = fs.readFileSync(mirrorHit.filePath, 'utf8');
    process.stderr.write(`  ⚠️ [get_skill] '${normName}' not found in SQLite database. Retrieved from mirror fallback: ${mirrorHit.filePath}\n`);
    return {
      name: normName, skill_name: normName.split('/')[0], type: mirrorHit.type, tags: '',
      content: mirrorContent, byte_size: Buffer.byteLength(mirrorContent, 'utf8'),
      line_count: (mirrorContent.match(/\n/g) || []).length + 1, file_path: mirrorHit.filePath,
      source_provenance: 'mirror_fallback'
    };
  } catch (readErr) {
    process.stderr.write(`  [Warning] Failed to read mirror skill '${normName}': ${(readErr as Error).message}\n`);
    return null;
  }
}

function _selectVisibleSkillCandidate(candidates: RetrievalRow[]): RetrievalRow | null {
  let fallbackGlobal: RetrievalRow | null = null;
  for (const cand of candidates) {
    if (!isSkillRowVisible(cand)) continue;
    if (cand.tags && cand.tags.includes('scope:project')) {
      cand.source_provenance = 'sqlite_fts5';
      return cand;
    }
    if (!fallbackGlobal) fallbackGlobal = cand;
  }
  if (fallbackGlobal) {
    fallbackGlobal.source_provenance = 'sqlite_fts5';
    return fallbackGlobal;
  }
  return null;
}

function resolveSkillRow(conn: Database | null, normName: string): RetrievalRow | null {
  const contractRow = resolveContractRow(normName);
  if (contractRow) return contractRow;

  if (conn) {
    try {
      const escapedName = normName.replace(/[\\%_]/g, '\\$&');
      const candidates = conn.prepare(
        "SELECT name, skill_name, type, tags, content, byte_size, line_count, file_path FROM skills WHERE name = ? OR skill_name = ? OR name LIKE ? ESCAPE '\\' ORDER BY CASE WHEN name = ? THEN 0 WHEN type = 'skill' THEN 1 ELSE 2 END"
      ).all(normName, normName, `%/${escapedName}`, normName).map(_toRetrievalRow);
      const selected = _selectVisibleSkillCandidate(candidates);
      if (selected) return selected;
    } catch (_) {
      // Database query failed -> fall through to mirror fallback
    }
  }
  return loadSkillFromMirrorFallback(normName);
}

function _safeCloseDb(conn: Database | null): void {
  if (!conn) return;
  try { conn.close(); } catch (_) { /* best-effort */ }
}

function _recordSkillFlow(
  effFlowHash: string | null,
  skillName: string,
  taskId: string | null,
  sessionId: string | null,
  agentName: string | null = null
): void {
  if (!effFlowHash) return;
  try {
    const personaMemory = require('@konoha/domain').personaMemory as PersonaMemoryMod;
    personaMemory.recordFlowSkill(effFlowHash, skillName, taskId, sessionId, null, undefined, agentName);
  } catch (_) { /* ignore */ }
}

export function getSkill(
  name: string,
  agentNameArg: string | SkillRetrievalOptions | null = null,
  optionsArg: SkillRetrievalOptions | number = {}
): string {
  let agentName: string | null = typeof agentNameArg === 'string' ? agentNameArg : null;
  let options: SkillRetrievalOptions = typeof optionsArg === 'number' ? {} : optionsArg;
  if (typeof agentNameArg === 'object' && agentNameArg !== null) {
    options = agentNameArg;
    agentName = options.agentName || options.agent_name || null;
  }
  process.stderr.write(`[mcp konoha] tool_call: get_skill(name='${name}')\n`);
  try { autoMigrateProjectSkills(); } catch (_) { /* ignore */ }

  const normName = normalizeLegacySkillName(name);
  if (normName) {
    const pathCheck = validateSkillPath(normName);
    if (pathCheck.error !== null) {
      const res = JSON.stringify({ error: pathCheck.error, message: `Skill reference '${name}' is not a valid skill path.` });
      logToolCall('get_skill', name, res, agentName);
      return res;
    }
  }

  const denied = denyIfUnauthorized(normName, null, agentName);
  if (denied) {
    process.stderr.write(`  [Authorization] Denied: Skill '${normName}' requires @akatsuki agent authorization.\n`);
    const res = JSON.stringify(denied);
    logToolCall('get_skill', normName, res, agentName);
    return res;
  }

  const rawBudget = typeof optionsArg === 'number' ? optionsArg : (options.tokenBudget || options.token_budget || 0);
  const tokenBudget = rawBudget ? parseInt(String(rawBudget), 10) : 0;
  const requestedSection = options.section ? String(options.section).trim() : null;
  const taskId = options.taskId || options.task_id || null;
  const sessionId = options.sessionId || options.session_id || null;
  const flowHash = options.flowHash || options.flow_hash || null;

  const trackingKey = flowHash || taskId || sessionId || 'default_session';

  let conn: Database | null = null;
  try { conn = db.acquirePooledConnection(); } catch (err) { swallow(err, 'skills_retrieval:acquire_pool'); conn = null; }
  try {
    const row = resolveSkillRow(conn, normName);
    if (!row || !isSkillRowVisible(row)) {
      process.stderr.write(`  → Skill '${normName}' NOT found or access restricted\n`);
      const res = JSON.stringify({ error: `Skill '${normName}' not found. Use list_skills or find_skill to discover available skills.` });
      logToolCall('get_skill', normName, res, agentName);
      return res;
    }

    const resolvedDenied = denyResolvedRow(row, agentName);
    if (resolvedDenied) {
      process.stderr.write(`  [Authorization] Denied after resolution: '${normName}' is red.\n`);
      const res = JSON.stringify(resolvedDenied);
      logToolCall('get_skill', normName, res, agentName);
      return res;
    }

    getServedSkillsSet(trackingKey).add(normName);

    process.stderr.write(`  → Retrieved ${row.name} (${row.byte_size} bytes)\n`);
    const { finalContent, truncated, remainingSections, hash } = truncateSkillContent(row.content || '', normName, tokenBudget, requestedSection);

    const effFlowHash = resolveFlowHashFromTask(flowHash, taskId);
    _recordSkillFlow(effFlowHash, normName, taskId, sessionId, agentName);

    const payload: Record<string, unknown> = {
      name: row.name, type: row.type, content: finalContent,
      byte_size: Buffer.byteLength(finalContent, 'utf8'),
      line_count: (finalContent.match(/\n/g) || []).length + 1,
      truncated, hash,
      source: row.source_provenance || 'unknown'
    };
    if (effFlowHash) payload.flow_hash = effFlowHash;
    if (remainingSections.length > 0) payload.remaining_sections = remainingSections;

    const res = JSON.stringify(payload);
    logToolCall('get_skill', normName, res, agentName, Math.max(Buffer.byteLength(res, 'utf8'), Number(row.byte_size) || 0));
    return res;
  } finally {
    _safeCloseDb(conn);
  }
}

function _parseSkillNames(skillsInput: unknown): string[] {
  let normalizedInput: unknown = skillsInput;
  if (typeof normalizedInput === 'object' && normalizedInput !== null && !Array.isArray(normalizedInput)) {
    const obj = normalizedInput as { skills?: unknown; name?: unknown; skill?: unknown; names?: unknown };
    normalizedInput = obj.skills || obj.name || obj.skill || obj.names;
  }
  if (Array.isArray(normalizedInput)) {
    return normalizedInput.map((s) => String(s).trim()).filter(Boolean);
  }
  if (typeof normalizedInput === 'string') {
    return normalizedInput.includes(',')
      ? normalizedInput.split(',').map((s) => s.trim()).filter(Boolean)
      : [normalizedInput.trim()].filter(Boolean);
  }
  return [];
}

function _loadSingleSkill(conn: Database | null, normName: string, agentName: string | null, allWarnings: string[]): LoadedSkillEntry {
  const denied = denyIfUnauthorized(normName, null, agentName);
  if (denied) return { status: 'denied', ...denied, source: 'none' };

  const row = resolveSkillRow(conn, normName);
  if (row && isSkillRowVisible(row) && row.content) {
    const resolvedDenied = denyResolvedRow(row, agentName);
    if (resolvedDenied) return { status: 'denied', ...resolvedDenied, source: 'none' };
    process.stderr.write(`  → [use_skills] Retrieved '${normName}' (${row.source_provenance || 'sqlite_fts5'}, ${row.byte_size || row.content.length} bytes)\n`);
    return { content: row.content, skillType: row.type || 'skill', source: row.source_provenance || 'sqlite_fts5', warning: null };
  }

  const notFound = `Skill '${normName}' not found in database or mirror skills.`;
  allWarnings.push(notFound);
  return { status: 'not_found', error: notFound, source: 'none' };
}

function _recordFlowSkillsAndEvidence(
  effFlowHash: string | null,
  taskId: string | null,
  sessionId: string | null,
  loadedSkills: LoadedSkillEntry[],
  agentName: string | null = null
): void {
  if (!effFlowHash) return;
  const personaMemory = require('@konoha/domain').personaMemory as PersonaMemoryMod;
  for (const ls of loadedSkills) {
    if (ls.status === 'loaded' && ls.name) {
      try { personaMemory.recordFlowSkill(effFlowHash, ls.name, taskId, sessionId, null, undefined, agentName); } catch (_) { /* ignore */ }
    }
  }
  if (!taskId) return;
  try {
    const sdlcManager = require('../workflow/kage-reviewer/sdlc_manager') as SdlcManagerMod;
    const t = sdlcManager.getTask(taskId);
    if (t?.evidence) {
      const ev = (typeof t.evidence === 'string' ? JSON.parse(t.evidence) : t.evidence) as { active_skills?: unknown[] };
      const active = Array.isArray(ev.active_skills) ? [...ev.active_skills] : [];
      for (const ls of loadedSkills) {
        if (ls.status === 'loaded' && ls.name && !active.includes(ls.name)) active.push(ls.name);
      }
      ev.active_skills = active;
      sdlcManager.updateTask(taskId, { evidence: ev });
    }
  } catch (_) { /* ignore */ }
}

function _computeMultiSkillBudgets(skillNames: string[], totalBudgetBytes = MAX_MULTI_SKILL_TOTAL_BYTES, hasExplicitBudget = false): number[] {
  const count = skillNames.length;
  if (count <= 1) return skillNames.map(() => (hasExplicitBudget ? Math.min(totalBudgetBytes, MAX_CONTENT_SIZE) : MAX_CONTENT_SIZE));
  if (hasExplicitBudget) {
    const perSkill = Math.min(MAX_CONTENT_SIZE, Math.max(200, Math.floor(totalBudgetBytes / count)));
    return skillNames.map(() => perSkill);
  }
  const overheadReserve = count * 360;
  const usableBytes = Math.max(1200, totalBudgetBytes - overheadReserve);
  const flags = skillNames.map((s) => isDisciplineSkillName(normalizeLegacySkillName(s)));
  const disciplineCount = flags.filter(Boolean).length;
  const domainCount = Math.max(0, count - disciplineCount);

  if (domainCount > 0 && disciplineCount > 0) {
    const perDiscipline = Math.min(240, Math.max(180, Math.floor((usableBytes * 0.34) / disciplineCount)));
    const remainingForDomain = Math.max(800, usableBytes - (perDiscipline * disciplineCount));
    const perDomain = Math.min(1250, Math.max(650, Math.floor(remainingForDomain / domainCount)));
    return flags.map((isDisc) => (isDisc ? perDiscipline : perDomain));
  }
  const evenBudget = Math.max(300, Math.floor(usableBytes / count));
  return skillNames.map(() => evenBudget);
}

function _buildDeduplicatedSkillItem(normName: string, loaded: LoadedSkillEntry, rawContent: string): LoadedSkillEntry {
  const shielded = shieldPromptInjection(rawContent || '');
  const rawSections = shielded.split(/\n(?=#{1,3}\s)/).filter(Boolean);
  const sectionTitles = rawSections.map(extractSectionTitle).filter(Boolean).slice(0, 8);
  const badgeText = `[Active in current session: '${normName}' rules are already bound and enforced. Call get_skill("${normName}", { section: "${sectionTitles[0] || 'Overview'}" }) if a specific section is needed.]`;
  return {
    name: normName,
    type: loaded.skillType || 'skill',
    status: 'loaded',
    deduplicated: true,
    source: loaded.source,
    content: badgeText,
    byte_size: Buffer.byteLength(badgeText, 'utf8'),
    line_count: 1,
    truncated: true,
    hash: contentHash(shielded),
    remaining_sections: sectionTitles
  };
}

export function useSkills(
  skillsInput: unknown,
  agentNameArg: string | SkillRetrievalOptions | null = null,
  optionsArg: SkillRetrievalOptions = {}
): string {
  let agentName: string | null = typeof agentNameArg === 'string' ? agentNameArg : null;
  let options: SkillRetrievalOptions = optionsArg;
  if (typeof agentNameArg === 'object' && agentNameArg !== null) {
    options = agentNameArg;
    agentName = options.agentName || options.agent_name || null;
  }
  process.stderr.write(`[mcp konoha] tool_call: use_skills(skills=${JSON.stringify(skillsInput)})\n`);
  try { autoMigrateProjectSkills(); } catch (_) { /* ignore */ }

  const skillNames = _parseSkillNames(skillsInput);
  if (skillNames.length === 0) {
    const errRes = JSON.stringify({ error: 'Missing required argument: skills (skill name or array of skill names).' });
    logToolCall('use_skills', '', errRes, agentName);
    return errRes;
  }

  const rawBudget = options.tokenBudget || options.token_budget || 0;
  const tokenBudget = rawBudget ? parseInt(String(rawBudget), 10) : 0;
  const requestedSection = options.section ? String(options.section).trim() : null;
  const forceFull = options.full === true || options.forceFull === true;
  const taskId = options.taskId || options.task_id || null;
  const sessionId = options.sessionId || options.session_id || null;
  const flowHash = options.flowHash || options.flow_hash || null;

  const hasExplicitSessionKey = Boolean(flowHash || taskId || sessionId || agentName);
  const trackingKey = flowHash || taskId || sessionId || (agentName ? `agent_${agentName}` : 'default_session');
  const servedSet = getServedSkillsSet(trackingKey);

  const hasExplicitBudget = Number.isFinite(tokenBudget) && tokenBudget > 0;
  const totalBudgetBytes = hasExplicitBudget
    ? Math.min(tokenBudget * 4, MAX_CONTENT_SIZE * Math.max(1, skillNames.length))
    : MAX_MULTI_SKILL_TOTAL_BYTES;
  const perSkillBudgets = _computeMultiSkillBudgets(skillNames, totalBudgetBytes, hasExplicitBudget);

  const loadedSkills: LoadedSkillEntry[] = [];
  const allWarnings: string[] = [];
  let totalRawBaselineBytes = 0;
  let conn: Database | null = null;
  try { conn = db.acquirePooledConnection(); } catch (err) { allWarnings.push(`Database connection failed: ${(err as Error).message}. Falling back to mirror skills.`); }

  try {
    for (let idx = 0; idx < skillNames.length; idx++) {
      const normName = normalizeLegacySkillName(skillNames[idx]);
      const alreadyServed = hasExplicitSessionKey && !forceFull && !requestedSection && servedSet.has(normName);

      const loaded = _loadSingleSkill(conn, normName, agentName, allWarnings);
      if (!loaded.content) {
        loadedSkills.push({ name: normName, status: loaded.status || 'not_found', error: loaded.error, source: loaded.source || 'none' });
        continue;
      }

      totalRawBaselineBytes += Buffer.byteLength(loaded.content, 'utf8');
      servedSet.add(normName);

      if (alreadyServed) {
        loadedSkills.push(_buildDeduplicatedSkillItem(normName, loaded, loaded.content));
        continue;
      }

      let finalContent: string;
      let truncated: boolean;
      let remainingSections: string[];
      let hash: string;

      if (forceFull && !requestedSection && !hasExplicitBudget) {
        finalContent = shieldPromptInjection(loaded.content);
        truncated = false;
        remainingSections = [];
        hash = contentHash(finalContent);
      } else if (skillNames.length > 1 && !forceFull && !requestedSection) {
        const shielded = shieldPromptInjection(loaded.content);
        const digest = compileSkillDigest(shielded, normName, perSkillBudgets[idx]);
        finalContent = digest.text;
        truncated = digest.truncated;
        remainingSections = digest.remainingSections;
        hash = contentHash(shielded);
      } else {
        const trunc = truncateSkillContent(loaded.content, normName, hasExplicitBudget ? Math.floor(perSkillBudgets[idx] / 4) : tokenBudget, requestedSection);
        finalContent = trunc.finalContent;
        truncated = trunc.truncated;
        remainingSections = trunc.remainingSections;
        hash = trunc.hash;
      }

      const item: LoadedSkillEntry = {
        name: normName, type: loaded.skillType, status: 'loaded', source: loaded.source,
        content: finalContent, byte_size: Buffer.byteLength(finalContent, 'utf8'),
        line_count: (finalContent.match(/\n/g) || []).length + 1, truncated, hash
      };
      if (loaded.warning) item.warning = loaded.warning;
      if (remainingSections.length > 0) item.remaining_sections = remainingSections;
      loadedSkills.push(item);
    }
  } finally {
    _safeCloseDb(conn);
  }

  const effFlowHash = resolveFlowHashFromTask(flowHash, taskId);
  _recordFlowSkillsAndEvidence(effFlowHash, taskId, sessionId, loadedSkills, agentName);

  const resPayload: Record<string, unknown> = (skillNames.length === 1 && loadedSkills.length === 1)
    ? { ...loadedSkills[0], skills: loadedSkills, warnings: allWarnings }
    : { status: loadedSkills.some((s) => s.status === 'loaded') ? 'success' : 'failed', skills: loadedSkills, warnings: allWarnings };
  if (effFlowHash) resPayload.flow_hash = effFlowHash;

  const resStr = JSON.stringify(resPayload);
  logToolCall('use_skills', skillNames.join(','), resStr, agentName, totalRawBaselineBytes > 0 ? totalRawBaselineBytes : null);
  return resStr;
}

function _extractHeadingsAndSummary(lines: string[]): { headings: string[]; summary: string } {
  const headings: string[] = [];
  let summary = '';
  for (const line of lines) {
    const stripped = line.trim();
    if (stripped.startsWith('#')) {
      const h = stripped.replace(/^#+/, '').trim();
      if (h && h.length > 2) {
        const level = stripped.length - stripped.replace(/^#+/, '').length;
        headings.push(`${'  '.repeat(Math.max(0, level - 1))}- ${h}`);
      }
    } else if (!summary && stripped && !stripped.startsWith('```') && !stripped.startsWith('|') && !stripped.startsWith('-')) {
      summary = stripped.substring(0, 200);
    }
  }
  return { headings: headings.slice(0, 15), summary };
}

export function optimizeReport(keyword: string | null = null, agentName: string | null = null): string {
  process.stderr.write(`[mcp konoha] tool_call: optimize_report(keyword='${keyword}')\n`);
  if (keyword) {
    const keyDenied = denyIfUnauthorized(keyword, null, agentName);
    if (keyDenied) {
      const res = JSON.stringify(keyDenied);
      logToolCall('optimize_report', keyword, res, agentName);
      return res;
    }
  }
  let conn: Database | null = null;
  try { conn = db.acquirePooledConnection(); } catch (err) { swallow(err, 'skills_retrieval:acquire_pool'); conn = null; }
  if (!conn) {
    const res = JSON.stringify({ found: 0, query: keyword || '(all)', reports: [] });
    logToolCall('optimize_report', keyword || '', res, agentName);
    return res;
  }
  try {
    const rows = (keyword ? querySkillsByKeyword(conn, keyword, 10) : conn.prepare(
      'SELECT name, skill_name, type, tags, content, byte_size, line_count, file_path, 0 AS rank FROM skills ORDER BY skill_name, type DESC LIMIT 20'
    ).all()).map(_toRetrievalRow);

    const visibleRows = rows.filter((r) => isSkillRowVisible(r));
    const reports: Record<string, unknown>[] = [];

    for (const row of visibleRows) {
      const denied = denyResolvedRow(row, agentName);
      if (denied) {
        reports.push({ name: row.name, type: row.type, byte_size: 0, estimated_tokens: 0, headings: [], summary: '[REDACTED]', redacted: true, code: denied.code, requires_lab: true });
        continue;
      }
      const content = shieldPromptInjection(row.content || '');
      const { headings, summary } = _extractHeadingsAndSummary(content.split(/\r?\n/));
      const byteSize = Buffer.byteLength(content, 'utf8');
      reports.push({ name: row.name, type: row.type, byte_size: byteSize, estimated_tokens: Math.floor(byteSize / 4), headings, summary, hash: contentHash(content) });
    }

    const res = JSON.stringify({ found: reports.length, query: keyword || '(all)', reports });
    logToolCall('optimize_report', keyword || '', res, agentName);
    return res;
  } finally {
    _safeCloseDb(conn);
  }
}

const AUTOLOAD_SKILL_STOPWORDS = new Set(
  'with from this that have make into then more some when will also about your using need want only after before first last each every both between under over task build create setup update test help work code'.split(' ')
);
const YAMANAKA_MEDIA_SKILL_RE = /^(?:yamanaka-skill|threlte-|anime-|motion-production|cinema|rigging|live2d|blender)/i;
const EXPLICIT_3D_ANIME_PROMPT_RE = /\b(?:three\.?js|threejs|webgl|threlte|blender|gltf|glb|3d\s+(?:model|scene|asset|mesh|avatar|mascot|world|island|render)|anime|cel[- ]?shad(?:ing|er)|shader|glsl|mascot|sakuga|rigging|live2d|sprite\s+rig|cinema(?:tic)?\s+(?:camera|film|render|video)|video\s+production|animation\s+film)\b/i;
const HOST_META_SKILL_RE = /^(?:openbot-|openbot_|antigravity-cli-isolated-home$|conversations$|run-workflow$|swarm_)/i;
const EXPLICIT_HOST_META_PROMPT_RE = /\b(?:openbot|swarm(?:_monitor|_pane)?|antigravity[- ]cli|run[-_ ]workflow|antigravity\s+conversations)\b/i;

export function selectAutoloadSkills(
  prompt: string | null | undefined,
  conn: Pick<Database, 'prepare'>,
  maxMatches = 3,
  agentName?: string | null
): string[] {
  if (!prompt || !prompt.trim()) return [];
  const lowerPrompt = prompt.toLowerCase();
  const tokens = lowerPrompt.replace(/[^a-z0-9_-]/g, ' ').split(/\s+/).filter((t) => t.length > 3 && !AUTOLOAD_SKILL_STOPWORDS.has(t));
  if (tokens.length === 0) return [];
  const normAgent = String(agentName || '').trim().toLowerCase().replace(/^mcp_/, '');
  const allowMediaSkills = normAgent === 'yamanaka' || EXPLICIT_3D_ANIME_PROMPT_RE.test(prompt);
  const allowHostMeta = EXPLICIT_HOST_META_PROMPT_RE.test(prompt);
  const rows = conn.prepare("SELECT skill_name, content FROM skills WHERE type = 'skill'").all() as Array<{ skill_name: string; content?: string }>;
  const scored: Array<{ score: number; name: string }> = [];
  for (const row of rows) {
    const nameLower = row.skill_name.toLowerCase();
    if (nameLower.startsWith('antislop') || nameLower === 'i-have-adhd') continue;
    if (!allowMediaSkills && YAMANAKA_MEDIA_SKILL_RE.test(nameLower)) continue;
    if (HOST_META_SKILL_RE.test(nameLower) && !allowHostMeta && (nameLower === 'conversations' || !lowerPrompt.includes(nameLower))) continue;
    const haystack = `${nameLower} ${(row.content || '').substring(0, 300)}`.toLowerCase();
    const score = tokens.reduce((s, t) => s + (nameLower.includes(t) ? 5 : (haystack.includes(t) ? 1 : 0)), 0);
    if (score > 0) scored.push({ score, name: row.skill_name });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, maxMatches).map((x) => x.name);
}
