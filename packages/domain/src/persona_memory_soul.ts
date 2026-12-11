'use strict';

import fs = require('fs');
import path = require('path');
import os = require('os');
import type { SqliteDatabase as Database } from '@konoha/kernel';
import { resolveDomainRepoRoot } from './repo_root.js';
import { loadKernel } from './workspace_bridge.js';
import {
  SOUL_ARCHETYPE_SEED,
  SOUL_SCHEMA_VERSION,
  SOUL_MIGRATION_ID,
  ensureSoulArchetypesColumns,
  seedSoulArchetypes
} from './soul_seeds.js';

const { dbFacade, slicePreservingHeadMiddleTail } = loadKernel();

const SOUL_RENDER_MAX_WORDS = 120;

export interface SoulMemoryItem {
  memory_type?: string;
  content?: string;
  session_id?: string | null;
  project_hash?: string | null;
  verification_status?: string;
  confidence?: number;
  provenance?: { verification_status?: string; confidence?: number; source_ref?: string };
}

export interface SoulProjectProfile {
  project_name?: string;
  project_path?: string;
  framework?: string;
  styling?: string;
  package_manager?: string;
  context_summary?: string;
}

export interface SoulArchetype {
  name?: string;
  role?: string;
  voice?: string;
  calling?: string;
  antislop_skills?: string[];
  adhd_shaping?: string;
  fundamentals?: string[];
  perception?: string[];
  reasoning?: string[];
  output_contract?: string;
  done_when?: string[];
  refuses?: string[];
  soul_version?: number;
  source?: string;
}

export interface SoulTenet {
  name: string;
  summary: string;
}

export interface ParsedSoul {
  title: string;
  will_of_fire: string;
  universal_adhd_standard: string;
  universal_ste100_standard: string;
  tenets: SoulTenet[];
  archetypes: Record<string, SoulArchetype>;
  raw_markdown: string;
  path?: string | null;
  source_path?: string | null;
  archetype?: SoulArchetype;
  behavior_directive?: string;
  source?: string;
}

/**
 * Mitigate LLM "Lost-in-the-Middle" attention decay for ranked memory lists:
 * places the top-ranked items at the primacy (start) and recency (end) positions
 * (`[0, 2, 4, ..., 3, 1]`) when >= 3 items are rendered. Leaves 1-2 item lists untouched.
 */
function orderForZeroLostInTheMiddle<T>(items: readonly T[]): T[] {
  if (items.length <= 2) return [...items];
  const head: T[] = [];
  const tail: T[] = [];
  items.forEach((item, idx) => {
    if (idx % 2 === 0) head.push(item);
    else tail.unshift(item);
  });
  return [...head, ...tail];
}

function _verificationBadge(m: SoulMemoryItem): string {
  const status = String(m.verification_status || m.provenance?.verification_status || 'confirmed').toLowerCase().trim();
  if (status === 'inferred') return ' [INFERRED]';
  if (status === 'unverified') return ' [UNVERIFIED]';
  return '';
}

function _isDisputedMemory(m: SoulMemoryItem): boolean {
  const status = String(m.verification_status || m.provenance?.verification_status || 'confirmed').toLowerCase().trim();
  return status === 'disputed';
}

function _clipMemoryPreservingTail(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return slicePreservingHeadMiddleTail(trimmed, maxChars, { markerLabel: 'trimmed' });
}

function formatMemoriesForPrompt(memories: SoulMemoryItem[] | null | undefined, maxItems = 2): string {
  if (!memories || !memories.length) return '';
  const safe = memories.filter((m) => m && !_isDisputedMemory(m) && (m.content || '').trim());
  if (!safe.length) return '';
  const ordered = orderForZeroLostInTheMiddle(safe.slice(0, maxItems));
  const lines = ['### Agent Persona Memory & Learned Rules:'];
  for (const m of ordered) {
    const mtype = (m.memory_type || 'rule').toUpperCase();
    const shortC = _clipMemoryPreservingTail(m.content || '', 120);
    const scopeBadge = m.session_id ? ' [SESSION]' : (m.project_hash ? ' [PROJECT]' : '');
    const verifBadge = _verificationBadge(m);
    lines.push(`- [${mtype}${scopeBadge}${verifBadge}] ${shortC}`);
  }
  return lines.join('\n') + '\n\n';
}

