/**
 * Realtime Agent Activity SSE stream & coalesced snapshot controller.
 * Keeps Konoha Village synchronized with `/api/v1/events` (`agent_activity_updated`)
 * and `/api/v1/activity/live` without clobbering inspector selection or allowing
 * out-of-order HTTP responses to overwrite newer live states.
 */

export type ActivityStreamStatus = 'connecting' | 'connected' | 'reconnecting' | 'offline';

export interface SseActivityEvent {
  reason?: string;
  live_agents?: string[];
  active_count?: number;
  timestamp?: string;
  seq?: number;
}

export interface ActivityEventSourceLike {
  readyState: number;
  onopen: ((ev?: any) => void) | null;
  onerror: ((ev?: any) => void) | null;
  addEventListener: (type: string, listener: (ev: any) => void) => void;
  close: () => void;
}

export interface ActivityRealtimeOptions {
  fetchSnapshot: () => Promise<any>;
  onSnapshot: (snapshot: any) => void;
  onSseHint?: (event: SseActivityEvent) => void;
  onStreamStatus?: (status: ActivityStreamStatus, errorMessage: string) => void;
  eventsUrl?: string;
  pollMs?: number;
  maxReconnectDelayMs?: number;
  createEventSource?: (url: string) => ActivityEventSourceLike;
  targetWindow?: Window | null;
  targetDocument?: Document | null;
}

export interface ActivityRealtimeController {
  start: () => void;
  refresh: (reason?: string) => Promise<void>;
  reconnect: () => void;
  destroy: () => void;
}

const ES_CLOSED = 2;

function normalizeAgentKey(raw: unknown): string {
  return String(raw || '').trim().toLowerCase().replace(/^@+/, '').replace(/^agent:/, '');
}

export function parseSseActivityPayload(raw: unknown): SseActivityEvent | null {
  if (raw && typeof raw === 'object') return raw as SseActivityEvent;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' ? (parsed as SseActivityEvent) : null;
  } catch {
    return null;
  }
}

/**
 * Applies an optimistic live-state delta from `event: agent_activity_updated`
 * onto the current snapshot before the follow-up `/api/v1/activity/live` fetch resolves.
 * Preserves existing node metadata and only decays agents whose heartbeat/burst cleared.
 */
export function applySseActivityHint(snapshot: any, payload: SseActivityEvent | null): any {
  if (!snapshot?.graph?.nodes || !Array.isArray(snapshot.graph.nodes)) return snapshot;
  if (!payload || !Array.isArray(payload.live_agents)) return snapshot;

  const liveSet = new Set(payload.live_agents.map(normalizeAgentKey).filter(Boolean));
  const reason = String(payload.reason || '').toLowerCase();
  const isFsHeartbeatUpdate = reason === 'live_agents_fs' || reason === 'poll';
  const isFullDecay = reason === 'burst_decay' && Number(payload.active_count || 0) === 0 && liveSet.size === 0;

  let changed = false;
  const nextNodes = snapshot.graph.nodes.map((node: any) => {
    if (!node || node.type !== 'agent') return node;
    const key = normalizeAgentKey(node.key || node.id);
    if (!key) return node;

    if (liveSet.has(key)) {
      const nextStatus = node.status === 'standby' || !node.status ? 'executing' : node.status;
      if (node.active === true && node.working === true && node.status === nextStatus) return node;
      changed = true;
      return {
        ...node,
        active: true,
        working: true,
        status: nextStatus,
        execution_status: 'running',
        last_active_at: payload.timestamp || node.last_active_at
      };
    }

    const hadHeartbeat = Boolean(node.live_source) || Number(node.in_flight || 0) > 0;
    if ((isFullDecay || (isFsHeartbeatUpdate && hadHeartbeat)) && (node.active || node.working)) {
      changed = true;
      return {
        ...node,
        active: false,
        working: false,
        status: 'standby',
        in_flight: 0,
        live_source: undefined,
        execution_status: node.execution_status === 'running' ? 'paused' : node.execution_status
      };
    }
    return node;
  });

  if (!changed) return snapshot;

  const activeAgents = nextNodes.filter((n: any) => n?.type === 'agent' && (n.working === true || n.active === true));
  const activeAgentKeys = activeAgents.map((n: any) => normalizeAgentKey(n.key || n.id)).filter(Boolean);
  const prevSummary = snapshot.summary || {};

  return {
    ...snapshot,
    timestamp: payload.timestamp || snapshot.timestamp,
    summary: {
      ...prevSummary,
      active_agents: activeAgents.length,
      active_live_agents: activeAgents.length,
      live_agents: activeAgentKeys,
      runtime_state: activeAgents.length > 0 ? 'executing' : 'standby'
    },
    graph: {
      ...snapshot.graph,
      nodes: nextNodes
    }
  };
}

