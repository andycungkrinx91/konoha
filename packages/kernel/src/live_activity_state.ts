'use strict';

import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import db = require('./db.js');
import { isCanonicalAgent, normalizeAgentName } from './canonical_agents.js';
import { swallow } from './swallowed_error.js';
import {
  UNATTRIBUTED_AGENTS,
  SELF_LOGGING_TOOLS,
  TOOL_DEFAULT_AGENTS,
  isUnattributedAgent,
  isSelfLoggingTool,
  inferAgentFromTool,
  inferSessionOwnerHint,
  resolveAttributedAgent
} from './live_activity_attribution.js';

export {
  UNATTRIBUTED_AGENTS,
  SELF_LOGGING_TOOLS,
  TOOL_DEFAULT_AGENTS,
  isUnattributedAgent,
  isSelfLoggingTool,
  inferAgentFromTool,
  inferSessionOwnerHint,
  resolveAttributedAgent
};

export const LIVE_EXECUTING_TTL_MS = 120_000;
export const LIVE_WAITING_TTL_MS = 180_000;
export const LIVE_ACTIVE_TTL_MS = 25_000;
export const TOOL_CALL_LIVE_BURST_MS = 25_000;
export const SESSION_LIVE_WINDOW_MS = 45_000;
export const HANDOFF_RETENTION_MS = 120_000;
export const DISK_WRITE_COALESCE_MS = 80;
const MAX_HANDOFF_HISTORY = 40;

export type LiveExecutionState = 'executing' | 'active' | 'idle';
export type HarnessAgentState = 'working' | 'waiting_for_user' | 'needs_look' | 'standby';

