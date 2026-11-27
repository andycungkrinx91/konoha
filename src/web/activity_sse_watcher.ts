'use strict';

import * as fs from 'node:fs';
import * as db from '../db';
import * as liveActivity from '../live_activity_state';
import { swallow } from '../swallowed_error';
import { loadCanonicalAgents } from './controllers/activity_helpers';
import {
  buildCompactSseAgents,
  collectServerTelemetry,
  deriveOperationsSummary,
  resolveNinjaSquad,
  startServerTelemetryMonitor,
  stopServerTelemetryMonitor,
  type OperationsSummary
} from './controllers/activity_telemetry';

export type SseBroadcastFn = (event: string, data: unknown) => void;

export interface SseWatcherContext {
  sseClients: Set<unknown>;
  broadcastEvent: SseBroadcastFn;
}

export interface ActivitySseWatcher {
  start: () => void;
  stop: () => void;
  checkNow: (reason?: string) => void;
}

interface WatcherSnapshotState {
  dbStamp: string;
  liveKey: string;
  handoffKey: string;
  nextDecayMs: number;
  lastBroadcastKey: string;
  lastDbBurstExpiryMs: number;
  lastDbBurstKey: string;
}

const SERVER_METRICS_HEARTBEAT_MS = 2000;

function statSignature(filePath: string): string {
  try {
    const st = fs.statSync(filePath);
    return `${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'ENOENT') swallow(err, 'activity_sse_watcher:stat');
    return 'missing';
  }
}

function getDatabaseStamp(): string {
  const dbPath = db.DB_PATH || process.env.KONOHA_DB_PATH || '';
  if (!dbPath) return 'none';
  return `${statSignature(dbPath)}|${statSignature(`${dbPath}-wal`)}`;
}

function parseWindowExpiryMs(rawTs: unknown, windowMs: number): number {
  if (!rawTs) return 0;
  const text = String(rawTs);
  const normalizedTs = text.includes('T') || text.endsWith('Z') ? text : `${text.replace(' ', 'T')}Z`;
  const parsed = Date.parse(normalizedTs);
  return Number.isFinite(parsed) ? parsed + windowMs : 0;
}

function buildLiveFingerprint(records: liveActivity.LiveAgentRecord[]): {
  key: string;
  soonestExpiryMs: number;
  agents: string[];
} {
  if (!records.length) {
    return { key: 'none', soonestExpiryMs: 0, agents: [] };
  }
  const parts: string[] = [];
  const agents = new Set<string>();
  let soonest = Number.MAX_SAFE_INTEGER;
  for (const r of records) {
    parts.push(`${r.agent}:${r.state}:${r.harness_state}:${r.in_flight}:${r.tool}:${r.updated_at_ms}`);
    agents.add(r.agent);
    const ttl = r.harness_state === 'waiting_for_user'
      ? liveActivity.LIVE_WAITING_TTL_MS
      : (r.state === 'executing' ? liveActivity.LIVE_EXECUTING_TTL_MS : liveActivity.LIVE_ACTIVE_TTL_MS);
    const expiry = r.updated_at_ms + ttl;
    if (expiry < soonest) soonest = expiry;
  }
  return {
    key: parts.sort().join('|'),
    soonestExpiryMs: soonest === Number.MAX_SAFE_INTEGER ? 0 : soonest,
    agents: Array.from(agents)
  };
}

function buildHandoffFingerprint(handoffs: liveActivity.LiveAgentHandoffRecord[], nowMs: number): {
  key: string;
  soonestExpiryMs: number;
} {
  if (!handoffs.length) return { key: 'none', soonestExpiryMs: 0 };
  const parts: string[] = [];
  let soonest = Number.MAX_SAFE_INTEGER;
  for (const h of handoffs) {
    const active = (nowMs - h.timestamp_ms) <= liveActivity.TOOL_CALL_LIVE_BURST_MS;
    parts.push(`${h.id}:${active ? 1 : 0}`);
    const expiry = h.timestamp_ms + (active ? liveActivity.TOOL_CALL_LIVE_BURST_MS : liveActivity.HANDOFF_RETENTION_MS);
    if (expiry < soonest) soonest = expiry;
  }
  return {
    key: parts.join('|'),
    soonestExpiryMs: soonest === Number.MAX_SAFE_INTEGER ? 0 : soonest
  };
}

function readDbRecentBurstCutoff(): {
  maxCallId: number;
  soonestBurstExpiryMs: number;
  taskKey: string;
  sessionKey: string;
} {
  try {
    const conn = db.getConnection(undefined, false);
    try {
      const latest = conn.prepare('SELECT MAX(id) AS max_id FROM tool_calls').get() as { max_id?: number } | undefined;
      const nowMs = Date.now();
      const burstSinceIso = new Date(nowMs - liveActivity.TOOL_CALL_LIVE_BURST_MS).toISOString().replace('T', ' ').slice(0, 19);
      const sessSinceIso = new Date(nowMs - liveActivity.SESSION_LIVE_WINDOW_MS).toISOString().replace('T', ' ').slice(0, 19);
      const liveRows = conn.prepare(
        "SELECT id, timestamp FROM tool_calls WHERE REPLACE(SUBSTR(timestamp, 1, 19), 'T', ' ') >= ? ORDER BY id ASC LIMIT 20"
      ).all(burstSinceIso) as Array<{ id: number; timestamp?: string }>;
      const taskStat = conn.prepare(
        "SELECT COUNT(*) AS cnt, MAX(updated_at) AS max_upd, SUM(CASE WHEN status IN ('in_progress','remediating','pending_plan_approval','pending_human_signoff') THEN 1 ELSE 0 END) AS running_cnt FROM sdlc_tasks"
      ).get() as { cnt?: number; max_upd?: string; running_cnt?: number } | undefined;
      const sessStat = conn.prepare(
        'SELECT COUNT(*) AS cnt, MAX(last_active_at) AS max_ts FROM active_sessions'
      ).get() as { cnt?: number; max_ts?: string } | undefined;
      const liveSessions = conn.prepare(
        "SELECT last_active_at FROM active_sessions WHERE REPLACE(SUBSTR(last_active_at, 1, 19), 'T', ' ') >= ? ORDER BY last_active_at ASC LIMIT 20"
      ).all(sessSinceIso) as Array<{ last_active_at?: string }>;

      const expiryCandidates: number[] = [];
      if (liveRows.length > 0) {
        const exp = parseWindowExpiryMs(liveRows[0].timestamp, liveActivity.TOOL_CALL_LIVE_BURST_MS);
        if (exp > nowMs) expiryCandidates.push(exp);
      }
      if (liveSessions.length > 0) {
        const exp = parseWindowExpiryMs(liveSessions[0].last_active_at, liveActivity.SESSION_LIVE_WINDOW_MS);
        if (exp > nowMs) expiryCandidates.push(exp);
      }

      return {
        maxCallId: Number(latest?.max_id || 0),
        soonestBurstExpiryMs: expiryCandidates.length > 0 ? Math.min(...expiryCandidates) : 0,
        taskKey: `${Number(taskStat?.cnt || 0)}:${String(taskStat?.max_upd || '')}:${Number(taskStat?.running_cnt || 0)}`,
        sessionKey: `${Number(sessStat?.cnt || 0)}:${String(sessStat?.max_ts || '')}:${liveSessions.length}`
      };
    } finally {
      conn.close();
    }
  } catch (err) {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) {
      swallow(err, 'activity_sse_watcher:read_db_burst');
    }
    return { maxCallId: 0, soonestBurstExpiryMs: 0, taskKey: '', sessionKey: '' };
  }
}

function computeNextDecayMs(nowMs: number, expiries: number[]): number {
  const future = expiries.filter((val) => val > nowMs);
  return future.length > 0 ? Math.min(...future) + 100 : 0;
}

export function createActivitySseWatcher(
  ctx: SseWatcherContext,
  pollIntervalMs: number = 600,
  metricsIntervalMs: number = SERVER_METRICS_HEARTBEAT_MS
): ActivitySseWatcher {
  let pollTimer: NodeJS.Timeout | null = null;
  let metricsTimer: NodeJS.Timeout | null = null;
  let debounceTimer: NodeJS.Timeout | null = null;
  let dirWatcher: fs.FSWatcher | null = null;
  let watchedDir: string = '';
  let started = false;
  let sseSeq = 0;

  const state: WatcherSnapshotState = {
    dbStamp: '',
    liveKey: '',
    handoffKey: '',
    nextDecayMs: 0,
    lastBroadcastKey: '',
    lastDbBurstExpiryMs: 0,
    lastDbBurstKey: ''
  };

  function _resetDirWatcher(): void {
    if (!dirWatcher) return;
    try { dirWatcher.close(); } catch (closeErr) { swallow(closeErr, 'activity_sse_watcher:close_errored_dir_watch'); }
    dirWatcher = null;
    watchedDir = '';
  }

  function ensureLiveDirWatcher(): void {
    const dir = liveActivity.getLiveAgentsDir();
    if (dirWatcher && watchedDir === dir) return;
    if (dirWatcher) _resetDirWatcher();
    if (!fs.existsSync(dir)) return;
    try {
      dirWatcher = fs.watch(dir, () => scheduleCheck('live_agents_fs', 45));
      dirWatcher.on('error', (err) => {
        swallow(err, 'activity_sse_watcher:dir_watch_error');
        _resetDirWatcher();
      });
      if (typeof dirWatcher.unref === 'function') dirWatcher.unref();
      watchedDir = dir;
    } catch (err) {
      swallow(err, 'activity_sse_watcher:fs_watch');
    }
  }

  function buildLightweightOperations(liveRecords: liveActivity.LiveAgentRecord[]): OperationsSummary {
    const canonical = loadCanonicalAgents();
    const byAgent = new Map<string, liveActivity.LiveAgentRecord>();
    for (const rec of liveRecords) {
      if (!byAgent.has(rec.agent)) byAgent.set(rec.agent, rec);
    }
    const nodes = canonical.map((agent) => {
      const id = String(agent.id || '');
      const rec = byAgent.get(id);
      const squadMeta = resolveNinjaSquad(id);
      return {
        key: id,
        squad: squadMeta.squad,
        active: Boolean(rec),
        harness_state: rec ? rec.harness_state : 'standby'
      };
    });
    return deriveOperationsSummary(nodes, canonical.length);
  }

  function scheduleCheck(reason: string, delayMs: number = 25): void {
    if (!started || ctx.sseClients.size === 0) return;
    if (debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      checkNow(reason);
    }, delayMs);
    if (typeof debounceTimer.unref === 'function') debounceTimer.unref();
  }

  const onLiveBusEvent = (ev: liveActivity.LiveActivityBusEvent): void => {
    scheduleCheck(ev?.type ? `live_bus:${ev.type}` : 'live_bus', 5);
  };

  function emitMetricsHeartbeat(): void {
    if (!started || ctx.sseClients.size === 0) return;
    try {
      const liveRecords = liveActivity.readLiveAgentStates(Date.now());
      const operations = buildLightweightOperations(liveRecords);
      const server = collectServerTelemetry(ctx.sseClients.size);
      sseSeq += 1;
      ctx.broadcastEvent('server_metrics_updated', {
        seq: sseSeq,
        timestamp: new Date().toISOString(),
        operations,
        server
      });
    } catch (err) {
      swallow(err, 'activity_sse_watcher:metrics_heartbeat');
    }
  }

  function checkNow(reason: string = 'poll'): void {
    if (!started || ctx.sseClients.size === 0) return;
    ensureLiveDirWatcher();

    const nowMs = Date.now();
    const dbStamp = getDatabaseStamp();
    const liveRecords = liveActivity.readLiveAgentStates(nowMs);
    const liveFp = buildLiveFingerprint(liveRecords);
    const handoffs = liveActivity.readLiveAgentHandoffs(nowMs);
    const handoffFp = buildHandoffFingerprint(handoffs, nowMs);

    const dbChanged = dbStamp !== state.dbStamp;
    const liveChanged = liveFp.key !== state.liveKey;
    const handoffChanged = handoffFp.key !== state.handoffKey;
    const decayElapsed = state.nextDecayMs > 0 && nowMs >= state.nextDecayMs;

    if (!dbChanged && !liveChanged && !handoffChanged && !decayElapsed) return;

    if (dbChanged || decayElapsed) {
      const burstInfo = readDbRecentBurstCutoff();
      state.lastDbBurstExpiryMs = burstInfo.soonestBurstExpiryMs;
      state.lastDbBurstKey = `${burstInfo.maxCallId}:${burstInfo.taskKey}:${burstInfo.sessionKey}`;
    }

    state.dbStamp = dbStamp;
    state.liveKey = liveFp.key;
    state.handoffKey = handoffFp.key;
    state.nextDecayMs = computeNextDecayMs(nowMs, [
      liveFp.soonestExpiryMs,
      handoffFp.soonestExpiryMs,
      state.lastDbBurstExpiryMs
    ]);

    const compositeKey = `${liveFp.key}|${handoffFp.key}|${state.lastDbBurstKey || dbStamp}`;
    if (compositeKey === state.lastBroadcastKey && !decayElapsed) return;
    state.lastBroadcastKey = compositeKey;

    try {
      const { getLiveActivitySnapshot } = require('./controllers/activity_controller') as typeof import('./controllers/activity_controller');
      const snapshot = getLiveActivitySnapshot({ windowMinutes: 60, limit: 40, activeConnections: ctx.sseClients.size });
      const agentNodes = snapshot.graph.nodes.filter((n) => n.type === 'agent');
      sseSeq += 1;
      ctx.broadcastEvent('agent_activity_updated', {
        seq: sseSeq,
        reason: decayElapsed ? 'burst_decay' : reason,
        live_agents: liveFp.agents,
        active_count: liveRecords.length,
        agents: buildCompactSseAgents(agentNodes),
        operations: snapshot.operations,
        handoffs: snapshot.handoffs,
        server: snapshot.server,
        timestamp: snapshot.timestamp
      });
    } catch (err) {
      swallow(err, 'activity_sse_watcher:broadcast');
    }
  }

  function start(): void {
    if (started) return;
    started = true;
    startServerTelemetryMonitor();
    const nowMs = Date.now();
    state.dbStamp = getDatabaseStamp();
    const initialLive = buildLiveFingerprint(liveActivity.readLiveAgentStates(nowMs));
    const initialHandoffs = buildHandoffFingerprint(liveActivity.readLiveAgentHandoffs(nowMs), nowMs);
    state.liveKey = initialLive.key;
    state.handoffKey = initialHandoffs.key;
    const initialBurst = readDbRecentBurstCutoff();
    state.lastDbBurstExpiryMs = initialBurst.soonestBurstExpiryMs;
    state.lastDbBurstKey = `${initialBurst.maxCallId}:${initialBurst.taskKey}:${initialBurst.sessionKey}`;
    state.lastBroadcastKey = `${initialLive.key}|${initialHandoffs.key}|${state.lastDbBurstKey}`;
    state.nextDecayMs = computeNextDecayMs(nowMs, [
      initialLive.soonestExpiryMs,
      initialHandoffs.soonestExpiryMs,
      state.lastDbBurstExpiryMs
    ]);

    liveActivity.liveActivityEvents.on('activity', onLiveBusEvent);
    ensureLiveDirWatcher();
    pollTimer = setInterval(() => checkNow('poll'), Math.max(150, pollIntervalMs));
    if (typeof pollTimer.unref === 'function') pollTimer.unref();

    metricsTimer = setInterval(() => emitMetricsHeartbeat(), Math.max(500, metricsIntervalMs));
    if (typeof metricsTimer.unref === 'function') metricsTimer.unref();
  }

  function stop(): void {
    started = false;
    liveActivity.liveActivityEvents.off('activity', onLiveBusEvent);
    stopServerTelemetryMonitor();
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (metricsTimer) {
      clearInterval(metricsTimer);
      metricsTimer = null;
    }
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (dirWatcher) {
      try { dirWatcher.close(); } catch (err) { swallow(err, 'activity_sse_watcher:stop_dir_watch'); }
      dirWatcher = null;
      watchedDir = '';
    }
  }

  return { start, stop, checkNow };
}
