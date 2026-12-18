'use strict';

import type SoulMod = require('@konoha/domain');
import { formatLanguageContractAnchor, isValidLanguageContractAnchor, sliceBytesPreservingHeadMiddleTail, swallow, assertValidTaskLanguageContract } from '@konoha/kernel';

type AnyRec = Record<string, unknown>;

export const MAX_ENVELOPE_SKILLS = 8;
/** Soul behaviour kept verbatim in the envelope. */
export const SOUL_SNIPPET_BYTES = 700;
/** Project-memory recalls attached to a delegated turn. */
export const MAX_RECALL_ITEMS = 3;
export const RECALL_SNIPPET_CHARS = 160;

export const ROUTE_PREFIXES: ReadonlyArray<{ token: string; mode: string }> = [
  { token: 'direct:', mode: 'delegate' },
  { token: '[direct]', mode: 'delegate' },
  { token: 'delegate:', mode: 'delegate' },
  { token: '[delegate]', mode: 'delegate' },
  { token: 'pipeline:', mode: 'pipeline' },
  { token: '[pipeline]', mode: 'pipeline' }
];

const MUTATING_VERBS = [
  'add', 'apply', 'build', 'bump', 'change', 'connect', 'convert', 'create',
  'delete', 'deploy', 'drop', 'edit', 'enable', 'extend', 'fix', 'implement',
  'insert', 'install', 'migrate', 'move', 'patch', 'refactor', 'remove',
  'rename', 'replace', 'restore', 'rewrite', 'ship', 'split', 'update', 'wire'
];

/**
 * Work that needs an archetype even when the prompt is short: building,
 * migrating or restructuring something is not an inline edit.
 */
const HEAVY_VERBS = [
  'build', 'convert', 'create', 'deploy', 'extend', 'implement', 'install',
  'migrate', 'refactor', 'rewrite', 'ship', 'split', 'wire'
];

const READONLY_VERBS = [
  'check', 'describe', 'diagnose', 'explain', 'find', 'grep', 'inspect',
  'list', 'look', 'lookup', 'read', 'review', 'search', 'show', 'status',
  'summarize', 'trace', 'what', 'where', 'which', 'why'
];

const AMBIGUITY_TERMS = [
  'somehow', 'something', 'maybe', 'perhaps', 'etc', 'stuff', 'things',
  'whatever', 'somewhere', 'figure out', 'not sure'
];

const FILE_EXTENSIONS = 'js|jsx|ts|tsx|svelte|py|go|rs|java|rb|php|sql|md|json|ya?ml|css|html';
const FILE_PATTERN = new RegExp(`[\\w./-]+\\.(?:${FILE_EXTENSIONS})\\b`, 'gi');
const SLASH_PATH_PATTERN = /(?:^|\s)(?:\.{0,2}\/|(?:[\w.-]+\/){2,})[\w.-]*/g;

export interface RouteSignals {
  words: number;
  chars: number;
  filePaths: number;
  slashPaths: number;
  mutationVerbs: number;
  heavyVerbs: number;
  readonlyVerbs: number;
  scopeHits: number;
  ambiguity: number;
  questionMarks: number;
  explicit: string | null;
}

export interface RouteDecision {
  mode: string;
  confidence: number;
  reasons: string[];
  signals: RouteSignals;
}

function _requireModule<T>(candidates: readonly string[]): T {
  for (const candidate of candidates) {
    try {
      return require(candidate) as T;
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      const msg = (err as { message?: string } | null)?.message || '';
      if (code !== 'MODULE_NOT_FOUND' || !msg.includes(candidate)) throw err;
    }
  }
  throw new Error(`Module unreachable (tried ${candidates.join(', ')})`);
}

const soul: typeof SoulMod = require('@konoha/domain');
const { buildSpawnDirective, buildParallelSpawnDirective } = _requireModule<{
  buildSpawnDirective: (opts: Record<string, unknown>) => string;
  buildParallelSpawnDirective: (opts: Record<string, unknown>) => string;
}>(['./lazy_subagent', '../../src/mcp/lazy_subagent']);