export interface LiveAgentRecord {
  pid: number;
  agent: string;
  client: string;
  session_id: string;
  workspace_root: string;
  tool: string;
  state: LiveExecutionState;
  harness_state: HarnessAgentState;
  detail?: string;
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

export interface RecordLiveAgentMeta {
  client?: string;
  sessionId?: string;
  workspaceRoot?: string;
  tool?: string;
  detail?: string;
  reason?: string;
  inFlight?: number;
  pid?: number;
  startedAtMs?: number;
  updatedAtMs?: number;
  source?: string;
}

export interface RecordLiveAgentOptions extends RecordLiveAgentMeta {
  agent: string;
  state: LiveExecutionState | HarnessAgentState | string;
}

export interface LiveAgentHandoffRecord {
  id: string;
  from_agent: string;
  to_agent: string;
  tool: string;
  detail: string;
  task_id: string;
  timestamp: string;
  timestamp_ms: number;
}

export interface LiveActivityBusEvent {
  type: 'state' | 'tool_begin' | 'tool_end' | 'handoff';
  agent: string;
  state?: LiveExecutionState;
  harness_state?: HarnessAgentState;
  tool?: string;
  from_agent?: string;
  to_agent?: string;
  detail?: string;
  timestamp_ms: number;
}

export const liveActivityEvents = new EventEmitter();
liveActivityEvents.setMaxListeners(50);

interface InMemoryLiveEntry {
  liveDir: string;
  target: string;
  record: LiveAgentRecord | null;
}

const inFlightByKey = new Map<string, Set<number>>();
const liveMemoryByKey = new Map<string, InMemoryLiveEntry>();
const diskLastWriteByTarget = new Map<string, number>();
const pendingDiskWrites = new Map<string, { timer: NodeJS.Timeout; target: string; record: LiveAgentRecord | null }>();
const handoffsByDir = new Map<string, LiveAgentHandoffRecord[]>();
let nextCallSeq = 1;
let nextHandoffSeq = 1;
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

export function normalizeHarnessState(rawState: unknown): {
  executionState: LiveExecutionState;
  harnessState: HarnessAgentState;
} | null {
  const lower = typeof rawState === 'string' ? rawState.trim().toLowerCase().replace(/[\s-]+/g, '_') : '';
  if (!lower) return null;
  if (lower === 'executing' || lower === 'working' || lower === 'running') {
    return { executionState: 'executing', harnessState: 'working' };
  }
  if (lower === 'active') {
    return { executionState: 'active', harnessState: 'working' };
  }
  if (lower === 'waiting_for_user' || lower === 'waiting' || lower === 'hitl' || lower === 'awaiting_approval') {
    return { executionState: 'active', harnessState: 'waiting_for_user' };
  }
  if (lower === 'needs_look' || lower === 'error' || lower === 'failed' || lower === 'circuit_break') {
    return { executionState: 'active', harnessState: 'needs_look' };
  }
  if (lower === 'standby' || lower === 'idle' || lower === 'ready') {
    return { executionState: 'idle', harnessState: 'standby' };
  }
  return null;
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

function ttlForRecord(rec: Pick<LiveAgentRecord, 'state' | 'harness_state'>): number {
  if (rec.harness_state === 'waiting_for_user') return LIVE_WAITING_TTL_MS;
  if (rec.state === 'executing') return LIVE_EXECUTING_TTL_MS;
  return LIVE_ACTIVE_TTL_MS;
}

function safeFileSegment(value: string): string {
  return value.replace(/[^a-z0-9_-]/gi, '_').slice(0, 48) || 'session';
}

function heartbeatFilePath(pid: number, agent: string, liveDir: string = getLiveAgentsDir()): string {
  return path.join(liveDir, `${pid}_${safeFileSegment(agent)}.json`);
}

function persistTargetSync(target: string, record: LiveAgentRecord | null): void {
  diskLastWriteByTarget.set(target, Date.now());
  if (!record) {
    fs.rmSync(target, { force: true });
    return;
  }
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, target);
}

function scheduleDiskSync(target: string, record: LiveAgentRecord | null): void {
  const existingPending = pendingDiskWrites.get(target);
  if (existingPending) {
    clearTimeout(existingPending.timer);
    pendingDiskWrites.delete(target);
  }

  const nowMs = Date.now();
  const lastWriteMs = diskLastWriteByTarget.get(target) || 0;
  if (nowMs - lastWriteMs >= DISK_WRITE_COALESCE_MS) {
    persistTargetSync(target, record);
    return;
  }

  const delayMs = Math.max(15, DISK_WRITE_COALESCE_MS - (nowMs - lastWriteMs));
  const timer = setTimeout(() => {
    pendingDiskWrites.delete(target);
    try {
      persistTargetSync(target, record);
    } catch (err) {
      swallow(err, 'live_activity_state:flush_disk');
    }
  }, delayMs);
  if (typeof timer.unref === 'function') timer.unref();
  pendingDiskWrites.set(target, { timer, target, record });
}

export function flushPendingDiskWrites(): void {
  for (const [target, pending] of Array.from(pendingDiskWrites.entries())) {
    clearTimeout(pending.timer);
    pendingDiskWrites.delete(target);
    try {
      persistTargetSync(target, pending.record);
    } catch (err) {
      swallow(err, 'live_activity_state:flush_pending');
    }
  }
}

export function resetLiveActivityMemory(): void {
  for (const pending of pendingDiskWrites.values()) {
    clearTimeout(pending.timer);
  }
  pendingDiskWrites.clear();
  diskLastWriteByTarget.clear();
  liveMemoryByKey.clear();
  handoffsByDir.clear();
  inFlightByKey.clear();
}

function emitLiveEvent(ev: LiveActivityBusEvent): void {
  try {
    liveActivityEvents.emit('activity', ev);
    liveActivityEvents.emit(ev.type, ev);
  } catch (err) {
    swallow(err, 'live_activity_state:emit');
  }
}

export function recordLiveAgentState(opts: RecordLiveAgentOptions): boolean;
export function recordLiveAgentState(agent: string, state: HarnessAgentState | LiveExecutionState | string, meta?: RecordLiveAgentMeta): boolean;
export function recordLiveAgentState(
  agentOrOpts: string | RecordLiveAgentOptions,
  stateArg?: HarnessAgentState | LiveExecutionState | string,
  metaArg?: RecordLiveAgentMeta
): boolean {
  try {
    const opts: RecordLiveAgentOptions = typeof agentOrOpts === 'string'
      ? { ...metaArg, agent: agentOrOpts, state: stateArg || 'standby' }
      : agentOrOpts;

    if (!opts || typeof opts !== 'object') return false;
    const pid = Number.isInteger(opts.pid) && (opts.pid as number) > 0 ? (opts.pid as number) : process.pid;
    const normAgent = normalizeAgentName(opts.agent || '');
    if (!normAgent || isUnattributedAgent(normAgent) || !isCanonicalAgent(normAgent)) return false;

    const normalizedState = normalizeHarnessState(opts.state);
    if (!normalizedState) return false;

    const liveDir = getLiveAgentsDir();
    const target = heartbeatFilePath(pid, normAgent, liveDir);
    const memKey = `${liveDir}|${pid}|${normAgent}`;
    const nowMs = typeof opts.updatedAtMs === 'number' && opts.updatedAtMs > 0 ? opts.updatedAtMs : Date.now();

    if (normalizedState.executionState === 'idle') {
      liveMemoryByKey.set(memKey, { liveDir, target, record: null });
      scheduleDiskSync(target, null);
      emitLiveEvent({
        type: 'state',
        agent: normAgent,
        state: 'idle',
        harness_state: 'standby',
        tool: String(opts.tool || '').trim(),
        detail: String(opts.detail || opts.reason || '').trim(),
        timestamp_ms: nowMs
      });
      return true;
    }

    let existingRec: Partial<LiveAgentRecord> | null = liveMemoryByKey.get(memKey)?.record || null;
    if (!existingRec && fs.existsSync(target)) {
      try {
        existingRec = JSON.parse(fs.readFileSync(target, 'utf8')) as Partial<LiveAgentRecord>;
      } catch (err) {
        swallow(err, 'live_activity_state:read_existing');
      }
    }
    const existingPid = existingRec && Number(existingRec.pid || 0) === pid ? existingRec : null;
    const mergedSessionId = String(opts.sessionId || '').trim() || String(existingPid?.session_id || '').trim();
    const mergedWorkspace = String(opts.workspaceRoot || '').trim() || String(existingPid?.workspace_root || '').trim();
    const mergedClient = String(opts.client || '').trim().toLowerCase()
      || String(existingPid?.client || '').trim().toLowerCase()
      || 'antigravity';
    const resolvedStartedAt = typeof opts.startedAtMs === 'number' && opts.startedAtMs > 0
      ? (existingPid && Number(existingPid.in_flight || 0) > 0 && Number(existingPid.started_at_ms || 0) > 0
        ? Math.min(opts.startedAtMs, Number(existingPid.started_at_ms))
        : opts.startedAtMs)
      : (Number(existingPid?.started_at_ms || 0) || nowMs);

    const record: LiveAgentRecord = {
      pid,
      agent: normAgent,
      client: mergedClient,
      session_id: mergedSessionId,
      workspace_root: mergedWorkspace,
      tool: String(opts.tool || '').trim() || String(existingPid?.tool || '').trim(),
      state: normalizedState.executionState,
      harness_state: normalizedState.harnessState,
      detail: String(opts.detail || opts.reason || '').trim() || undefined,
      in_flight: Math.max(0, Number(opts.inFlight || 0)),
      started_at_ms: resolvedStartedAt,
      updated_at_ms: nowMs,
      source: String(opts.source || 'mcp').trim() || 'mcp'
    };

    liveMemoryByKey.set(memKey, { liveDir, target, record });
    scheduleDiskSync(target, record);
    emitLiveEvent({
      type: 'state',
      agent: normAgent,
      state: record.state,
      harness_state: record.harness_state,
      tool: record.tool,
      detail: record.detail,
      timestamp_ms: nowMs
    });
    return true;
  } catch (err) {
    swallow(err, 'live_activity_state:record');
    return false;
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
  if (!normAgent || isUnattributedAgent(normAgent) || !isCanonicalAgent(normAgent)) return null;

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

  emitLiveEvent({
    type: 'tool_begin',
    agent: normAgent,
    state: 'executing',
    harness_state: 'working',
    tool: String(opts.tool || ''),
    timestamp_ms: startedAtMs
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

export function endLiveToolExecution(
  token: LiveExecutionToken | null,
  settleToActive: boolean = true,
  outcome?: { needsLook?: boolean; waitingForUser?: boolean; detail?: string }
): void {
  if (!token) return;
  const set = inFlightByKey.get(token.key);
  if (set) {
    set.delete(token.callId);
    if (set.size === 0) {
      inFlightByKey.delete(token.key);
    }
  }
  const remaining = set ? set.size : 0;
  let nextState: LiveExecutionState | HarnessAgentState = remaining > 0
    ? 'executing'
    : (settleToActive ? 'active' : 'idle');
  if (remaining === 0 && outcome?.waitingForUser) {
    nextState = 'waiting_for_user';
  } else if (remaining === 0 && outcome?.needsLook) {
    nextState = 'needs_look';
  }

  const nowMs = Date.now();
  recordLiveAgentState({
    pid: token.pid,
    agent: token.agent,
    client: token.client,
    sessionId: token.sessionId,
    workspaceRoot: token.workspaceRoot,
    tool: token.tool,
    state: nextState,
    detail: outcome?.detail,
    inFlight: remaining,
    startedAtMs: token.startedAtMs,
    updatedAtMs: nowMs,
    source: token.source
  });

  emitLiveEvent({
    type: 'tool_end',
    agent: token.agent,
    state: remaining > 0 ? 'executing' : (settleToActive || outcome?.needsLook || outcome?.waitingForUser ? 'active' : 'idle'),
    harness_state: outcome?.waitingForUser ? 'waiting_for_user' : (outcome?.needsLook ? 'needs_look' : (remaining > 0 || settleToActive ? 'working' : 'standby')),
    tool: token.tool,
    detail: outcome?.detail,
    timestamp_ms: nowMs
  });
}

export function recordLiveAgentHandoff(
  fromAgent: string,
  toAgent: string,
  detail: string | { tool?: string; detail?: string; reason?: string; task_id?: string; timestampMs?: number } = ''
): LiveAgentHandoffRecord | null {
  const fromNorm = normalizeAgentName(fromAgent);
  const toNorm = normalizeAgentName(toAgent);
  if (
    !fromNorm || !toNorm || fromNorm === toNorm
    || isUnattributedAgent(fromNorm) || isUnattributedAgent(toNorm)
    || !isCanonicalAgent(fromNorm) || !isCanonicalAgent(toNorm)
  ) {
    return null;
  }

  const metaObj = typeof detail === 'string' ? { detail } : (detail || {});
  const nowMs = typeof metaObj.timestampMs === 'number' && metaObj.timestampMs > 0 ? metaObj.timestampMs : Date.now();
  const record: LiveAgentHandoffRecord = {
    id: `handoff_${nowMs.toString(36)}_${nextHandoffSeq++}`,
    from_agent: fromNorm,
    to_agent: toNorm,
    tool: String(metaObj.tool || toNorm).trim(),
    detail: String(metaObj.detail || metaObj.reason || `handoff to @${toNorm}`).trim().slice(0, 160),
    task_id: String(metaObj.task_id || '').trim(),
    timestamp: new Date(nowMs).toISOString(),
    timestamp_ms: nowMs
  };

  const liveDir = getLiveAgentsDir();
  const list = handoffsByDir.get(liveDir) || [];
  const pruned = list.filter((item) => (nowMs - item.timestamp_ms) <= HANDOFF_RETENTION_MS);
  pruned.push(record);
  if (pruned.length > MAX_HANDOFF_HISTORY) {
    pruned.splice(0, pruned.length - MAX_HANDOFF_HISTORY);
  }
  handoffsByDir.set(liveDir, pruned);

  emitLiveEvent({
    type: 'handoff',
    agent: toNorm,
    from_agent: fromNorm,
    to_agent: toNorm,
    tool: record.tool,
    detail: record.detail,
    timestamp_ms: nowMs
  });
  return record;
}

export function readLiveAgentHandoffs(nowMs: number = Date.now()): LiveAgentHandoffRecord[] {
  const liveDir = getLiveAgentsDir();
  const list = handoffsByDir.get(liveDir) || [];
  const valid = list.filter((item) => item.timestamp_ms > 0 && (nowMs - item.timestamp_ms) <= HANDOFF_RETENTION_MS);
  if (valid.length !== list.length) {
    if (valid.length === 0) handoffsByDir.delete(liveDir);
    else handoffsByDir.set(liveDir, valid);
  }
  return [...valid].sort((a, b) => b.timestamp_ms - a.timestamp_ms);
}

export function clearLiveAgentHandoffs(): void {
  handoffsByDir.delete(getLiveAgentsDir());
}

export function clearLiveAgentPid(pid: number = process.pid): void {
  try {
    for (const key of inFlightByKey.keys()) {
      if (key.startsWith(`${pid}:`)) inFlightByKey.delete(key);
    }
    const liveDir = getLiveAgentsDir();
    for (const [memKey, entry] of Array.from(liveMemoryByKey.entries())) {
      if (entry.liveDir === liveDir && entry.record?.pid === pid) {
        liveMemoryByKey.delete(memKey);
      }
    }
    for (const [target, pending] of Array.from(pendingDiskWrites.entries())) {
      if (path.dirname(target) === liveDir && path.basename(target).startsWith(`${pid}_`)) {
        clearTimeout(pending.timer);
        pendingDiskWrites.delete(target);
      }
    }
    if (!fs.existsSync(liveDir)) return;
    const prefix = `${pid}_`;
    for (const entry of fs.readdirSync(liveDir)) {
      if (entry.startsWith(prefix) && entry.endsWith('.json')) {
        fs.rmSync(path.join(liveDir, entry), { force: true });
      }
    }
  } catch (err) {
    swallow(err, 'live_activity_state:clear_pid');
  }
}

function normalizeReadRecord(parsed: Partial<LiveAgentRecord>): LiveAgentRecord | null {
  const pid = Number(parsed.pid || 0);
  const normAgent = normalizeAgentName(parsed.agent || '');
  if (!normAgent || isUnattributedAgent(normAgent)) return null;
  const parsedState: LiveExecutionState = parsed.state === 'executing' ? 'executing' : 'active';
  const parsedHarness = normalizeHarnessState(parsed.harness_state)?.harnessState
    || (parsedState === 'executing' ? 'working' : 'working');
  const updatedMs = Number(parsed.updated_at_ms || 0);
  return {
    pid,
    agent: normAgent,
    client: String(parsed.client || 'antigravity').trim().toLowerCase() || 'antigravity',
    session_id: String(parsed.session_id || ''),
    workspace_root: String(parsed.workspace_root || ''),
    tool: String(parsed.tool || ''),
    state: parsedState,
    harness_state: parsedHarness,
    detail: parsed.detail ? String(parsed.detail) : undefined,
    in_flight: Math.max(0, Number(parsed.in_flight || 0)),
    started_at_ms: Number(parsed.started_at_ms || updatedMs),
    updated_at_ms: updatedMs,
    source: String(parsed.source || 'mcp')
  };
}

function readOneHeartbeatFile(fullPath: string, nowMs: number): LiveAgentRecord | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as Partial<LiveAgentRecord>;
    const normalized = normalizeReadRecord(parsed);
    if (!normalized) return null;
    const ttl = ttlForRecord(normalized);
    const alive = normalized.pid > 0 && isPidAlive(normalized.pid);
    const fresh = normalized.updated_at_ms > 0 && (nowMs - normalized.updated_at_ms) <= ttl;

    if (!alive || !fresh) {
      try {
        fs.rmSync(fullPath, { force: true });
      } catch (rmErr) {
        swallow(rmErr, 'live_activity_state:prune');
      }
      return null;
    }
    return normalized;
  } catch (err) {
    swallow(err, 'live_activity_state:read_file');
    return null;
  }
}

export function readLiveAgentStates(nowMs: number = Date.now()): LiveAgentRecord[] {
  const liveDir = getLiveAgentsDir();
  const byFileKey = new Map<string, LiveAgentRecord>();

  if (fs.existsSync(liveDir)) {
    try {
      for (const name of fs.readdirSync(liveDir)) {
        if (!name.endsWith('.json')) continue;
        const fullPath = path.join(liveDir, name);
        const record = readOneHeartbeatFile(fullPath, nowMs);
        if (record) byFileKey.set(fullPath, record);
      }
    } catch (err) {
      swallow(err, 'live_activity_state:readdir');
    }
  }

  for (const [memKey, entry] of Array.from(liveMemoryByKey.entries())) {
    if (entry.liveDir !== liveDir) continue;
    const rec = entry.record;
    if (!rec) {
      byFileKey.delete(entry.target);
      if (!pendingDiskWrites.has(entry.target) && !fs.existsSync(entry.target)) {
        liveMemoryByKey.delete(memKey);
      }
      continue;
    }
    const ttl = ttlForRecord(rec);
    const alive = rec.pid > 0 && isPidAlive(rec.pid);
    const fresh = rec.updated_at_ms > 0 && (nowMs - rec.updated_at_ms) <= ttl;
    if (!alive || !fresh) {
      liveMemoryByKey.delete(memKey);
      byFileKey.delete(entry.target);
      continue;
    }
    byFileKey.set(entry.target, rec);
  }

  const active = Array.from(byFileKey.values());
  active.sort((a, b) => b.updated_at_ms - a.updated_at_ms);
  return active;
}