function formatProjectContextForPrompt(
  projectProfile: SoulProjectProfile | null | undefined,
  memories: SoulMemoryItem[] | null = null,
  maxMemories = 2,
  compact = false
): string {
  if (!projectProfile && (!memories || !memories.length)) return '';

  const header = compact ? '### 🏢 Persistent Project Context (Compact):' : '### 🏢 Persistent Project Context & Invariants:';
  const lines = [header];

  if (projectProfile) {
    const name = projectProfile.project_name || 'Project';
    const pPath = projectProfile.project_path || '';
    const fw = projectProfile.framework && projectProfile.framework !== 'Unknown' ? projectProfile.framework : 'Not detected';
    const styling = projectProfile.styling && projectProfile.styling !== 'Standard CSS' ? projectProfile.styling : 'Not detected';
    const pm = projectProfile.package_manager || 'pnpm';
    const summary = (projectProfile.context_summary || '').trim();

    if (compact) {
      lines.push(`- **Stack**: \`${name}\` (${fw} • ${styling} • ${pm})`);
      if (summary) {
        const shortS = _clipMemoryPreservingTail(summary, 100);
        lines.push(`- **Invariants**: ${shortS}`);
      }
    } else {
      lines.push(`- **Stack**: ${name} (\`${pPath}\`) | Framework: \`${fw}\` | Styling: \`${styling}\` | PM: \`${pm}\``);
      if (summary) {
        const shortS = _clipMemoryPreservingTail(summary, 120);
        lines.push(`- **Invariants**: ${shortS}`);
      }
    }
  }

  if (memories && memories.length) {
    const seen = new Set<string>();
    const uniqueMems: SoulMemoryItem[] = [];
    for (const m of memories) {
      if (!m || _isDisputedMemory(m)) continue;
      const c = (m.content || '').trim();
      if (c && !seen.has(c)) {
        seen.add(c);
        uniqueMems.push(m);
      }
    }
    const maxItems = compact ? 1 : maxMemories;
    const ordered = orderForZeroLostInTheMiddle(uniqueMems.slice(0, maxItems));
    for (const m of ordered) {
      const mtype = (m.memory_type || 'rule').toUpperCase();
      const maxChar = compact ? 80 : 100;
      const shortC = _clipMemoryPreservingTail(m.content || '', maxChar);
      const verifBadge = _verificationBadge(m);
      lines.push(`- [${mtype}${verifBadge}] ${shortC}`);
    }
  }

  return lines.join('\n') + '\n\n';
}

function resolveSoulPath(projectPath: string | null = null): string | null {
  const repoRoot = resolveDomainRepoRoot();
  const candidates: string[] = [];
  if (projectPath) {
    candidates.push(path.join(path.resolve(projectPath), '.agents', 'SOUL.md'));
    candidates.push(path.join(path.resolve(projectPath), 'SOUL.md'));
  }
  candidates.push(path.join(__dirname, 'templates', 'SOUL.md'));
  candidates.push(path.join(repoRoot, 'src', 'templates', 'SOUL.md'));
  candidates.push(path.join(repoRoot, 'dist', 'templates', 'SOUL.md'));
  candidates.push(path.resolve(__dirname, '..', '..', '..', 'src', 'templates', 'SOUL.md'));
  candidates.push(path.resolve(__dirname, '..', '..', '..', 'dist', 'templates', 'SOUL.md'));
  candidates.push(path.join(repoRoot, '.agents', 'SOUL.md'));
  candidates.push(path.join(__dirname, '..', 'src', 'templates', 'SOUL.md'));
  candidates.push(path.join(__dirname, '..', '.agents', 'SOUL.md'));
  candidates.push(path.join(os.homedir(), '.agents', 'SOUL.md'));

  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function _pruneSkillListJson(raw: string | undefined, removed: readonly string[]): string | null {
  if (!raw || removed.length === 0) return null;
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed) || !parsed.some((skill) => removed.includes(String(skill)))) return null;
  return JSON.stringify(parsed.filter((skill) => !removed.includes(String(skill))));
}

const PRUNED_AGENT_SKILLS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['yamanaka', ['antislop-code']],
  ['akatsuki', ['antislop-code', 'antislop-human']]
];

