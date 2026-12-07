'use strict';

import fs = require('fs');
import path = require('path');
import os = require('os');
import crypto = require('crypto');
import db = require('../db');
import contextBudget = require('@konoha/kernel');
import runtimeState = require('@konoha/kernel');
import clientDetection = require('./client_detection');
import type SkillAuthzApi = require('@konoha/domain/skill_authorization');
import { loadWorkspacePackage } from '../workspace_pkg';
const skillAuthz = loadWorkspacePackage<typeof SkillAuthzApi>('@konoha/domain/skill_authorization', 'domain');
import type KernelApi = require('@konoha/kernel');
type Database = KernelApi.SqliteDatabase;

type SdlcManagerMod = typeof import('../workflow/kage-reviewer/sdlc_manager');

export type ValidatedSkillPath =
  | { value: string; error: null }
  | { value: null; error: string };

export interface SkillMirrorHit {
  filePath: string;
  type: 'skill' | 'reference';
}

export interface MirrorSkillRow {
  name: string;
  skill_name: string;
  type: 'skill' | 'reference';
  tags: string;
  content: string;
  byte_size: number;
  line_count: number;
  file_path: string;
  rank: number;
}

export interface SkillRowLike {
  name?: string;
  skill_name?: string;
  file_path?: string | null;
  tags?: string;
}

export const USER_AGENTS_YAML = path.join(runtimeState.AGENTS_DIR, 'agents.yaml');
export const MAX_CONTENT_SIZE = 8000;
export const MAX_MULTI_SKILL_TOTAL_BYTES = 4800;
export const OFFENSIVE_SKILL_PREFIXES = skillAuthz.RED_SKILL_PREFIXES;

/**
 * Red (offensive/privileged) classification — single source of truth in
 * src/skill_authorization.ts. Enforcement happens in denyIfUnauthorized().
 */
export function isOffensiveSkill(skillName: unknown, tags: unknown = ''): boolean {
  return skillAuthz.classifySkill(
    typeof skillName === 'string' ? skillName : String(skillName || ''),
    Array.isArray(tags) || typeof tags === 'string' ? tags : ''
  ).red;
}

/**
 * Registered rows are served as registered; only IDE-bundled content stays hidden.
 */
export function isSkillRowVisible(row: SkillRowLike | null | undefined): boolean {
  if (!row) return false;
  const filePath = row.file_path;
  if (!filePath) return true;
  if (runtimeState.isPathVisible(filePath)) return true;
  return !runtimeState.isIdeInstallationDir(filePath);
}

/**
 * Fail-closed authorization gate for red skills.
 */
export function denyIfUnauthorized(
  skillName: unknown,
  tags: unknown,
  agentName: string | null | undefined
): ReturnType<typeof skillAuthz.authorizationDeniedResult> | null {
  const cleanName = typeof skillName === 'string' ? skillName : String(skillName || '');
  const cleanTags = Array.isArray(tags) || typeof tags === 'string' ? tags : '';
  if (!skillAuthz.classifySkill(cleanName, cleanTags).red) return null;
  const result = skillAuthz.authorizeSkillAccess({ skillName: cleanName, tags: cleanTags, agentName: agentName || undefined });
  if (result.authorized) return null;
  return skillAuthz.authorizationDeniedResult(result, cleanName);
}

export function normalizeLegacySkillName<T>(skill: T): T extends string ? string : T {
  if (typeof skill !== 'string') return skill as T extends string ? string : T;
  if (skill === 'deep-code-explorer') return 'genin-skill' as T extends string ? string : T;
  if (skill.startsWith('deep-code-explorer/')) {
    return ('genin-skill/' + skill.substring('deep-code-explorer/'.length)) as T extends string ? string : T;
  }
  return skill as T extends string ? string : T;
}