function createCoalescedSnapshotRunner(
  options: Pick<ActivityRealtimeOptions, 'fetchSnapshot' | 'onSnapshot'>,
  isDestroyed: () => boolean,
  onError: (message: string) => void
): (reason?: string) => Promise<void> {
  let inFlight = false;
  let queuedRefresh = false;
  let reqSeq = 0;
  let latestAppliedSeq = 0;

  async function refresh(_reason = 'manual'): Promise<void> {
    if (isDestroyed()) return;
    if (inFlight) {
      queuedRefresh = true;
      return;
    }
    inFlight = true;
    const mySeq = ++reqSeq;
    try {
      const res = await options.fetchSnapshot();
      if (!isDestroyed() && res && res.ok && mySeq >= latestAppliedSeq) {
        latestAppliedSeq = mySeq;
        options.onSnapshot(res);
      }
    } catch (err) {
      if (!isDestroyed()) {
        onError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      inFlight = false;
      if (!isDestroyed() && queuedRefresh) {
        queuedRefresh = false;
        void refresh('coalesced');
      }
    }
  }

  return refresh;
}

function attachActivityStreamHandlers(
  es: ActivityEventSourceLike,
  isCurrent: () => boolean,
  callbacks: {
    onConnected: () => void;
    onActivityEvent: (raw: unknown) => void;
    onRefresh: (reason: string) => void;
    onTokenRotated: () => void;
    onError: (closed: boolean) => void;
  }
): void {
  const handleConnected = () => {
    if (isCurrent()) callbacks.onConnected();
  };
  es.onopen = handleConnected;
  es.addEventListener('connected', handleConnected);
  es.addEventListener('agent_activity_updated', (ev: any) => {
    if (isCurrent()) callbacks.onActivityEvent(ev?.data);
  });
  es.addEventListener('sdlc_updated', () => {
    if (isCurrent()) callbacks.onRefresh('sse_sdlc');
  });
  es.addEventListener('agents_updated', () => {
    if (isCurrent()) callbacks.onRefresh('sse_agents');
  });
  es.addEventListener('token_rotated', () => {
    if (isCurrent()) callbacks.onTokenRotated();
  });
  es.onerror = () => {
    if (isCurrent()) callbacks.onError(es.readyState === ES_CLOSED);
  };
}

export function createActivityRealtimeController(options: ActivityRealtimeOptions): ActivityRealtimeController {
  const eventsUrl = options.eventsUrl || '/api/v1/events';
  const pollMs = Math.max(500, options.pollMs ?? 4500);
  const maxReconnectDelayMs = Math.max(1000, options.maxReconnectDelayMs ?? 10000);
  const win = options.targetWindow !== undefined ? options.targetWindow : (typeof window !== 'undefined' ? window : null);
  const doc = options.targetDocument !== undefined ? options.targetDocument : (typeof document !== 'undefined' ? document : null);

  let destroyed = false;
  let eventSource: ActivityEventSourceLike | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;

  const setStatus = (status: ActivityStreamStatus, errorMessage = '') => {
    if (!destroyed) options.onStreamStatus?.(status, errorMessage);
  };

  const refresh = createCoalescedSnapshotRunner(options, () => destroyed, (msg) => setStatus('reconnecting', msg));

  function clearReconnectTimer() {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function closeEventSource() {
    if (!eventSource) return;
    try { eventSource.close(); } catch { /* ignore teardown errors */ }
    eventSource = null;
  }

  function scheduleReconnect(reasonMsg = '') {
    if (destroyed || reconnectTimer !== null) return;
    const delay = Math.min(maxReconnectDelayMs, 1000 * Math.pow(2, reconnectAttempt));
    reconnectAttempt = Math.min(reconnectAttempt + 1, 6);
    setStatus('reconnecting', reasonMsg);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!destroyed) connectEventSource();
    }, delay);
  }

  function connectEventSource() {
    if (destroyed) return;
    clearReconnectTimer();
    closeEventSource();

    let es: ActivityEventSourceLike | null = null;
    try {
      es = options.createEventSource
        ? options.createEventSource(eventsUrl)
        : (typeof EventSource !== 'undefined' ? new EventSource(eventsUrl, { withCredentials: true }) : null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      scheduleReconnect(`Live activity stream failed to connect: ${msg}`);
      return;
    }
    if (!es) {
      setStatus('offline', '');
      return;
    }

    eventSource = es;
    setStatus(reconnectAttempt > 0 ? 'reconnecting' : 'connecting', '');

    attachActivityStreamHandlers(es, () => !destroyed && eventSource === es, {
      onConnected: () => {
        const wasReconnect = reconnectAttempt > 0;
        reconnectAttempt = 0;
        clearReconnectTimer();
        setStatus('connected', '');
        if (wasReconnect) void refresh('sse_reconnected');
      },
      onActivityEvent: (rawData) => {
        const parsed = parseSseActivityPayload(rawData);
        if (parsed && options.onSseHint) options.onSseHint(parsed);
        void refresh('sse_activity');
      },
      onRefresh: (reason) => { void refresh(reason); },
      onTokenRotated: () => {
        reconnectAttempt = 0;
        closeEventSource();
        scheduleReconnect('');
        void refresh('token_rotated');
      },
      onError: (closed) => {
        setStatus('reconnecting', '');
        if (closed) {
          closeEventSource();
          scheduleReconnect('');
        }
      }
    });
  }

  const handleOnline = () => {
    if (destroyed) return;
    reconnectAttempt = 0;
    void refresh('online');
    if (!eventSource || eventSource.readyState === ES_CLOSED) connectEventSource();
  };

  const handleAuthRefreshed = () => {
    if (destroyed) return;
    reconnectAttempt = 0;
    connectEventSource();
    void refresh('auth_refreshed');
  };

  const handleVisibilityChange = () => {
    if (destroyed || !doc || doc.visibilityState !== 'visible') return;
    void refresh('visibility');
    if (!eventSource || eventSource.readyState === ES_CLOSED) {
      reconnectAttempt = 0;
      connectEventSource();
    }
  };

  return {
    start() {
      if (destroyed) return;
      void refresh('initial');
      pollTimer = setInterval(() => { void refresh('poll'); }, pollMs);
      connectEventSource();
      win?.addEventListener('online', handleOnline);
      win?.addEventListener('konoha:auth-refreshed', handleAuthRefreshed);
      doc?.addEventListener('visibilitychange', handleVisibilityChange);
    },
    refresh,
    reconnect() {
      if (destroyed) return;
      reconnectAttempt = 0;
      connectEventSource();
      void refresh('manual_reconnect');
    },
    destroy() {
      destroyed = true;
      clearReconnectTimer();
      if (pollTimer !== null) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      closeEventSource();
      win?.removeEventListener('online', handleOnline);
      win?.removeEventListener('konoha:auth-refreshed', handleAuthRefreshed);
      doc?.removeEventListener('visibilitychange', handleVisibilityChange);
    }
  };
}
