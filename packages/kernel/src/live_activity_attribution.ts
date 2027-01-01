'use strict';

import { CANONICAL_AGENT_NAMES, isCanonicalAgent, normalizeAgentName } from './canonical_agents.js';
import { swallow } from './swallowed_error.js';

export const UNATTRIBUTED_AGENTS: ReadonlySet<string> = new Set([
  '', 'null', 'undefined', 'unknown', 'unattributed', 'direct', 'web_ui', 'web-ui', 'system', 'none'
]);

export const SELF_LOGGING_TOOLS: ReadonlySet<string> = new Set([
  'find_skill', 'get_skill', 'use_skills', 'list_skills', 'optimize_report',
  'web_search', 'website_ai_detector', 'docs_ai_detector', 'anti_slop',
  'build_from_text', 'build_from_source', 'report_from_agent',
  'sannin', 'kage', 'genin', 'chunin', 'jonin', 'anbu', 'akatsuki', 'yamanaka',
  'tokubetsu_jonin', 'tokubetsu-jonin'
]);

export const TOOL_DEFAULT_AGENTS: Readonly<Record<string, string>> = {
  chunin: 'chunin',
  web_search: 'chunin',
  image_search: 'chunin',
  kage: 'kage',
  get_task_evidence: 'kage',
  get_slop_findings: 'kage',
  jonin: 'jonin',
  qa_codify: 'jonin',
  qa_e2e_run: 'jonin',
  build_from_text: 'jonin',
  build_from_source: 'jonin',
  website_ai_detector: 'jonin',
  anbu: 'anbu',
  tokubetsu_jonin: 'tokubetsu-jonin',
  'tokubetsu-jonin': 'tokubetsu-jonin',
  docs_ai_detector: 'tokubetsu-jonin',
  document_create: 'tokubetsu-jonin',
  spreadsheet_create: 'tokubetsu-jonin',
  presentation_create: 'tokubetsu-jonin',
  diagram_create: 'tokubetsu-jonin',
  diagram_validate: 'tokubetsu-jonin',
  akatsuki: 'akatsuki',
  akatsuki_init: 'akatsuki',
  anti_slop: 'akatsuki',
  security_scan: 'akatsuki',
  cve_lookup: 'akatsuki',
  yamanaka: 'yamanaka',
  yamanaka_3d: 'yamanaka',
  forma_refine: 'yamanaka',
  spatial_verify: 'yamanaka',
  genin: 'genin',
  read_file_head: 'genin',
  read_file_range: 'genin',
  file_info: 'genin',
  token_efficient_grep: 'genin',
  get_file_structure: 'genin',
  find_files_clean: 'genin',
  search_files: 'genin',
  code_search: 'genin',
  code_symbol: 'genin',
  code_context: 'genin',
  code_impact: 'genin',
  code_related: 'genin',
  code_status: 'genin',
  code_index: 'genin',
  sannin: 'sannin',
  check_readiness: 'sannin',
  find_skill: 'sannin',
  get_skill: 'sannin',
  use_skills: 'sannin',
  list_skills: 'sannin',
  optimize_report: 'sannin',
  migrate_skills: 'sannin',
  get_soul: 'sannin',
  get_resolved_task_dir: 'sannin',
  get_project_context: 'sannin',
  save_project_context: 'sannin',
  query_project_memory: 'sannin',
  save_persona_memory: 'sannin',
  query_persona_memory: 'sannin',
  list_persona_memories: 'sannin',
  delete_persona_memory: 'sannin',
  report_from_agent: 'sannin',
  code_remove: 'sannin'
};

const DELEGATION_TOOL_SET: ReadonlySet<string> = new Set([
  'sannin', 'kage', 'genin', 'chunin', 'jonin', 'anbu', 'akatsuki', 'yamanaka',
  'tokubetsu_jonin', 'tokubetsu-jonin'
]);

const SKILL_LOOKUP_TOOLS: ReadonlySet<string> = new Set([
  'find_skill', 'get_skill', 'use_skills', 'get_soul'
]);

export function isUnattributedAgent(name: unknown): boolean {
  const raw = typeof name === 'string' ? name.trim().toLowerCase().replace(/^@+/, '') : '';
  if (!raw) return true;
  if (UNATTRIBUTED_AGENTS.has(raw)) return true;
  return UNATTRIBUTED_AGENTS.has(normalizeAgentName(raw));
}