function buildWordPattern(words: readonly string[]): RegExp {
  const escaped = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`\\b(?:${escaped.join('|')})\\b`, 'g');
}

const MUTATION_PATTERN = buildWordPattern(MUTATING_VERBS);
const HEAVY_PATTERN = buildWordPattern(HEAVY_VERBS);
const READONLY_PATTERN = buildWordPattern(READONLY_VERBS);
const AMBIGUITY_PATTERN = buildWordPattern(AMBIGUITY_TERMS);

function countMatches(lowerText: string, pattern: RegExp): number {
  pattern.lastIndex = 0;
  const hits = lowerText.match(pattern);
  pattern.lastIndex = 0;
  return hits ? hits.length : 0;
}

function detectExplicitRoute(prompt: string): { token: string; mode: string } | null {
  const head = prompt.toLowerCase();
  return ROUTE_PREFIXES.find((entry) => head.startsWith(entry.token)) || null;
}

/**
 * Turn a prompt into numbers the router can defend. Nothing here consults the
 * database, so the decision is reproducible and cheap on every turn.
 */
export function scoreRouteSignals(prompt = ''): RouteSignals {
  const text = typeof prompt === 'string' ? prompt.trim() : '';
  const lower = text.toLowerCase();
  const explicit = detectExplicitRoute(text);
  const fileHits = text.match(FILE_PATTERN) || [];
  const slashHits = text.match(SLASH_PATH_PATTERN) || [];
  const scopeHits = (lower.match(/\b(?:and|plus|also|then|both|across|every|all)\b/g) || []).length;
  const questionMarks = (text.match(/\?/g) || []).length;
  return {
    words: lower.split(/\s+/).filter(Boolean).length,
    chars: text.length,
    filePaths: fileHits.length,
    slashPaths: slashHits.length,
    mutationVerbs: countMatches(lower, MUTATION_PATTERN),
    heavyVerbs: countMatches(lower, HEAVY_PATTERN),
    readonlyVerbs: countMatches(lower, READONLY_PATTERN),
    scopeHits,
    ambiguity: countMatches(lower, AMBIGUITY_PATTERN),
    questionMarks,
    explicit: explicit ? explicit.mode : null
  };
}

function result(mode: string, confidence: number, reasons: string[], signals: RouteSignals): RouteDecision {
  return { mode, confidence: Math.round(confidence * 100) / 100, reasons, signals };
}

/**
 * Choose between answering with bounded MCP tools, handing the turn to one
 * subagent, or running the gated pipeline.
 */
export function decideRoute({ prompt = '', executionTrack = 'fast_track', workstreams = [] }: { prompt?: string; executionTrack?: string; workstreams?: unknown[] } = {}): RouteDecision {
  const signals = scoreRouteSignals(prompt);
  if (signals.explicit) {
    return result(signals.explicit, 0.99, [`explicit ${signals.explicit} prefix`], signals);
  }

  const reasons: string[] = [];
  const spread = Math.max(signals.filePaths, signals.slashPaths);
  if (signals.ambiguity > 0) reasons.push(`${signals.ambiguity} ambiguity marker(s)`);
  if (spread > 0) reasons.push(`${spread} file path reference(s)`);
  if (signals.mutationVerbs > 0) reasons.push(`${signals.mutationVerbs} mutating verb(s)`);
  if (signals.readonlyVerbs > 0) reasons.push(`${signals.readonlyVerbs} read-only verb(s)`);
  if (signals.scopeHits > 0) reasons.push(`${signals.scopeHits} scope conjunction(s)`);
  if (signals.questionMarks > 0) reasons.push(`${signals.questionMarks} explicit question(s)`);

  const isReadOnlyTurn = signals.readonlyVerbs > 0
    && signals.mutationVerbs === 0
    && signals.ambiguity === 0
    && spread <= 3;
  if (isReadOnlyTurn) {
    return result('delegate', 0.78, ['lookup turn, no mutation asked', ...reasons], signals);
  }

  const isSingleBoundedEdit = signals.mutationVerbs > 0
    && signals.heavyVerbs === 0
    && signals.mutationVerbs <= 2
    && spread <= 2
    && signals.words <= 24
    && signals.ambiguity === 0
    && signals.scopeHits <= 1;
  if (isSingleBoundedEdit) {
    return result('delegate', 0.72, ['single bounded edit, small blast radius', ...reasons], signals);
  }

  const multiWorkstream = Array.isArray(workstreams) && workstreams.length > 1;
  const wideBlastRadius = signals.mutationVerbs >= 3 || spread >= 3;
  const gatedTrack = executionTrack === 'full_sdlc';
  if (gatedTrack && (multiWorkstream || wideBlastRadius)) {
    return result('pipeline', 0.84, ['multi-surface change needs gated plan', ...reasons], signals);
  }

  const isNarrowDelegate = signals.mutationVerbs > 0 && spread <= 2 && signals.ambiguity === 0;
  if (isNarrowDelegate) {
    return result('delegate', 0.7, ['focused change for one archetype', ...reasons], signals);
  }

  if (signals.words <= 8 && signals.mutationVerbs === 0) {
    return result('delegate', 0.62, ['short turn, nothing to mutate', ...reasons], signals);
  }
  return result('delegate', 0.6, ['needs archetype judgement', ...reasons], signals);
}

