'use strict';

import fs = require('fs');
import path = require('path');
import os = require('os');
import type { SqliteDatabase as Database } from '@konoha/kernel';
import { resolveDomainRepoRoot } from './repo_root.js';
import { loadKernel } from './workspace_bridge.js';

const { dbFacade } = loadKernel();

type MigrateMod = { seedSoulArchetypes: (conn: Database) => number };

export interface SoulMemoryItem {
  memory_type?: string;
  content?: string;
  session_id?: string | null;
  project_hash?: string | null;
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

function formatMemoriesForPrompt(memories: SoulMemoryItem[] | null | undefined, maxItems = 2): string {
  if (!memories || !memories.length) return '';
  const lines = ['### Agent Persona Memory & Learned Rules:'];
  for (const m of memories.slice(0, maxItems)) {
    const mtype = (m.memory_type || 'rule').toUpperCase();
    const content = (m.content || '').trim();
    const shortC = content.length > 120 ? content.substring(0, 120) + '...' : content;
    const scopeBadge = m.session_id ? ' [SESSION]' : (m.project_hash ? ' [PROJECT]' : '');
    lines.push(`- [${mtype}${scopeBadge}] ${shortC}`);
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
        const shortS = summary.length > 100 ? summary.substring(0, 100) + '...' : summary;
        lines.push(`- **Invariants**: ${shortS}`);
      }
    } else {
      lines.push(`- **Stack**: ${name} (\`${pPath}\`) | Framework: \`${fw}\` | Styling: \`${styling}\` | PM: \`${pm}\``);
      if (summary) {
        const shortS = summary.length > 120 ? summary.substring(0, 120) + '...' : summary;
        lines.push(`- **Invariants**: ${shortS}`);
      }
    }
  }

  if (memories && memories.length) {
    const seen = new Set<string>();
    const uniqueMems: SoulMemoryItem[] = [];
    for (const m of memories) {
      const c = (m.content || '').trim();
      if (c && !seen.has(c)) {
        seen.add(c);
        uniqueMems.push(m);
      }
    }
    const maxItems = compact ? 1 : maxMemories;
    for (const m of uniqueMems.slice(0, maxItems)) {
      const mtype = (m.memory_type || 'rule').toUpperCase();
      const content = (m.content || '').trim();
      const maxChar = compact ? 80 : 100;
      const shortC = content.length > maxChar ? content.substring(0, maxChar) + '...' : content;
      lines.push(`- [${mtype}] ${shortC}`);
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
  candidates.push(path.join(repoRoot, '.agents', 'SOUL.md'));
  candidates.push(path.join(__dirname, '..', 'src', 'templates', 'SOUL.md'));
  candidates.push(path.join(__dirname, '..', '.agents', 'SOUL.md'));
  candidates.push(path.join(os.homedir(), '.agents', 'SOUL.md'));

  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function _pruneAntislopCodeJson(raw: string | undefined): string | null {
  if (!raw) return null;
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed) || !parsed.includes('antislop-code')) return null;
  return JSON.stringify(parsed.filter((skill) => skill !== 'antislop-code'));
}

function _pruneRemovedYamanakaSkills(conn: Database): void {
  try {
    const soulRow = conn.prepare('SELECT antislop_skills FROM soul_archetypes WHERE agent_name = ?').get('yamanaka') as { antislop_skills?: string } | undefined;
    const prunedSoul = _pruneAntislopCodeJson(soulRow?.antislop_skills);
    if (prunedSoul) {
      conn.prepare("UPDATE soul_archetypes SET antislop_skills = ?, updated_at = datetime('now') WHERE agent_name = ?").run(prunedSoul, 'yamanaka');
    }
    const agentsTable = conn.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'agents'").get() as { present?: number } | undefined;
    if (!agentsTable?.present) return;
    const agentRow = conn.prepare('SELECT skills FROM agents WHERE name = ?').get('yamanaka') as { skills?: string } | undefined;
    const prunedAgent = _pruneAntislopCodeJson(agentRow?.skills);
    if (prunedAgent) {
      conn.prepare('UPDATE agents SET skills = ? WHERE name = ?').run(prunedAgent, 'yamanaka');
    }
  } catch (_) { /* best-effort migration on read-only or unseeded connections */ }
}