export function validateSkillPath(rawName: unknown): ValidatedSkillPath {
  if (typeof rawName !== 'string') return { value: null, error: 'skill_name_required' };
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawName);
  } catch {
    return { value: null, error: 'invalid_skill_path' };
  }
  if (!decoded.trim()) return { value: null, error: 'skill_name_required' };
  if (decoded.includes('\\')) return { value: null, error: 'invalid_skill_path' };
  if (decoded.startsWith('/')) return { value: null, error: 'invalid_skill_path' };
  if (/^[A-Za-z]:/.test(decoded)) return { value: null, error: 'invalid_skill_path' };
  const segments = decoded.split('/');
  if (segments.some((seg) => seg === '..' || seg === '.')) return { value: null, error: 'invalid_skill_path' };
  if (decoded.includes('\0')) return { value: null, error: 'invalid_skill_path' };
  return { value: decoded, error: null };
}

export function resolveSkillPathWithinRoot(rawName: unknown, skillsRoot: string | null | undefined): ValidatedSkillPath {
  const checked = validateSkillPath(rawName);
  if (checked.error !== null) return checked;
  if (!skillsRoot) return { value: null, error: 'skills_root_unavailable' };
  const resolvedRoot = path.resolve(skillsRoot);
  const resolved = path.resolve(resolvedRoot, ...checked.value.split('/'));
  if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
    return { value: null, error: 'invalid_skill_path' };
  }
  return { value: resolved, error: null };
}

export function contentHash(content: string | null | undefined): string {
  return crypto.createHash('md5').update(content || '', 'utf8').digest('hex').substring(0, 12);
}

export function levenshtein(a: string, b: string): number {
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const matrix: number[][] = [];
  for (let i = 0; i <= b.length; i++) matrix[i] = [i];
  for (let j = 0; j <= a.length; j++) matrix[0][j] = j;
  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      if (b.charAt(i - 1) === a.charAt(j - 1)) {
        matrix[i][j] = matrix[i - 1][j - 1];
      } else {
        matrix[i][j] = Math.min(matrix[i - 1][j - 1] + 1, matrix[i][j - 1] + 1, matrix[i - 1][j] + 1);
      }
    }
  }
  return matrix[b.length][a.length];
}

export function fuzzyResolveSkill(requested: string, conn: Database, maxDistance = 3): string | null {
  const norm = normalizeLegacySkillName(requested);
  const exact = conn.prepare(`
    SELECT name FROM skills WHERE name = ? OR skill_name = ?
    ORDER BY CASE WHEN name = ? THEN 0 ELSE 1 END LIMIT 1
  `).get(norm, norm, norm);
  if (exact && typeof exact.name === 'string') return exact.name;

  const candidates = conn.prepare(`
    SELECT DISTINCT skill_name FROM skills WHERE skill_name IS NOT NULL AND skill_name != ''
  `).all();

  let bestName: string | null = null;
  let bestDist = maxDistance + 1;
  for (const row of candidates) {
    const candidateName = typeof row.skill_name === 'string' ? row.skill_name : '';
    if (!candidateName) continue;
    const d = levenshtein(norm.toLowerCase(), candidateName.toLowerCase());
    if (d < bestDist) {
      bestDist = d;
      bestName = candidateName;
    }
  }
  return bestName;
}

function _selectHeadMiddleTailSections(
  sections: string[],
  maxSize: number,
  name: string | null
): { text: string; truncated: boolean } | null {
  if (sections.length <= 2) return null;
  const lastIdx = sections.length - 1;
  const midIdx = Math.floor(sections.length / 2);
  const tailSec = `\n## ${sections[lastIdx]}`;
  const tailBytes = Buffer.byteLength(tailSec, 'utf8');
  const midSec = midIdx > 1 && midIdx < lastIdx ? `\n## ${sections[midIdx]}` : '';
  const midBytes = midSec ? Buffer.byteLength(midSec, 'utf8') : 0;
  const noteReserve = 240;

  let accumulated = sections[0] || '';
  let lastHeadIdx = 0;
  let keptCount = 0;
  for (let i = 1; i < lastIdx; i++) {
    const needMid = i < midIdx ? midBytes : 0;
    const candidate = `${accumulated}\n## ${sections[i]}`;
    if (Buffer.byteLength(candidate, 'utf8') + needMid + tailBytes + noteReserve > maxSize) break;
    accumulated = candidate;
    lastHeadIdx = i;
    keptCount++;
  }
  if (keptCount === 0) return null;

  let midIncluded = lastHeadIdx >= midIdx || !midSec;
  if (!midIncluded && Buffer.byteLength(`${accumulated}\n${midSec}${tailSec}`, 'utf8') + noteReserve <= maxSize) {
    accumulated += midSec;
    keptCount++;
    lastHeadIdx = midIdx;
    midIncluded = true;
  }
  if (!midIncluded) return null;

  if (Buffer.byteLength(`${accumulated}${tailSec}`, 'utf8') + noteReserve > maxSize) return null;
  accumulated += tailSec;
  keptCount++;

  const omittedCount = Math.max(0, lastIdx - keptCount);
  const note = omittedCount > 0
    ? `\n\n... [${omittedCount} additional sections omitted (head/middle/tail preserved). Load sub-sections on demand with get_skill("${name || 'skill'}/<section>")]`
    : '';
  return { text: accumulated + note, truncated: true };
}