export function formatRouteLine(route: RouteDecision | null | undefined): string {
  if (!route) return '';
  const why = route.reasons && route.reasons.length > 0 ? ` — ${route.reasons.join('; ')}` : '';
  return `**Route Decision**: \`${route.mode}\` (confidence ${route.confidence})${why}\n`;
}

/**
 * The soul is already loaded into the subagent prompt; the envelope only needs
 * the behaviour directive plus the archetype so the operator can see which
 * voice was bound. A missing soul is reported as missing, never faked.
 */
function buildSoulSnippet(agentName: string, projectPath: string | null): string {
  try {
    const soulRes = soul.getSoul({ agentName, projectPath });
    const resolved = (soulRes && typeof soulRes === 'object') ? soulRes : null;
    if (!resolved) return '';
    const parts: string[] = [];
    const rec = resolved as Record<string, unknown>;
    if (typeof rec.behavior_directive === 'string' && rec.behavior_directive.trim()) {
      parts.push(rec.behavior_directive.trim());
    } else if (typeof rec.will_of_fire === 'string' && rec.will_of_fire.trim()) {
      parts.push(rec.will_of_fire.trim());
    }
    if (Array.isArray(rec.tenets) && rec.tenets.length > 0) {
      const rendered = rec.tenets.slice(0, 2)
        .map((t) => (t && typeof t === 'object' ? [t.name, t.summary].filter(Boolean).join(': ') : String(t || '')))
        .filter(Boolean);
      if (rendered.length > 0) parts.push(rendered.join(' · '));
    }
    if (parts.length === 0) return '';
    return sliceBytesPreservingHeadMiddleTail(parts.join(' — '), SOUL_SNIPPET_BYTES, { markerLabel: 'soul-cap' });
  } catch (_) {
    return '';
  }
}

interface RecallMemory {
  content?: string;
  memory_type?: string;
  title?: string;
  verification_status?: string;
}

function buildRecallSnippet(agentName: string, projectPath: string | null, query: string): string[] {
  try {
    const { queryProjectMemory } = require('./memory_project_context');
    const { slicePreservingHeadMiddleTail } = require('@konoha/kernel') as typeof import('@konoha/kernel');
    const raw = queryProjectMemory(query, projectPath, agentName, null, MAX_RECALL_ITEMS);
    const parsed = JSON.parse(raw) as { memories?: RecallMemory[] };
    const memories = (Array.isArray(parsed.memories) ? parsed.memories : [])
      .filter((m) => String(m.verification_status || 'confirmed').toLowerCase() !== 'disputed')
      .slice(0, MAX_RECALL_ITEMS);
    return memories.map((m) => {
      const normalized = (m.content || '').replace(/\s+/g, ' ').trim();
      const snippet = normalized.length > RECALL_SNIPPET_CHARS
        ? slicePreservingHeadMiddleTail(normalized, RECALL_SNIPPET_CHARS, { markerLabel: 'trimmed' })
        : normalized;
      const verif = String(m.verification_status || 'confirmed').toLowerCase();
      const badge = verif === 'inferred' ? ' [INFERRED]' : (verif === 'unverified' ? ' [UNVERIFIED]' : '');
      return `- [${m.memory_type || 'memory'}${badge}] ${m.title || 'untitled'}: ${snippet}`;
    });
  } catch (_) {
    return [];
  }
}

