'use strict';

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as db from './db';
import { CANONICAL_AGENT_NAMES, isCanonicalAgent, normalizeAgentName } from './canonical_agents';
import { swallow } from './swallowed_error';

export const LIVE_EXECUTING_TTL_MS = 120_000;
export const LIVE_ACTIVE_TTL_MS = 25_000;
export const TOOL_CALL_LIVE_BURST_MS = 25_000;
export const SESSION_LIVE_WINDOW_MS = 45_000;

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

const TOOL_DEFAULT_AGENTS: Readonly<Record<string, string>> = {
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
  yamanaka: 'yamanaka',
  yamanaka_3d: 'yamanaka',
  blender_edit: 'yamanaka',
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

export type LiveExecutionState = 'executing' | 'active' | 'idle';

export interface LiveAgentRecord {
  pid: number;
  agent: string;
  client: string;
  session_id: string;
  workspace_root: string;
  tool: string;
  state: LiveExecutionState;
  in_flight: number;
  started_at_ms: number;
  updated_at_ms: number;
  source: string;
}

export interface LiveExecutionToken {
  key: string;
  pid: number;
  agent: string;
  client: string;
  sessionId: string;
  workspaceRoot: string;
  tool: string;
  callId: number;
  startedAtMs: number;
  source: string;
}

const inFlightByKey = new Map<string, Set<number>>();
let nextCallSeq = 1;
let sessionAgentOverride: string = '';

export function setSessionAgentOverride(agent: unknown): string {
  const norm = normalizeAgentName(agent);
  if (norm && !isUnattributedAgent(norm) && isCanonicalAgent(norm)) {
    sessionAgentOverride = norm;
  }
  return sessionAgentOverride;
}

export function getSessionAgentOverride(): string {
  return sessionAgentOverride;
}

export function clearSessionAgentOverride(): void {
  sessionAgentOverride = '';
}

export function getLiveAgentsDir(): string {
  const override = process.env.KONOHA_LIVE_AGENTS_DIR;
  if (override && override.trim()) {
    return path.resolve(override.trim());
  }
  const dbPath = db.DB_PATH || process.env.KONOHA_DB_PATH || path.join(os.homedir(), '.konoha', 'konoha.db');
  return path.join(path.dirname(path.resolve(dbPath)), 'live_agents');
}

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
      swallow(err, 'live_activity_state:stringify_args');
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
    const rawTarget = String(args.name || args.keyword || args.agent_name || args.skill || '');
    const hinted = extractSkillOwnerAgent(rawTarget);
    if (hinted) return hinted;
  }
  if (normTool === 'web_search' || normTool === 'image_search') return 'chunin';
  if (DELEGATION_TOOL_SET.has(normTool)) return normalizeAgentName(normTool);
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

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

function safeFileSegment(value: string): string {
  return value.replace(/[^a-z0-9_-]/gi, '_').slice(0, 48) || 'session';
}

function heartbeatFilePath(pid: number, agent: string): string {
  return path.join(getLiveAgentsDir(), `${pid}_${safeFileSegment(agent)}.json`);
}

function writeHeartbeatAtomic(record: LiveAgentRecord): void {
  const dir = getLiveAgentsDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = heartbeatFilePath(record.pid, record.agent);
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, target);
}

export function recordLiveAgentState(opts: {
  agent: string;
  client?: string;
  sessionId?: string;
  workspaceRoot?: string;
  tool?: string;
  state: LiveExecutionState;
  inFlight?: number;
  pid?: number;
  startedAtMs?: number;
  updatedAtMs?: number;
  source?: string;
}): void {
  try {
    const pid = Number.isInteger(opts.pid) && (opts.pid as number) > 0 ? (opts.pid as number) : process.pid;
    const normAgent = normalizeAgentName(opts.agent || '');
    if (!normAgent || isUnattributedAgent(normAgent)) return;

    const target = heartbeatFilePath(pid, normAgent);
    if (opts.state === 'idle') {
      fs.rmSync(target, { force: true });
      return;
    }

    const nowMs = typeof opts.updatedAtMs === 'number' && opts.updatedAtMs > 0 ? opts.updatedAtMs : Date.now();
    writeHeartbeatAtomic({
      pid,
      agent: normAgent,
      client: String(opts.client || 'antigravity').trim().toLowerCase() || 'antigravity',
      session_id: String(opts.sessionId || '').trim(),
      workspace_root: String(opts.workspaceRoot || '').trim(),
      tool: String(opts.tool || '').trim(),
      state: opts.state,
      in_flight: Math.max(0, Number(opts.inFlight || 0)),
      started_at_ms: typeof opts.startedAtMs === 'number' && opts.startedAtMs > 0 ? opts.startedAtMs : nowMs,
      updated_at_ms: nowMs,
      source: String(opts.source || 'mcp').trim() || 'mcp'
    });
  } catch (err) {
    swallow(err, 'live_activity_state:record');
  }
}