export function smartTruncate(
  content: string | null | undefined,
  maxSize: number,
  name: string | null = null
): { text: string; truncated: boolean } {
  if (!content) return { text: '', truncated: false };
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes <= maxSize) return { text: content, truncated: false };

  const sections = content.split(/^#{1,3}\s+/m);
  const structured = _selectHeadMiddleTailSections(sections, maxSize, name);
  if (structured) return structured;

  const bounded = contextBudget.sliceBytesPreservingHeadMiddleTail(content, maxSize, { markerLabel: 'Content truncated for token budget' });
  return { text: bounded, truncated: true };
}

export function extractSnippet(content: unknown, maxLen = 150): string {
  if (!content || typeof content !== 'string') return '';
  let text = content.replace(/^---[\s\S]*?---\s*/, '').trim();
  text = text.replace(/```[\s\S]*?```/g, '').replace(/\|[^\n]+\|/g, '');
  text = text.replace(/^#+\s+[^\n]+/gm, '').trim();
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length <= maxLen) return text;
  return text.substring(0, maxLen).trim() + '...';
}

export function extractSectionTitle(sectionText: string): string {
  const firstLine = sectionText.split('\n')[0].trim();
  return firstLine.replace(/^[#\s]+/, '').trim();
}

export function isDisciplineSkillName(skillName: unknown): boolean {
  const lower = String(skillName || '').toLowerCase();
  return lower === 'i-have-adhd' || lower === 'antislop' || lower.startsWith('antislop-');
}

function _extractActionableLines(sectionBody: string, isDiscipline: boolean): string {
  const lines = sectionBody.split(/\r?\n/);
  const kept: string[] = [];
  let inCodeBlock = false;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```')) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock || !trimmed) continue;
    if (/^#{1,4}\s+/.test(trimmed)) {
      kept.push(trimmed);
      continue;
    }
    if (/^(?:[-*]|\d+\.)\s+/.test(trimmed) || /^>\s*\[!(?:IMPORTANT|WARNING|CAUTION|NOTE)\]/.test(trimmed)) {
      kept.push(trimmed.length > 220 ? trimmed.substring(0, 217) + '...' : trimmed);
      continue;
    }
    if (!isDiscipline && kept.length < 6 && !trimmed.startsWith('|')) {
      kept.push(trimmed.length > 200 ? trimmed.substring(0, 197) + '...' : trimmed);
    }
  }
  return kept.join('\n');
}

function _fitPartialSectionLines(compactSec: string, remainingSpace: number): string {
  if (remainingSpace <= 100) return '';
  const lines = compactSec.split('\n');
  let partial = '';
  for (const ln of lines) {
    const nextPart = partial ? `${partial}\n${ln}` : ln;
    if (Buffer.byteLength(nextPart, 'utf8') > remainingSpace - 20) break;
    partial = nextPart;
  }
  return partial;
}

function _extractDigestHeader(content: string, normName: string): { headerLine: string; body: string } {
  const fmMatch = content.match(/^---[\s\S]*?---\s*/);
  if (!fmMatch) return { headerLine: `# ${normName}`, body: content };
  const descMatch = fmMatch[0].match(/description:\s*([^\n]+)/i);
  const desc = descMatch ? descMatch[1].trim().replace(/^['"]|['"]$/g, '').substring(0, 140) : '';
  return {
    headerLine: desc ? `# ${normName} — ${desc}` : `# ${normName}`,
    body: content.slice(fmMatch[0].length)
  };
}

export function compileSkillDigest(
  content: unknown,
  normName: string,
  maxBytes: number
): { text: string; truncated: boolean; remainingSections: string[] } {
  if (!content || typeof content !== 'string') {
    return { text: '', truncated: false, remainingSections: [] };
  }
  if (Buffer.byteLength(content, 'utf8') <= maxBytes) {
    return { text: content, truncated: false, remainingSections: [] };
  }

  const isDiscipline = isDisciplineSkillName(normName);
  const { headerLine, body } = _extractDigestHeader(content, normName);
  const rawSections = body.split(/\n(?=#{1,3}\s)/).filter(Boolean);
  const allTitles = rawSections.map(extractSectionTitle).filter(Boolean);

  let accumulated = headerLine;
  const includedTitles: string[] = [];
  const budgetLimit = Math.max(200, maxBytes - 160);

  for (const sec of rawSections) {
    const title = extractSectionTitle(sec);
    const compactSec = _extractActionableLines(sec, isDiscipline);
    if (!compactSec) continue;
    const candidate = `${accumulated}\n\n${compactSec}`;
    if (Buffer.byteLength(candidate, 'utf8') <= budgetLimit) {
      accumulated = candidate;
      if (title) includedTitles.push(title);
      continue;
    }
    const partial = _fitPartialSectionLines(compactSec, budgetLimit - Buffer.byteLength(accumulated, 'utf8'));
    if (partial) {
      accumulated = `${accumulated}\n\n${partial}`;
      if (title) includedTitles.push(title);
    }
    break;
  }

  const remainingSections = allTitles.filter((t) => !includedTitles.includes(t)).slice(0, 6);
  const pointerNote = remainingSections.length > 0
    ? `\n\n[Digest active. Load section: get_skill("${normName}", { section: "${remainingSections[0]}" })]`
    : `\n\n[Digest active. Full: get_skill("${normName}")]`;

  return { text: accumulated + pointerNote, truncated: true, remainingSections };
}

const SERVED_SKILLS_BY_FLOW = new Map<string, Set<string>>();

export function getServedSkillsSet(keyId: string | null | undefined): Set<string> {
  const key = keyId || 'default_session';
  let existing = SERVED_SKILLS_BY_FLOW.get(key);
  if (!existing) {
    existing = new Set<string>();
    SERVED_SKILLS_BY_FLOW.set(key, existing);
  }
  return existing;
}

export function resolveFlowHashFromTask(flowHash: string | null | undefined, taskId: string | null | undefined): string | null {
  if (flowHash) return flowHash;
  if (!taskId) return null;
  try {
    const sdlcManager = require('../workflow/kage-reviewer/sdlc_manager') as SdlcManagerMod;
    const t = sdlcManager.getTask(taskId);
    if (t && t.evidence) {
      const ev = (typeof t.evidence === 'string' ? JSON.parse(t.evidence) : t.evidence) as { flow_hash?: string };
      if (ev && ev.flow_hash) return ev.flow_hash;
    }
  } catch (_) { /* ignore */ }
  return null;
}

// Workspace project skills are read from disk so unmigrated edits stay authoritative over DB.
const PROJECT_SKILL_SUBDIRS = [
  ['.agents', 'skills'], ['.agents', 'dev-skills'], ['.agent', 'skills'], ['skills'], ['.skills'],
  ['.cursor', 'skills'], ['.gemini', 'skills'], ['.gemini', 'antigravity-cli', 'skills'],
  ['.commandcode', 'skills'], ['.claude', 'skills'], ['.codex', 'skills'],
  ['.omp', 'agent', 'skills'], ['.omp', 'skills'], ['.pi', 'agent', 'skills'], ['.pi', 'skills'],
  ['.config', 'opencode', 'skills'], ['.opencode', 'skills'], ['docs', 'skills']
];

export function getProjectSkillRoots(): string[] {
  const ws = runtimeState.getWorkspaceRoot() || process.env.KONOHA_WORKSPACE || process.env.WORKSPACE_ROOT;
  if (!ws) return [];
  const resolved = path.resolve(ws);
  if (resolved === path.resolve(runtimeState.HOME) || runtimeState.isIdeInstallationDir(resolved)) return [];
  const roots: string[] = [];
  for (const parts of PROJECT_SKILL_SUBDIRS) {
    const dir = path.join(resolved, ...parts);
    if (fs.existsSync(dir) && !roots.includes(dir)) roots.push(dir);
  }
  return roots;
}

export function getMirrorRoots(): string[] {
  const home = process.env.HOME || process.env.USERPROFILE || runtimeState.HOME || os.homedir();
  const candidates = [
    path.resolve(home, '.agents', 'skills'),
    path.resolve(home, '.gemini', 'antigravity-cli', 'skills'),
    path.resolve(home, '.gemini', 'skills'),
    path.resolve(home, '.cursor', 'skills'),
    path.resolve(home, '.claude', 'skills'),
    path.resolve(home, '.commandcode', 'skills'),
    path.resolve(home, '.codex', 'skills'),
    path.resolve(home, '.config', 'opencode', 'skills'),
    path.resolve(home, '.opencode', 'skills'),
    path.resolve(home, '.pi', 'agent', 'skills'),
    path.resolve(home, '.pi', 'skills'),
    path.resolve(home, '.omp', 'agent', 'skills'),
    path.resolve(home, '.omp', 'skills')
  ];
  const roots: string[] = [];
  for (const c of candidates) {
    if (fs.existsSync(c) && !roots.includes(c)) roots.push(c);
  }
  return roots.length > 0 ? roots : [path.resolve(home, '.agents', 'skills')];
}

export function getSkillReadRoots(): string[] {
  const roots: string[] = [];
  for (const c of getProjectSkillRoots()) {
    if (!roots.includes(c)) roots.push(c);
  }
  for (const c of getMirrorRoots()) {
    if (!roots.includes(c)) roots.push(c);
  }
  return roots;
}

function _findSubpathInMirror(root: string, norm: string, resolvedRoot: string): SkillMirrorHit | null {
  const parts = norm.split('/');
  const parentSkill = parts[0];
  const subName = parts.slice(1).join('/');
  const candidatePaths = [
    path.join(root, parentSkill, 'references', `${subName}.md`),
    path.join(root, parentSkill, 'references', subName),
    path.join(root, parentSkill, `${subName}.md`),
    path.join(root, parentSkill, subName, 'SKILL.md'),
    path.join(root, `${norm}.md`),
    path.join(root, norm, 'SKILL.md')
  ];
  for (const cp of candidatePaths) {
    const rel = path.relative(resolvedRoot, path.resolve(cp));
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
    if (fs.existsSync(cp) && fs.statSync(cp).isFile()) return { filePath: cp, type: 'reference' };
  }
  return null;
}

function _findTopLevelInMirror(root: string, norm: string, resolvedRoot: string): SkillMirrorHit | null {
  const candidatePaths = [
    path.join(root, norm, 'SKILL.md'),
    path.join(root, `${norm}.md`),
    path.join(root, norm)
  ];
  for (const cp of candidatePaths) {
    const rel = path.relative(resolvedRoot, path.resolve(cp));
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
    if (fs.existsSync(cp) && fs.statSync(cp).isFile()) return { filePath: cp, type: 'skill' };
  }
  try {
    for (const sub of fs.readdirSync(root, { withFileTypes: true })) {
      if (!sub.isDirectory()) continue;
      const refPath = path.join(root, sub.name, 'references', `${norm}.md`);
      const rel = path.relative(resolvedRoot, path.resolve(refPath));
      if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
      if (fs.existsSync(refPath) && fs.statSync(refPath).isFile()) return { filePath: refPath, type: 'reference' };
    }
  } catch (_) { /* ignore */ }
  return null;
}

export function findInMirror(name: unknown): SkillMirrorHit | null {
  const norm = normalizeLegacySkillName(name);
  if (!norm || typeof norm !== 'string') return null;
  const syntactic = validateSkillPath(norm);
  if (syntactic.error !== null) return null;

  for (const root of getSkillReadRoots()) {
    if (!fs.existsSync(root)) continue;
    const resolvedRoot = path.resolve(root);
    const contained = resolveSkillPathWithinRoot(syntactic.value, resolvedRoot);
    if (contained.error !== null) continue;
    const hit = norm.includes('/')
      ? _findSubpathInMirror(root, norm, resolvedRoot)
      : _findTopLevelInMirror(root, norm, resolvedRoot);
    if (hit) {
      const rel = path.relative(resolvedRoot, path.resolve(hit.filePath));
      if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
      return hit;
    }
  }
  return null;
}

function _searchSingleMirrorEntry(
  entry: fs.Dirent,
  root: string,
  terms: string[],
  seen: Set<string>,
  hits: MirrorSkillRow[]
): void {
  if (!entry.isDirectory()) return;
  const skillName = entry.name;
  const skillMd = path.join(root, skillName, 'SKILL.md');
  if (!fs.existsSync(skillMd)) return;
  const matchName = skillName.toLowerCase();
  const matches = terms.length === 0 || terms.some((t) => matchName.includes(t));
  if (!matches || seen.has(skillName)) return;

  seen.add(skillName);
  try {
    const content = fs.readFileSync(skillMd, 'utf8');
    hits.push({
      name: skillName, skill_name: skillName, type: 'skill', tags: '', content,
      byte_size: Buffer.byteLength(content, 'utf8'), line_count: (content.match(/\n/g) || []).length + 1,
      file_path: skillMd, rank: -0.5
    });
  } catch (_) { /* ignore */ }
}

function _scanSkillRoot(root: string, terms: string[], seen: Set<string>, hits: MirrorSkillRow[], limit: number): boolean {
  if (!fs.existsSync(root)) return false;
  try {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      _searchSingleMirrorEntry(entry, root, terms, seen, hits);
      if (hits.length >= limit) return true;
    }
  } catch (_) { /* unreadable root is not a lookup failure */ }
  return false;
}

export function searchMirrorSkills(
  keyword: unknown,
  limit = 5,
  opts: { allowEmpty?: boolean; exclude?: Iterable<string>; roots?: string[] } = {}
): MirrorSkillRow[] {
  const terms = String(keyword || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0 && !opts.allowEmpty) return [];
  const hits: MirrorSkillRow[] = [];
  const seen = new Set(opts.exclude || []);
  const roots = Array.isArray(opts.roots) ? opts.roots : getSkillReadRoots();

  for (const root of roots) {
    if (_scanSkillRoot(root, terms, seen, hits, limit)) break;
  }
  return hits;
}

const LAST_CALL_TIMES = new Map<string, number>();

function _getFindSkillBaselineBytes(conn: Database, queryStr: unknown): number {
  try {
    const words = String(queryStr || '').replace(/[^\w\s]/g, ' ').trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return 0;
    const lk = '%' + words.join('%') + '%';
    const sumRow = conn.prepare(`
      SELECT COALESCE(SUM(byte_size), 0) as total_matched
      FROM (SELECT byte_size FROM skills WHERE tags LIKE ? OR name LIKE ? OR skill_name LIKE ? LIMIT 5)
    `).get(lk, lk, lk);
    return Number(sumRow?.total_matched || 0) > 0 ? Number(sumRow?.total_matched) : 0;
  } catch (_) {
    return 0;
  }
}

function _extractSkillTarget(queryStr: unknown): string {
  const q = String(queryStr || '');
  if (typeof queryStr === 'string' && queryStr.startsWith('{')) {
    try {
      const parsed = JSON.parse(queryStr) as { name?: string };
      return parsed.name || q;
    } catch (_) {
      return q;
    }
  }
  return q;
}

function _getGetSkillBaselineBytes(conn: Database, queryStr: unknown, returnedBytes: number): number {
  try {
    const skillTarget = _extractSkillTarget(queryStr);
    const sRow = conn.prepare('SELECT byte_size FROM skills WHERE name = ? OR name LIKE ? LIMIT 1').get(skillTarget, `%/${skillTarget}`);
    return sRow?.byte_size ? Number(sRow.byte_size) : returnedBytes;
  } catch (_) {
    return returnedBytes;
  }
}

function _getUseSkillsBaselineBytes(conn: Database, queryStr: unknown, returnedBytes: number): number {
  try {
    const names = String(queryStr || '')
      .split(',')
      .map((s) => normalizeLegacySkillName(s.trim()))
      .filter(Boolean);
    if (names.length === 0) return returnedBytes;
    let totalBytes = 0;
    const stmt = conn.prepare(
      'SELECT COALESCE(NULLIF(byte_size, 0), LENGTH(CAST(content AS BLOB))) AS b FROM skills WHERE name = ? OR skill_name = ? OR name LIKE ? LIMIT 1'
    );
    for (const nm of names) {
      const row = stmt.get(nm, nm, `%/${nm}`);
      if (row && Number(row.b) > 0) totalBytes += Number(row.b);
    }
    return totalBytes > 0 ? Math.max(returnedBytes, totalBytes) : returnedBytes;
  } catch (_) {
    return returnedBytes;
  }
}

function _calculateBaselineBytes(
  conn: Database,
  toolName: string,
  queryStr: unknown,
  returnedBytes: number,
  baselineOverride: number | null | undefined
): number {
  if (baselineOverride !== null && baselineOverride !== undefined && Number(baselineOverride) > 0) {
    return Math.max(returnedBytes, Number(baselineOverride));
  }
  if (toolName === 'use_skills') return _getUseSkillsBaselineBytes(conn, queryStr, returnedBytes);
  if (toolName === 'find_skill') return Math.max(returnedBytes, _getFindSkillBaselineBytes(conn, queryStr));
  if (toolName === 'get_skill') return Math.max(returnedBytes, _getGetSkillBaselineBytes(conn, queryStr, returnedBytes));
  return returnedBytes;
}

export function logToolCall(
  toolName: string,
  queryStr: unknown,
  returnedContent: string | null | undefined,
  agentName: string | null = null,
  baselineOverride: number | null = null
): void {
  let conn: Database | null = null;
  try {
    conn = db.acquirePooledConnection(null, false);
    const returnedBytes = Buffer.byteLength(returnedContent || '', 'utf8');
    const currentTime = Date.now() / 1000;
    const agentKey = (agentName || 'direct').toLowerCase();
    LAST_CALL_TIMES.set(agentKey, currentTime);

    const baselineBytes = _calculateBaselineBytes(conn, toolName, queryStr, returnedBytes, baselineOverride);
    const bytesSaved = Math.max(baselineBytes - returnedBytes, 0);
    const tokensSaved = Math.floor(bytesSaved / 4);
    const mcpCtxClient = typeof runtimeState.getMcpContext === 'function' ? runtimeState.getMcpContext()?.client : undefined;
    const runtimeClient = typeof runtimeState.getActiveClient === 'function' ? runtimeState.getActiveClient() : undefined;
    const explicitRuntime = runtimeClient && runtimeClient !== 'unattributed' && runtimeClient !== 'unknown' ? runtimeClient : '';
    const clientName = mcpCtxClient || explicitRuntime || clientDetection.detectActiveClient() || 'unattributed';
    let safeQuery = String(queryStr || '');
    const { redactSecrets } = require('@konoha/primitives') as typeof import('@konoha/primitives');
    safeQuery = redactSecrets(safeQuery);

    const liveActivity = require('@konoha/kernel') as typeof import('@konoha/kernel');
    let candidateAgent = agentName;
    if (!candidateAgent || liveActivity.isUnattributedAgent(candidateAgent)) {
      const detectActiveAgent = (clientDetection as { detectActiveAgent?: () => string | null }).detectActiveAgent;
      const detected = typeof detectActiveAgent === 'function' ? detectActiveAgent() : null;
      if (detected) candidateAgent = detected;
    }
    const resolvedAgent = liveActivity.resolveAttributedAgent(candidateAgent, toolName, safeQuery, 'sannin');

    conn.prepare(`
      INSERT INTO tool_calls (tool, query, returned_bytes, total_library_bytes, bytes_saved, tokens_saved, agent, client)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(toolName, safeQuery, returnedBytes, baselineBytes, bytesSaved, tokensSaved, resolvedAgent, clientName);
  } catch (_) {
    // Fail silently on logging errors
  } finally {
    if (conn) {
      try { conn.close(); } catch (_) { /* intentional fallback */ }
    }
  }
}