interface CodeIntelRetrieved {
  available: boolean;
  text: string;
}

function _unwrapCodeIntel(retrieved: CodeIntelRetrieved | null | undefined): CodeIntelRetrieved | null {
  return retrieved && retrieved.available && retrieved.text ? retrieved : null;
}

function _geninRetrievalArgs(projectPath: string, prompt: string, agentName: string): AnyRec {
  return { projectPath, query: prompt, agentName, maxChars: 900, maxHits: 4 };
}

function _loadGeninCodeIntelBlock(agentName: string, projectPath: string | null, prompt: string): CodeIntelRetrieved | null {
  if (agentName !== 'genin' || !projectPath) return null;
  try {
    const retrieval = require('../code_intel/genin_retrieval');
    return _unwrapCodeIntel(retrieval.retrieveUnifiedContextSync(_geninRetrievalArgs(projectPath, prompt, agentName)));
  } catch (_) {
    return null;
  }
}

async function _loadGeninCodeIntelBlockAsync(agentName: string, projectPath: string | null, prompt: string): Promise<CodeIntelRetrieved | null> {
  if (agentName !== 'genin' || !projectPath) return null;
  try {
    const retrieval = require('../code_intel/genin_retrieval');
    return _unwrapCodeIntel(await retrieval.retrieveUnifiedContextAsync(_geninRetrievalArgs(projectPath, prompt, agentName)));
  } catch (_) {
    return null;
  }
}

interface EnvelopePrep {
  agentName: string;
  skills: string[];
  droppedSkills: string[];
  blocked: string[];
  soul: string;
  recall: string[];
  languageContract?: unknown;
  languageAnchor?: string;
}

interface DelegationEnvelopeInput {
  agentName?: string | null;
  projectPath?: string | null;
  prompt?: string | null;
  routedSkills?: string[] | null;
  languageContract?: unknown;
  languageAnchor?: string | null;
}

function _prepareDelegationEnvelope({ agentName = '', projectPath = null, prompt = '', routedSkills = [], languageContract, languageAnchor }: DelegationEnvelopeInput = {}): EnvelopePrep {
  const resolvedAgentName = agentName || '';
  const resolvedProjectPath = projectPath ?? undefined;
  const rawSkills = Array.isArray(routedSkills) ? routedSkills : [];
  let dbConn: (SoulMod.SkillQueryConnLike & { close?: () => void }) | null = null;
  if (rawSkills.length > 0 && typeof soul.lookupSkillTags === 'function') {
    try {
      const dbMod = _requireModule<{ getDb: () => SoulMod.SkillQueryConnLike & { close?: () => void } }>(['../db', '../../src/db']);
      dbConn = dbMod.getDb();
    } catch (err) { swallow(err, 'sannin_router:open_skills_db'); }
  }
  const permitted: string[] = [];
  const blocked: string[] = [];
  try {
    for (const s of rawSkills) {
      const tags = dbConn && typeof soul.lookupSkillTags === 'function'
        ? soul.lookupSkillTags(dbConn, s)
        : undefined;
      if (soul.authorizeSkillAccess({ skillName: s, tags, agentName: resolvedAgentName }).authorized) {
        permitted.push(s);
      } else {
        blocked.push(s);
      }
    }
  } finally {
    try { dbConn?.close?.(); } catch (err) { swallow(err, 'sannin_router:close_skills_db'); }
  }
  const skills = permitted.slice(0, MAX_ENVELOPE_SKILLS);
  const droppedSkills = permitted.filter((s) => !skills.includes(s));
  const soulSnippet = buildSoulSnippet(resolvedAgentName, resolvedProjectPath ?? null);
  const recall = buildRecallSnippet(resolvedAgentName, resolvedProjectPath ?? null, prompt || '');
  let validatedContract: unknown = undefined;
  let resolvedAnchor = '';
  if (languageContract !== undefined && languageContract !== null) {
    const valid = assertValidTaskLanguageContract(languageContract, undefined, 'sannin_router');
    validatedContract = valid;
    resolvedAnchor = formatLanguageContractAnchor(valid);
  } else if (languageAnchor !== undefined && languageAnchor !== null && String(languageAnchor).trim()) {
    if (!isValidLanguageContractAnchor(languageAnchor)) {
      throw new Error('[sannin_router] Invalid unanchored languageAnchor format');
    }
    resolvedAnchor = languageAnchor.trim();
  }
  return {
    agentName: resolvedAgentName, skills, droppedSkills, blocked, soul: soulSnippet, recall,
    ...(validatedContract ? { languageContract: validatedContract } : {}),
    ...(resolvedAnchor ? { languageAnchor: resolvedAnchor } : {})
  };
}

