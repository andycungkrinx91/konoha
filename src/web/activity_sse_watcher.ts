'use strict';

import * as fs from 'node:fs';
import * as db from '../db';
import * as liveActivity from '../live_activity_state';
import { swallow } from '../swallowed_error';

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
  nextDecayMs: number;
  lastBroadcastKey: string;
  lastDbBurstExpiryMs: number;
  lastDbBurstKey: string;
}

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
    parts.push(`${r.agent}:${r.state}:${r.in_flight}:${r.tool}:${r.updated_at_ms}`);
    agents.add(r.agent);
    const ttl = r.state === 'executing' ? liveActivity.LIVE_EXECUTING_TTL_MS : liveActivity.LIVE_ACTIVE_TTL_MS;
    const expiry = r.updated_at_ms + ttl;
    if (expiry < soonest) soonest = expiry;
  }
  return {
    key: parts.sort().join('|'),
    soonestExpiryMs: soonest === Number.MAX_SAFE_INTEGER ? 0 : soonest,
    agents: Array.from(agents)
  };
}

function parseBurstExpiryMs(rawTs: unknown): number {
  if (!rawTs) return 0;
  const text = String(rawTs);
  const normalizedTs = text.includes('T') || text.endsWith('Z') ? text : `${text.replace(' ', 'T')}Z`;
  const parsed = Date.parse(normalizedTs);
  return Number.isFinite(parsed) ? parsed + liveActivity.TOOL_CALL_LIVE_BURST_MS : 0;
}

function readDbRecentBurstCutoff(): { maxCallId: number; soonestBurstExpiryMs: number; taskKey: string } {
  try {
    const conn = db.getConnection(undefined, false);
    try {
      const latest = conn.prepare('SELECT MAX(id) AS max_id FROM tool_calls').get() as { max_id?: number } | undefined;
      const nowMs = Date.now();
      const burstSinceIso = new Date(nowMs - liveActivity.TOOL_CALL_LIVE_BURST_MS).toISOString().replace('T', ' ').slice(0, 19);
      const liveRows = conn.prepare(
        "SELECT id, timestamp FROM tool_calls WHERE REPLACE(SUBSTR(timestamp, 1, 19), 'T', ' ') >= ? ORDER BY id ASC LIMIT 20"
      ).all(burstSinceIso) as Array<{ id: number; timestamp?: string }>;
      const taskStat = conn.prepare(
        "SELECT COUNT(*) AS cnt, MAX(updated_at) AS max_upd, SUM(CASE WHEN status IN ('in_progress','remediating') THEN 1 ELSE 0 END) AS running_cnt FROM sdlc_tasks"
      ).get() as { cnt?: number; max_upd?: string; running_cnt?: number } | undefined;

      const soonest = liveRows.length > 0 ? parseBurstExpiryMs(liveRows[0].timestamp) : 0;
      return {
        maxCallId: Number(latest?.max_id || 0),
        soonestBurstExpiryMs: soonest,
        taskKey: `${Number(taskStat?.cnt || 0)}:${String(taskStat?.max_upd || '')}:${Number(taskStat?.running_cnt || 0)}`
      };
    } finally {
      conn.close();
    }
  } catch (err) {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) {
      swallow(err, 'activity_sse_watcher:read_db_burst');
    }
    return { maxCallId: 0, soonestBurstExpiryMs: 0, taskKey: '' };
  }
}

export function createActivitySseWatcher(
  ctx: SseWatcherContext,
  pollIntervalMs: number = 600
): ActivitySseWatcher {
  let pollTimer: NodeJS.Timeout | null = null;
  let debounceTimer: NodeJS.Timeout | null = null;
  let dirWatcher: fs.FSWatcher | null = null;
  let watchedDir: string = '';
  let started = false;

  const state: WatcherSnapshotState = {
    dbStamp: '',
    liveKey: '',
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
      dirWatcher = fs.watch(dir, () => scheduleCheck('live_agents_fs'));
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

  function scheduleCheck(reason: string): void {
    if (!started || ctx.sseClients.size === 0) return;
    if (debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      checkNow(reason);
    }, 45);
    if (typeof debounceTimer.unref === 'function') debounceTimer.unref();
  }

  function checkNow(reason: string = 'poll'): void {
    if (!started || ctx.sseClients.size === 0) return;
    ensureLiveDirWatcher();

    const nowMs = Date.now();
    const dbStamp = getDatabaseStamp();
    const liveRecords = liveActivity.readLiveAgentStates(nowMs);
    const liveFp = buildLiveFingerprint(liveRecords);

    const dbChanged = dbStamp !== state.dbStamp;
    const liveChanged = liveFp.key !== state.liveKey;
    const decayElapsed = state.nextDecayMs > 0 && nowMs >= state.nextDecayMs;

    if (!dbChanged && !liveChanged && !decayElapsed) return;

    if (dbChanged || decayElapsed) {
      const burstInfo = readDbRecentBurstCutoff();
      state.lastDbBurstExpiryMs = burstInfo.soonestBurstExpiryMs;
      state.lastDbBurstKey = `${burstInfo.maxCallId}:${burstInfo.taskKey}`;
    }

    state.dbStamp = dbStamp;
    state.liveKey = liveFp.key;

    const candidates: number[] = [];
    if (liveFp.soonestExpiryMs > nowMs) candidates.push(liveFp.soonestExpiryMs);
    if (state.lastDbBurstExpiryMs > nowMs) {
      candidates.push(state.lastDbBurstExpiryMs);
    }
    state.nextDecayMs = candidates.length > 0 ? Math.min(...candidates) + 100 : 0;

    const compositeKey = `${liveFp.key}|${state.lastDbBurstKey || dbStamp}`;
    if (compositeKey === state.lastBroadcastKey && !decayElapsed) return;
    state.lastBroadcastKey = compositeKey;

    try {
      ctx.broadcastEvent('agent_activity_updated', {
        reason: decayElapsed ? 'burst_decay' : reason,
        live_agents: liveFp.agents,
        active_count: liveRecords.length,
        timestamp: new Date(nowMs).toISOString()
      });
    } catch (err) {
      swallow(err, 'activity_sse_watcher:broadcast');
    }
  }

  function start(): void {
    if (started) return;
    started = true;
    const nowMs = Date.now();
    state.dbStamp = getDatabaseStamp();
    const initialLive = buildLiveFingerprint(liveActivity.readLiveAgentStates(nowMs));
    state.liveKey = initialLive.key;
    const initialBurst = readDbRecentBurstCutoff();
    state.lastBroadcastKey = `${initialLive.key}|${initialBurst.maxCallId}:${initialBurst.taskKey}`;

    ensureLiveDirWatcher();
    pollTimer = setInterval(() => checkNow('poll'), Math.max(150, pollIntervalMs));
    if (typeof pollTimer.unref === 'function') pollTimer.unref();
  }

  function stop(): void {
    started = false;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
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