function _pruneRemovedYamanakaSkills(conn: Database): void {
  try {
    const agentsTable = conn.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'agents'").get() as { present?: number } | undefined;
    for (const [agentName, removed] of PRUNED_AGENT_SKILLS) {
      const soulRow = conn.prepare('SELECT antislop_skills FROM soul_archetypes WHERE agent_name = ?').get(agentName) as { antislop_skills?: string } | undefined;
      const prunedSoul = _pruneSkillListJson(soulRow?.antislop_skills, removed);
      if (prunedSoul) {
        conn.prepare("UPDATE soul_archetypes SET antislop_skills = ?, updated_at = datetime('now') WHERE agent_name = ?").run(prunedSoul, agentName);
      }
      if (!agentsTable?.present) continue;
      const agentRow = conn.prepare('SELECT skills FROM agents WHERE name = ?').get(agentName) as { skills?: string } | undefined;
      const prunedAgent = _pruneSkillListJson(agentRow?.skills, removed);
      if (prunedAgent) {
        conn.prepare('UPDATE agents SET skills = ? WHERE name = ?').run(prunedAgent, agentName);
      }
    }
  } catch (_) { /* best-effort migration on read-only or unseeded connections */ }
}

function _parseJsonStringList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean);
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch (_) {
    return [];
  }
}

function _needsSoulMigration(conn: Database): boolean {
  const countRow = conn.prepare('SELECT COUNT(*) AS c FROM soul_archetypes').get() as { c?: number } | undefined;
  if (!countRow || !countRow.c) return true;
  const staleRow = conn.prepare(
    "SELECT COUNT(*) AS c FROM soul_archetypes WHERE soul_version < ? OR fundamentals = '[]' OR output_contract = ''"
  ).get(SOUL_SCHEMA_VERSION) as { c?: number } | undefined;
  return Boolean(staleRow && staleRow.c && staleRow.c > 0);
}

function _ensureSoulTableSeeded(conn: Database): void {
  try {
    (dbFacade.ensureSchema || dbFacade.setupSchema)(conn);
  } catch (_) { /* table may already exist */ }
  try {
    ensureSoulArchetypesColumns(conn);
    if (_needsSoulMigration(conn)) {
      seedSoulArchetypes(conn);
    }
    _pruneRemovedYamanakaSkills(conn);
  } catch (_) { /* seeding best-effort; query below decides fallback */ }
}

function _parseSoulRow(row: Record<string, unknown> | undefined): SoulArchetype | null {
  if (!row) return null;
  const soulVersion = Number(row.soul_version || 1);
  return {
    name: String(row.name || ''),
    role: String(row.role || ''),
    voice: String(row.voice || ''),
    calling: String(row.calling || ''),
    antislop_skills: _parseJsonStringList(row.antislop_skills),
    adhd_shaping: String(row.adhd_shaping || ''),
    fundamentals: _parseJsonStringList(row.fundamentals),
    perception: _parseJsonStringList(row.perception),
    reasoning: _parseJsonStringList(row.reasoning),
    output_contract: String(row.output_contract || ''),
    done_when: _parseJsonStringList(row.done_when),
    refuses: _parseJsonStringList(row.refuses),
    soul_version: Number.isFinite(soulVersion) ? soulVersion : 1,
    source: 'sqlite'
  };
}

function _resolveArchetypeFromDb(agentName: string): SoulArchetype | null {
  // SQLite-first soul resolution: ensure schema + seed exist so a fresh
  // database still serves souls from SQLite without caller setup.
  try {
    const conn = dbFacade.getDb();
    try {
      _ensureSoulTableSeeded(conn);
      const row = conn.prepare(
        'SELECT name, role, voice, calling, antislop_skills, adhd_shaping, fundamentals, perception, reasoning, output_contract, done_when, refuses, soul_version FROM soul_archetypes WHERE agent_name = ?'
      ).get(agentName);
      return _parseSoulRow(row);
    } finally {
      try { conn.close(); } catch (_) { /* best-effort */ }
    }
  } catch (_) {
    return null;
  }
}

const UNIVERSAL_ADHD_STANDARD =
  'i-have-adhd (Lead with next runnable action, restate Step X of Y, cap visible lists to 5, concrete time estimates, end with one next step)';

const UNIVERSAL_STE100_STANDARD =
  'ASD-STE100 (One word = one meaning; active voice; <=20-word steps, <=25-word statements; cite verified tool output or mark unverified; keep code, paths, commands, and quotes verbatim)';