export function isSelfLoggingTool(toolName: unknown): boolean {
  const norm = typeof toolName === 'string' ? toolName.trim().toLowerCase() : '';
  return SELF_LOGGING_TOOLS.has(norm);
}

function extractSkillOwnerAgent(text: string): string {
  if (!text) return '';
  const skillMatch = text.match(/\b([a-z-]+)-skill\b/i);
  if (skillMatch) {
    const candidate = normalizeAgentName(skillMatch[1]);
    if (isCanonicalAgent(candidate)) return candidate;
  }
  const jsonAgentMatch = text.match(/["']agent(?:_name)?["']\s*:\s*["']@?([a-z0-9_-]+)["']/i)
    || text.match(/\bagent(?:_name)?\s*=\s*@?([a-z0-9_-]+)/i);
  if (jsonAgentMatch) {
    const candidate = normalizeAgentName(jsonAgentMatch[1]);
    if (isCanonicalAgent(candidate)) return candidate;
  }
  for (const agent of CANONICAL_AGENT_NAMES) {
    if (agent === 'tokubetsu-jonin' && /\btokubetsu[_-]jonin\b/i.test(text)) {
      return agent;
    }
  }
  return '';
}

export function inferAgentFromTool(
  toolName: unknown,
  queryOrArgs: unknown = '',
  fallbackAgent: string = 'sannin'
): string {
  const normTool = typeof toolName === 'string' ? toolName.trim().toLowerCase() : '';
  let queryStr = '';
  if (typeof queryOrArgs === 'string') {
    queryStr = queryOrArgs;
  } else if (queryOrArgs && typeof queryOrArgs === 'object') {
    const rec = queryOrArgs as Record<string, unknown>;
    const explicit = rec.agent || rec.agent_name;
    if (typeof explicit === 'string' && !isUnattributedAgent(explicit)) {
      const normalized = normalizeAgentName(explicit);
      if (isCanonicalAgent(normalized)) return normalized;
    }
    try {
      queryStr = JSON.stringify(rec);
    } catch (err) {
      swallow(err, 'live_activity_attribution:stringify_args');
      queryStr = '';
    }
  }

  if (SKILL_LOOKUP_TOOLS.has(normTool) || normTool === 'report_from_agent') {
    const hinted = extractSkillOwnerAgent(queryStr);
    if (hinted) return hinted;
  }

  if (normTool && Object.prototype.hasOwnProperty.call(TOOL_DEFAULT_AGENTS, normTool)) {
    return TOOL_DEFAULT_AGENTS[normTool];
  }
  if (normTool.includes('skill')) return 'sannin';
  const normalizedFallback = normalizeAgentName(fallbackAgent);
  return isUnattributedAgent(normalizedFallback) ? 'sannin' : normalizedFallback;
}

export function inferSessionOwnerHint(toolName: unknown, args: Record<string, unknown> = {}): string {
  const normTool = typeof toolName === 'string' ? toolName.trim().toLowerCase() : '';
  const explicit = args.agent || args.agent_name;
  if (typeof explicit === 'string' && !isUnattributedAgent(explicit)) {
    const norm = normalizeAgentName(explicit);
    if (isCanonicalAgent(norm)) return norm;
  }
  if (SKILL_LOOKUP_TOOLS.has(normTool)) {
    const rawTarget = String(args.name || args.keyword || args.agent_name || args.skill || args.skills || '');
    const hinted = extractSkillOwnerAgent(rawTarget);
    if (hinted) return hinted;
  }
  if (DELEGATION_TOOL_SET.has(normTool)) return normalizeAgentName(normTool);
  const mapped = TOOL_DEFAULT_AGENTS[normTool];
  if (mapped && mapped !== 'genin' && mapped !== 'sannin') return mapped;
  return '';
}

export function resolveAttributedAgent(
  rawAgent: unknown,
  toolName: unknown,
  query: unknown = '',
  fallbackAgent: string = 'sannin'
): string {
  if (typeof rawAgent === 'string' && !isUnattributedAgent(rawAgent)) {
    return normalizeAgentName(rawAgent);
  }
  return inferAgentFromTool(toolName, query, fallbackAgent);
}