export function beginLiveToolExecution(opts: {
  agent: string;
  client?: string;
  sessionId?: string;
  workspaceRoot?: string;
  tool: string;
  source?: string;
}): LiveExecutionToken | null {
  const normAgent = normalizeAgentName(opts.agent || '');
  if (!normAgent || isUnattributedAgent(normAgent)) return null;

  const pid = process.pid;
  const key = `${pid}:${normAgent}`;
  let set = inFlightByKey.get(key);
  if (!set) {
    set = new Set<number>();
    inFlightByKey.set(key, set);
  }
  const callId = nextCallSeq++;
  const startedAtMs = Date.now();
  set.add(callId);

  recordLiveAgentState({
    pid,
    agent: normAgent,
    client: opts.client,
    sessionId: opts.sessionId,
    workspaceRoot: opts.workspaceRoot,
    tool: opts.tool,
    state: 'executing',
    inFlight: set.size,
    startedAtMs,
    updatedAtMs: startedAtMs,
    source: opts.source || 'mcp_tool_call'
  });

  return {
    key,
    pid,
    agent: normAgent,
    client: String(opts.client || 'antigravity'),
    sessionId: String(opts.sessionId || ''),
    workspaceRoot: String(opts.workspaceRoot || ''),
    tool: String(opts.tool || ''),
    callId,
    startedAtMs,
    source: String(opts.source || 'mcp_tool_call')
  };
}

export function endLiveToolExecution(token: LiveExecutionToken | null, settleToActive: boolean = true): void {
  if (!token) return;
  const set = inFlightByKey.get(token.key);
  if (set) {
    set.delete(token.callId);
    if (set.size === 0) {
      inFlightByKey.delete(token.key);
    }
  }
  const remaining = set ? set.size : 0;
  const nextState: LiveExecutionState = remaining > 0 ? 'executing' : (settleToActive ? 'active' : 'idle');
  recordLiveAgentState({
    pid: token.pid,
    agent: token.agent,
    client: token.client,
    sessionId: token.sessionId,
    workspaceRoot: token.workspaceRoot,
    tool: token.tool,
    state: nextState,
    inFlight: remaining,
    startedAtMs: token.startedAtMs,
    updatedAtMs: Date.now(),
    source: token.source
  });
}

export function clearLiveAgentPid(pid: number = process.pid): void {
  try {
    for (const key of inFlightByKey.keys()) {
      if (key.startsWith(`${pid}:`)) inFlightByKey.delete(key);
    }
    const dir = getLiveAgentsDir();
    if (!fs.existsSync(dir)) return;
    const prefix = `${pid}_`;
    for (const entry of fs.readdirSync(dir)) {
      if (entry.startsWith(prefix) && entry.endsWith('.json')) {
        fs.rmSync(path.join(dir, entry), { force: true });
      }
    }
  } catch (err) {
    swallow(err, 'live_activity_state:clear_pid');
  }
}

function readOneHeartbeatFile(fullPath: string, nowMs: number): LiveAgentRecord | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as Partial<LiveAgentRecord>;
    const pid = Number(parsed.pid || 0);
    const updatedMs = Number(parsed.updated_at_ms || 0);
    const state = parsed.state === 'executing' ? 'executing' : 'active';
    const ttl = state === 'executing' ? LIVE_EXECUTING_TTL_MS : LIVE_ACTIVE_TTL_MS;
    const alive = pid > 0 && isPidAlive(pid);
    const fresh = updatedMs > 0 && (nowMs - updatedMs) <= ttl;

    if (!alive || !fresh) {
      try {
        fs.rmSync(fullPath, { force: true });
      } catch (rmErr) {
        swallow(rmErr, 'live_activity_state:prune');
      }
      return null;
    }

    const normAgent = normalizeAgentName(parsed.agent || '');
    if (!normAgent || isUnattributedAgent(normAgent)) return null;

    return {
      pid,
      agent: normAgent,
      client: String(parsed.client || 'antigravity').trim().toLowerCase() || 'antigravity',
      session_id: String(parsed.session_id || ''),
      workspace_root: String(parsed.workspace_root || ''),
      tool: String(parsed.tool || ''),
      state,
      in_flight: Math.max(0, Number(parsed.in_flight || 0)),
      started_at_ms: Number(parsed.started_at_ms || updatedMs),
      updated_at_ms: updatedMs,
      source: String(parsed.source || 'mcp')
    };
  } catch (err) {
    swallow(err, 'live_activity_state:read_file');
    return null;
  }
}

export function readLiveAgentStates(nowMs: number = Date.now()): LiveAgentRecord[] {
  const dir = getLiveAgentsDir();
  if (!fs.existsSync(dir)) return [];

  let entries: string[] = [];
  try {
    entries = fs.readdirSync(dir);
  } catch (err) {
    swallow(err, 'live_activity_state:readdir');
    return [];
  }

  const active: LiveAgentRecord[] = [];
  for (const name of entries) {
    if (!name.endsWith('.json')) continue;
    const record = readOneHeartbeatFile(path.join(dir, name), nowMs);
    if (record) active.push(record);
  }

  active.sort((a, b) => b.updated_at_ms - a.updated_at_ms);
  return active;
}