const UNIVERSAL_TENETS: SoulTenet[] = [
  {
    name: 'Factual Rigor & ASD-STE100 Language',
    summary: 'Never lie. Use ASD-STE100 (active voice, <=25w, one word = one meaning); claim success only with verified tool evidence or mark unverified.'
  },
  {
    name: 'Silent Depth & Compact ADHD Pacing',
    summary: 'Zero monologue leaks. Enforce i-have-adhd: lead with next runnable action, number single-action steps (Step X of Y), cap lists to 5, end with one step.'
  },
  { name: 'Sanctity of Existing Architecture', summary: 'Protect working code. Never modify unrequested logic.' },
  { name: 'Anti-Slop as a Moral Duty', summary: 'Reject generic AI boilerplate, robotic pleasantries, and visual clichés.' },
  { name: 'Tactical Token Hygiene', summary: 'Zero wasted movement. Bounded file reading and symbol search.' }
];

function _buildFallbackArchetypes(): Record<string, SoulArchetype> {
  const map: Record<string, SoulArchetype> = {};
  for (const seed of SOUL_ARCHETYPE_SEED) {
    map[seed.agent_name] = {
      name: seed.name,
      role: seed.role,
      voice: seed.voice,
      calling: seed.calling,
      antislop_skills: [...seed.antislop_skills],
      adhd_shaping: seed.adhd_shaping,
      fundamentals: [...seed.fundamentals],
      perception: [...seed.perception],
      reasoning: [...seed.reasoning],
      output_contract: seed.output_contract,
      done_when: [...seed.done_when],
      refuses: [...seed.refuses],
      soul_version: SOUL_SCHEMA_VERSION
    };
  }
  return map;
}

function parseSoulMarkdown(rawMarkdown = ''): ParsedSoul {
  return {
    title: "The Soul of Konoha: Ninja's Soul",
    will_of_fire: "Where tree leaves dance, one shall find flames. The fire's shadow will illuminate the village, and once again, tree leaves shall bud anew.",
    universal_adhd_standard: UNIVERSAL_ADHD_STANDARD,
    universal_ste100_standard: UNIVERSAL_STE100_STANDARD,
    tenets: UNIVERSAL_TENETS,
    archetypes: _buildFallbackArchetypes(),
    raw_markdown: rawMarkdown || ''
  };
}

function _countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function _capLineWords(line: string, maxWords: number): string {
  const words = line.trim().split(/\s+/);
  if (words.length <= maxWords) return line;
  return words.slice(0, maxWords).join(' ');
}

function _enforceWordCap(lines: string[], maxWords: number): string {
  const out = [...lines];
  while (_countWords(out.join('\n')) > maxWords) {
    let trimmedAny = false;
    // Trim from the bottom structured lines first so header + STE100 + ADHD stay intact.
    for (let i = out.length - 1; i >= 3; i--) {
      const idx = out[i].indexOf(': ');
      if (idx === -1) continue;
      const prefix = out[i].slice(0, idx + 2);
      const body = out[i].slice(idx + 2);
      const sep = body.includes('; ') ? '; ' : (body.includes(' -> ') ? ' -> ' : ' ');
      const parts = body.split(sep);
      if (parts.length > 2) {
        parts.pop();
        out[i] = prefix + parts.join(sep);
        trimmedAny = true;
        if (_countWords(out.join('\n')) <= maxWords) break;
      }
    }
    if (!trimmedAny) {
      const last = out.length - 1;
      const excess = _countWords(out.join('\n')) - maxWords;
      const lastWords = _countWords(out[last]);
      if (lastWords > excess + 2) {
        out[last] = _capLineWords(out[last], lastWords - excess);
      } else {
        break;
      }
    }
  }
  return out.join('\n');
}

function formatSoulBehavior(archInput: SoulArchetype | string | null | undefined, universalAdhd?: string | null): string {
  if (!archInput) return '';
  let arch: SoulArchetype;
  if (typeof archInput === 'string') {
    const soul = getSoul({ agentName: archInput, projectPath: typeof universalAdhd === 'string' ? universalAdhd : null });
    if ('behavior_directive' in soul && soul.behavior_directive) return soul.behavior_directive;
    arch = ('archetype' in soul && soul.archetype) ? soul.archetype : {};
  } else {
    arch = archInput;
  }
  const adhd = arch.adhd_shaping || (typeof universalAdhd === 'string' ? universalAdhd : null) || 'Lead with next runnable action, Step X of Y, cap lists to 5, end with one step.';
  const lines = [
    `### 忍 Soul: ${arch.name || 'Shinobi'} (${arch.role || 'Ninja'})`,
    '- ASD-STE100 (Soul-Bound): Active voice, <=25w, cite verified output or mark unverified; code/paths/quotes verbatim.',
    `- ADHD Shaping (Soul-Bound): ${adhd}`
  ];
  if (arch.fundamentals && arch.fundamentals.length > 0) {
    lines.push(`- Fundamentals: ${arch.fundamentals.join('; ')}`);
  }
  if (arch.perception && arch.perception.length > 0) {
    lines.push(`- Perception: ${arch.perception.join('; ')}`);
  }
  if (arch.reasoning && arch.reasoning.length > 0) {
    lines.push(`- Reasoning: ${arch.reasoning.join(' -> ')}`);
  }
  if (arch.output_contract) {
    lines.push(`- Output: ${arch.output_contract}`);
  }
  if (arch.done_when && arch.done_when.length > 0) {
    lines.push(`- Done When: ${arch.done_when.join('; ')}`);
  }
  if (arch.refuses && arch.refuses.length > 0) {
    lines.push(`- Refuses: ${arch.refuses.join('; ')}`);
  }
  if (lines.length === 3 && arch.calling) {
    lines.push(`- Calling: ${arch.calling}`);
  }
  return _enforceWordCap(lines, SOUL_RENDER_MAX_WORDS);
}

