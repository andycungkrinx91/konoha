/**
 * Canonical Konoha agent roster, normalization, and resident advisor definitions.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { resolveRepoAsset } from './platform_utils.js';
import { loadPrimitives } from './primitives_bridge.js';

export interface CanonicalNinjaDescriptor {
  readonly name: string;
  readonly icon: string;
  readonly title: string;
  readonly skill: string;
}

export interface CanonicalAgentDefinition {
  name: string;
  icon?: string;
  title?: string;
  role?: string;
  purpose?: string;
  description?: string;
  delegationKeywords?: string;
  constraints?: string;
  instructions?: string;
  skills?: unknown[];
  [key: string]: unknown;
}

export const FALLBACK_AGENT_NAMES = Object.freeze([
  'sannin',
  'genin',
  'kage',
  'chunin',
  'jonin',
  'anbu',
  'tokubetsu-jonin',
  'akatsuki',
  'yamanaka'
]);

let cachedNames: string[] | null = null;

export function normalizeAgentName(name: unknown): string {
  if (typeof name !== 'string') return '';
  const trimmed = name.trim().toLowerCase().replace(/^@+/, '');
  if (!trimmed) return '';
  const collapsed = trimmed.replace(/[\s_]+/g, '-');
  return collapsed.replace(/-+/g, '-');
}

function resolveTemplatePath(): string {
  return (
    resolveRepoAsset(['templates', 'agents.yaml']) ||
    path.resolve(__dirname, '..', '..', '..', 'src', 'templates', 'agents.yaml')
  );
}

function isCanonicalAgentDefinition(entry: unknown): entry is CanonicalAgentDefinition {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  const rawName = (entry as Record<string, unknown>).name;
  return typeof rawName === 'string' && rawName.trim().length > 0;
}

function readTemplateAgents(): CanonicalAgentDefinition[] {
  try {
    const templatePath = resolveTemplatePath();
    if (!fs.existsSync(templatePath)) return [];
    const parsed: unknown = loadPrimitives().parseYaml(fs.readFileSync(templatePath, 'utf-8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isCanonicalAgentDefinition);
  } catch {
    return [];
  }
}

export function getCanonicalAgentNames(force = false): string[] {
  if (!force && cachedNames !== null) return cachedNames;
  const fromTemplate = readTemplateAgents().map((a) => normalizeAgentName(a.name));
  cachedNames = fromTemplate.length > 0 ? fromTemplate : FALLBACK_AGENT_NAMES.slice();
  return cachedNames;
}

export function isCanonicalAgent(name: unknown): boolean {
  const normalized = normalizeAgentName(name);
  if (!normalized) return false;
  return getCanonicalAgentNames().includes(normalized);
}

export function getCanonicalAgent(name: unknown): CanonicalAgentDefinition | null {
  const normalized = normalizeAgentName(name);
  if (!normalized) return null;
  return readTemplateAgents().find((a) => normalizeAgentName(a.name) === normalized) || null;
}

export function getCanonicalIdentitySkills(): Map<string, unknown> {
  const map = new Map<string, unknown>();
  for (const agent of readTemplateAgents()) {
    if (!Array.isArray(agent.skills) || agent.skills.length === 0) continue;
    map.set(normalizeAgentName(agent.name), agent.skills[0]);
  }
  return map;
}

export function resetCanonicalAgentCache(): void {
  cachedNames = null;
}

export const CANONICAL_NINJAS: readonly CanonicalNinjaDescriptor[] = Object.freeze([
  { name: 'sannin', icon: '🌀', title: 'Village Router & Planner', skill: 'sannin-skill' },
  { name: 'genin', icon: '🍃', title: 'Code Exploration Scout', skill: 'genin-skill' },
  { name: 'kage', icon: '⛰️', title: 'Architecture & Quality Gate', skill: 'kage-skill' },
  { name: 'chunin', icon: '📜', title: 'Deep Research', skill: 'chunin-skill' },
  { name: 'jonin', icon: '🛡️', title: 'UI & Frontend Elite', skill: 'jonin-skill' },
  { name: 'anbu', icon: '👥', title: 'Backend & DevOps', skill: 'anbu-skill' },
  { name: 'tokubetsu-jonin', icon: '⬡', title: 'Technical Writing & Scribe', skill: 'tokubetsu-jonin-skill' },
  { name: 'akatsuki', icon: '⚔️', title: 'Red-Team & Blue-Team Security', skill: 'akatsuki-skill' },
  { name: 'yamanaka', icon: '❖', title: 'Generative 3D & Spatial Subsystem', skill: 'yamanaka-skill' }
]);
export const CANONICAL_AGENT_NAMES: readonly string[] = Object.freeze(CANONICAL_NINJAS.map((a) => a.name));
export const CANONICAL_AGENT_SET: ReadonlySet<string> = Object.freeze(new Set(CANONICAL_AGENT_NAMES));
export const RESIDENT_SUPERVISOR_AGENTS: readonly string[] = Object.freeze(['advisor']);
export const RESIDENT_SUPERVISOR_SET: ReadonlySet<string> = Object.freeze(new Set(RESIDENT_SUPERVISOR_AGENTS));

export const ADVISOR_AGENT_DEFINITION: Readonly<CanonicalAgentDefinition> = Object.freeze({
  name: 'advisor',
  icon: '◎',
  title: 'Always-On Idle Foreman & Direct Steer Supervisor',
  role: 'Resident Supervisor',
  purpose: 'Idle turn-0 supervisor monitoring plan, TODO, and goal alignment across all agents and directly steering drifting agents',
  description: 'Always-on idle supervisor started from workflow begin; monitors all agents against plan, TODOs, and goals, and directly steers drifting agents.',
  delegationKeywords: 'advisor idle monitor drift supervision direct steer plan todo goal alignment',
  constraints: 'STRICT READ-ONLY idle supervision (0 tokens when compliant, <= 8,192 tokens per steer turn). Never modify codebase files or run mutating commands; review agent outputs/in-progress turns against user goal, approved plan, and active TODOs, then directly steer any drifting agent.',
  instructions: 'Log: "[◎ Advisor] idle watchdog armed." Sit idle on standby from the beginning of every session. Review every agent turn and report against the user goal, approved PLAN, active TODO list, worktree isolation, and owned_files. Consume 0 tokens when aligned (IDLE_OK). Whenever any agent drifts from the plan, TODOs, or goals, issue an immediate [ADVISOR STEER] correction directly to that agent.',
  skills: []
});

export function getAdvisorAgentDefinition(): CanonicalAgentDefinition {
  return {
    ...ADVISOR_AGENT_DEFINITION,
    skills: [...(ADVISOR_AGENT_DEFINITION.skills || [])]
  };
}

export function isResidentSupervisorAgent(name: unknown): boolean {
  return RESIDENT_SUPERVISOR_SET.has(normalizeAgentName(name));
}

export function getDeployableAgentNames(baseNames: string[] | null = null): string[] {
  const base = Array.isArray(baseNames) ? baseNames : getCanonicalAgentNames();
  const merged = [...base];
  for (const sup of RESIDENT_SUPERVISOR_AGENTS) {
    if (!merged.includes(sup)) merged.push(sup);
  }
  return merged;
}

export function getDeployableAgents(agents: readonly unknown[] | null = null): unknown[] {
  const list: unknown[] = Array.isArray(agents) && agents.length > 0 ? [...agents] : readTemplateAgents();
  const hasAdvisor = list.some((a) =>
    normalizeAgentName((a as Record<string, unknown> | null)?.name) === 'advisor'
  );
  if (!hasAdvisor) {
    list.push(getAdvisorAgentDefinition());
  }
  return list;
}