function _finalizeDelegationEnvelope(prep: EnvelopePrep, codeIntelBlock: CodeIntelRetrieved | null): AnyRec {
  const lines: string[] = [];
  lines.push(`### Delegation Envelope for \`${prep.agentName}\``);
  if (prep.languageAnchor) lines.push(`- Language Contract: ${prep.languageAnchor}`);
  lines.push(`- Bound skills (${prep.skills.length}/${MAX_ENVELOPE_SKILLS}): ${prep.skills.length > 0 ? prep.skills.map((s) => `\`${s}\``).join(', ') : 'soul-bound defaults only'}`);
  if (prep.droppedSkills.length > 0) {
    lines.push(`- On-demand skills (load with \`konoha.use_skills\` only if needed): ${prep.droppedSkills.map((s) => `\`${s}\``).join(', ')}`);
  }
  if (prep.blocked.length > 0) {
    lines.push(`- Authorization: ${prep.blocked.map((s) => `\`${s}\``).join(', ')} withheld — SKILL_AUTHORIZATION_DENIED (red skills are @akatsuki-only)`);
  }
  lines.push(`- Soul excerpt: ${prep.soul ? prep.soul.replace(/\n+/g, ' | ') : 'unavailable — follow the inlined discipline contract'}`);
  if (prep.recall.length > 0) {
    lines.push(`- Project recall (${prep.recall.length} item(s)):`);
    lines.push(prep.recall.join('\n'));
  } else {
    lines.push('- Project recall: none recorded for this project yet');
  }
  if (codeIntelBlock) lines.push(codeIntelBlock.text.trimEnd());
  return {
    agent: prep.agentName,
    skills: prep.skills,
    dropped_skills: prep.droppedSkills,
    blocked_skills: prep.blocked,
    soul: prep.soul || null,
    recall: prep.recall,
    ...(prep.languageContract ? { language_contract: prep.languageContract } : {}),
    ...(prep.languageAnchor ? { language_anchor: prep.languageAnchor } : {}),
    ...(codeIntelBlock ? { code_intel: codeIntelBlock } : {}),
    text: lines.join('\n')
  };
}

export function buildDelegationEnvelope(opts: DelegationEnvelopeInput = {}): AnyRec {
  const prep = _prepareDelegationEnvelope(opts);
  const codeIntelBlock = _loadGeninCodeIntelBlock(opts.agentName || '', opts.projectPath || null, opts.prompt || '');
  return _finalizeDelegationEnvelope(prep, codeIntelBlock);
}

export async function buildDelegationEnvelopeAsync(opts: DelegationEnvelopeInput = {}): Promise<AnyRec> {
  const prep = _prepareDelegationEnvelope(opts);
  const codeIntelBlock = await _loadGeninCodeIntelBlockAsync(opts.agentName || '', opts.projectPath || null, opts.prompt || '');
  return _finalizeDelegationEnvelope(prep, codeIntelBlock);
}

export { buildSpawnDirective, buildParallelSpawnDirective };