export interface GetSoulOptions {
  projectPath?: string | null;
  project_path?: string | null;
  agentName?: string | null;
  agent_name?: string | null;
  raw?: boolean;
  raw_markdown?: boolean;
}

function getSoul(options: GetSoulOptions = {}): ParsedSoul | { path: string | null; raw_markdown: string } {
  const projectPath = options.projectPath || options.project_path || null;
  const agentName = (options.agentName || options.agent_name || '').toLowerCase().trim();
  const rawOnly = Boolean(options.raw || options.raw_markdown);
  const normAgent = agentName ? agentName.replace(/_/g, '-') : '';

  if (agentName && !rawOnly) {
    const dbArch = _resolveArchetypeFromDb(agentName) || _resolveArchetypeFromDb(normAgent);
    if (dbArch) {
      return {
        title: "The Soul of Konoha: Ninja's Soul",
        will_of_fire: "Where tree leaves dance, one shall find flames. The fire's shadow will illuminate the village, and once again, tree leaves shall bud anew.",
        universal_adhd_standard: UNIVERSAL_ADHD_STANDARD,
        universal_ste100_standard: UNIVERSAL_STE100_STANDARD,
        tenets: UNIVERSAL_TENETS,
        archetypes: {},
        raw_markdown: '',
        archetype: dbArch,
        behavior_directive: formatSoulBehavior(dbArch, UNIVERSAL_ADHD_STANDARD),
        path: null,
        source_path: null,
        source: 'sqlite'
      };
    }
  }

  const soulPath = resolveSoulPath(projectPath);
  let raw = '';
  if (soulPath && fs.existsSync(soulPath)) {
    try {
      raw = fs.readFileSync(soulPath, 'utf8');
    } catch (_) { /* fallback */ }
  }

  if (rawOnly) {
    return { path: soulPath, raw_markdown: raw };
  }

  const parsed = parseSoulMarkdown(raw);
  parsed.path = soulPath;
  parsed.source_path = soulPath;

  if (agentName) {
    if (parsed.archetypes[agentName] || parsed.archetypes[normAgent]) {
      const arch = parsed.archetypes[agentName] || parsed.archetypes[normAgent];
      process.stderr.write(`  ⚠️ [soul] '${agentName}' not found in soul_archetypes table. Retrieved from Markdown fallback: ${soulPath}\n`);
      return {
        title: parsed.title,
        will_of_fire: parsed.will_of_fire,
        universal_adhd_standard: parsed.universal_adhd_standard,
        universal_ste100_standard: parsed.universal_ste100_standard,
        tenets: parsed.tenets,
        archetypes: parsed.archetypes,
        raw_markdown: parsed.raw_markdown,
        archetype: { ...arch, source: 'markdown_fallback' },
        behavior_directive: formatSoulBehavior(arch, parsed.universal_adhd_standard),
        path: soulPath,
        source_path: soulPath,
        source: 'markdown_fallback'
      };
    }
  }

  return parsed;
}

export {
  SOUL_SCHEMA_VERSION,
  SOUL_MIGRATION_ID,
  SOUL_RENDER_MAX_WORDS,
  UNIVERSAL_ADHD_STANDARD,
  UNIVERSAL_STE100_STANDARD,
  orderForZeroLostInTheMiddle,
  formatMemoriesForPrompt,
  formatProjectContextForPrompt,
  resolveSoulPath,
  parseSoulMarkdown,
  formatSoulBehavior,
  getSoul
};