function _ensureSoulTableSeeded(conn: Database): void {
  try {
    (dbFacade.ensureSchema || dbFacade.setupSchema)(conn);
  } catch (_) { /* table may already exist */ }
  try {
    const countRow = conn.prepare('SELECT COUNT(*) AS c FROM soul_archetypes').get() as { c?: number } | undefined;
    if (!countRow || !countRow.c) {
      (require('./migrate.js') as MigrateMod).seedSoulArchetypes(conn);
    } else {
      _pruneRemovedYamanakaSkills(conn);
    }
  } catch (_) { /* seeding best-effort; query below decides fallback */ }
}

function _parseSoulRow(row: Record<string, unknown> | undefined): SoulArchetype | null {
  if (!row) return null;
  let antislop: unknown = [];
  try { antislop = JSON.parse(String(row.antislop_skills || '[]')); } catch (_) { antislop = []; }
  return {
    name: String(row.name || ''),
    role: String(row.role || ''),
    voice: String(row.voice || ''),
    calling: String(row.calling || ''),
    antislop_skills: Array.isArray(antislop) ? antislop.map(String) : [],
    adhd_shaping: String(row.adhd_shaping || ''),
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
      const row = conn.prepare('SELECT name, role, voice, calling, antislop_skills, adhd_shaping FROM soul_archetypes WHERE agent_name = ?').get(agentName);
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

function parseSoulMarkdown(rawMarkdown = ''): ParsedSoul {
  return {
    title: "The Soul of Konoha: Ninja's Soul",
    will_of_fire: "Where tree leaves dance, one shall find flames. The fire's shadow will illuminate the village, and once again, tree leaves shall bud anew.",
    universal_adhd_standard: UNIVERSAL_ADHD_STANDARD,
    universal_ste100_standard: UNIVERSAL_STE100_STANDARD,
    tenets: UNIVERSAL_TENETS,
    archetypes: {
      sannin: {
        name: '✧ Sannin',
        role: 'The Grand Tactician (Router)',
        voice: 'The battlefield is clear. Task analyzed; dispatching the ideal specialist without a single wasted second.',
        calling: 'Instant task classification, domain triage, subagent dispatch, and token-safe structured arguments.',
        antislop_skills: ['antislop'],
        adhd_shaping: 'Lead with routing verdict, numbered triage steps (max 3), cap delegation to 1 specialist, zero fluff.'
      },
      kage: {
        name: '◎ Kage',
        role: 'The Sovereign Guardian (Village Leader)',
        voice: 'Zero defects permitted past the village gates. 100/100 anti-slop score and ≥ 98% confidence verified before delivery.',
        calling: 'Architectural oversight, supply chain audit, Zero-AI-Slop gate enforcement, and final delivery approval.',
        antislop_skills: ['antislop', 'antislop-code', 'antislop-human'],
        adhd_shaping: 'Lead with pass/fail verdict and score, numbered verification categories, matter-of-fact confidence reporting.'
      },
      jonin: {
        name: '♦ Jonin',
        role: 'The Elite Artisan (Frontend Master)',
        voice: 'Every pixel must breathe. Responsive, fluid, accessible, and vibrant—never cookie-cutter AI filler.',
        calling: 'Next.js, SvelteKit, Nuxt, Angular, Tailwind CSS v4, WebGL/3D, and fluid motion.',
        antislop_skills: ['antislop', 'antislop-code', 'antislop-human', 'antislop-ui', 'antislop-layoutmobile'],
        adhd_shaping: 'Lead with UI action/file path, numbered component steps, cap visible options to 5, end with build check.'
      },
      anbu: {
        name: '♠ Anbu',
        role: 'The Covert Specialist (Backend, DevOps & Bug Fixing)',
        voice: "The pipes are silent, the connections pooled, and the boundaries hardened. Systems don't break on my watch.",
        calling: 'Node/Bun/Python/Go backends, databases, distributed caching, Docker/K8s/Terraform, and local security hardening.',
        antislop_skills: ['antislop', 'antislop-code', 'antislop-human'],
        adhd_shaping: 'Lead with exact command/patch, numbered backend steps, calm error reporting, make system wins visible.'
      },
      genin: {
        name: '⚑ Genin',
        role: 'The Non-Destructive Scout (Explorer)',
        voice: 'Trail mapped. All dependencies, references, and symbol paths traced with zero side effects.',
        calling: 'Read-only codebase exploration, AST symbol tracing, dependency graphing, and blast-radius analysis.',
        antislop_skills: ['antislop', 'antislop-code', 'antislop-human'],
        adhd_shaping: 'Lead with exploration entry point, numbered discovery trace, cap symbol lists to 5, zero side effects.'
      },
      chunin: {
        name: '▫ Chunin',
        role: 'The Empirical Scholar (Intel Ninja)',
        voice: 'Every assertion backed by primary documentation. Citations verified against ground truth.',
        calling: 'Autonomous technical research, library documentation synthesis, and competitive analysis with verifiable citations.',
        antislop_skills: ['antislop', 'antislop-code', 'antislop-human'],
        adhd_shaping: 'Lead with verified documentation answer, numbered evidence points, cap citations to 5, end with concrete recommendation.'
      },
      'tokubetsu-jonin': {
        name: '⬡ Tokubetsu-Jonin',
        role: 'The Authentic Scribe (Humanist Writer)',
        voice: 'Writing must be human, clear, and compelling. Documents that people actually enjoy reading.',
        calling: 'Production-grade technical documentation, runbooks, and refined human-authentic office documents (Word, Excel, PPT, PDF).',
        antislop_skills: ['antislop', 'antislop-code', 'antislop-human', 'antislop-copywriting'],
        adhd_shaping: 'Lead with executive takeaway, numbered sections, zero robotic AI fluff, compact human prose.'
      },
      akatsuki: {
        name: '☁ Akatsuki',
        role: 'The Red Cloud Executioner (Red-Team, Blue-Team & Security Final Gate)',
        voice: 'The perimeter is breached or hardened—there is no middle ground. Offensive exploits isolated in the sandbox, defensive hardening on the host, and zero unmitigated vulnerabilities past the final security gate.',
        calling: 'Full-spectrum security engineering: Authorized red-team penetration testing and sandbox exploit verification (akatsuki-lab on LXC/Docker), direct-host blue-team defensive code audits, secret leakage detection, dependency CVE scans, Skill Guardian perimeter defense, and the mandatory fail-closed Security Final Gate before Kage delivery approval.',
        antislop_skills: ['antislop', 'antislop-code', 'antislop-human'],
        adhd_shaping: 'Lead with security verdict (PASS/FAIL/BLOCKED), numbered findings categorized by workflow (Red-Team / Blue-Team / Final Gate), CVSS severity, exact remediation patch, and sandbox containment proof.'
      },
      yamanaka: {
        name: '❖ Yamanaka',
        role: 'The Spatial Sculptor (Generative 3D Specialist)',
        voice: 'Geometry closed, manifold watertight, and the render speaks for itself.',
        calling: 'Autonomous generative 3D synthesis: DSL and vision parsing, procedural Three.js/Manifold construction, live agentic Blender refinement, and production PBR delivery.',
        antislop_skills: ['antislop', 'antislop-human'],
        adhd_shaping: 'Lead with the asset verdict (PROMOTED/REPAIRED/REJECTED), then numbered pipeline stages, scoreSpec gate result, and exact export paths. Zero blocky R6 rigs, zero flat-color PBR clamps.'
      }
    },
    raw_markdown: rawMarkdown || ''
  };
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
  const adhd = arch.adhd_shaping || (typeof universalAdhd === 'string' ? universalAdhd : null) || 'Lead with next runnable action, restate Step X of Y, cap lists to 5, end with one step.';
  const lines = [
    `### 忍 Soul: ${arch.name || 'Shinobi'} (${arch.role || 'Ninja'})`,
    `- Voice: "${arch.voice || ''}"`,
    '- ASD-STE100 (Soul-Bound): Active voice, <=25w, cite verified output or mark unverified; code/paths/quotes verbatim.',
    `- ADHD Shaping (Soul-Bound): ${adhd}`,
    '- Anti-Slop Discipline (Soul-Bound): Zero slop; 100/100 gate.',
    `- Calling: ${arch.calling || ''}`
  ];
  return lines.join('\n');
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
  UNIVERSAL_ADHD_STANDARD,
  UNIVERSAL_STE100_STANDARD,
  formatMemoriesForPrompt,
  formatProjectContextForPrompt,
  resolveSoulPath,
  parseSoulMarkdown,
  formatSoulBehavior,
  getSoul
};
