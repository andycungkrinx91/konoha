/**
 * Realtime Agent Activity SSE stream & coalesced snapshot controller.
 * Keeps Konoha Village synchronized with `/api/v1/events` (`agent_activity_updated`)
 * and `/api/v1/activity/live` without clobbering inspector selection or allowing
 * out-of-order HTTP responses to overwrite newer live states.
 */

export type ActivityStreamStatus = 'connecting' | 'connected' | 'reconnecting' | 'offline';

export interface SseServerMetricsEvent {
  seq?: number;
  cpu_pct?: number;
  rss_mb?: number;
  heap_mb?: number;
  delay_ms?: number;
  active_connections?: number;
  timestamp?: string;
  server?: Omit<SseServerMetricsEvent, 'server' | 'operations'>;
  operations?: Record<string, any>;
}

export interface SseActivityEvent {
  reason?: string;
  live_agents?: string[];
  active_count?: number;
  timestamp?: string;
  seq?: number;
  full_state?: boolean;
  operations?: Record<string, unknown>;
  server?: SseServerMetricsEvent;
  handoffs?: Array<Record<string, unknown>>;
  graph?: { nodes?: Array<Record<string, unknown>>; edges?: Array<Record<string, unknown>> };
  summary?: Record<string, unknown>;
}

export interface LiveActivityNodeLike {
  id?: string;
  key?: string;
  type?: string;
  active?: boolean;
  working?: boolean;
  status?: string;
  execution_status?: string;
  last_active_at?: string;
  live_source?: string;
  in_flight?: number;
}

export interface LiveActivitySnapshot {
  ok?: boolean;
  timestamp?: string;
  operations?: Record<string, unknown>;
  server?: SseServerMetricsEvent | Record<string, unknown>;
  handoffs?: ReadonlyArray<unknown>;
  graph?: { nodes?: ReadonlyArray<LiveActivityNodeLike>; edges?: ReadonlyArray<unknown> };
  summary?: Record<string, unknown>;
}

export interface ActivityEventSourceLike {
  readyState: number;
  onopen: (() => void) | null;
  onerror: (() => void) | null;
  addEventListener(type: string, listener: (ev: unknown) => void): void;
  close(): void;
}

export interface ActivityRealtimeOptions<TSnap = LiveActivitySnapshot> {
  fetchSnapshot: () => Promise<TSnap | null>;
  onSnapshot: (snapshot: TSnap) => void;
  onSseHint?: (event: SseActivityEvent) => void;
  onServerMetrics?: (metrics: SseServerMetricsEvent) => void;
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

export function applyServerMetricsUpdate<T extends LiveActivitySnapshot | null | undefined>(
  snapshot: T,
  metrics: SseServerMetricsEvent | null
): T {
  if (!snapshot || !metrics || typeof metrics !== 'object') return snapshot;
  const serverPayload = metrics.server && typeof metrics.server === 'object' ? metrics.server : metrics;
  const prevServer = snapshot.server && typeof snapshot.server === 'object' ? snapshot.server : {};
  return {
    ...snapshot,
    server: {
      ...prevServer,
      ...serverPayload
    },
    operations: metrics.operations && typeof metrics.operations === 'object'
      ? { ...snapshot.operations, ...metrics.operations }
      : snapshot.operations
  };
}

/**
 * Applies an optimistic live-state delta from `event: agent_activity_updated`
 * onto the current snapshot before the follow-up `/api/v1/activity/live` fetch resolves.
 * Preserves existing node metadata and merges rich SSE operations/server/handoffs fields when present.
 */
export function applySseActivityHint<T extends LiveActivitySnapshot | null | undefined>(
  snapshot: T,
  payload: SseActivityEvent | null
): T {
  if (!snapshot?.graph?.nodes || !Array.isArray(snapshot.graph.nodes)) return snapshot;
  if (!payload || typeof payload !== 'object') return snapshot;

  const hasLiveAgents = Array.isArray(payload.live_agents);
  const hasRichFields = Boolean(payload.operations || payload.server || payload.handoffs);
  if (!hasLiveAgents && !hasRichFields) return snapshot;

  const liveSet = new Set((payload.live_agents || []).map(normalizeAgentKey).filter(Boolean));
  const reason = String(payload.reason || '').toLowerCase();
  const isFsHeartbeatUpdate = reason === 'live_agents_fs' || reason === 'poll';
  const isFullDecay = reason === 'burst_decay' && Number(payload.active_count || 0) === 0 && liveSet.size === 0;

  let changed = hasRichFields;
  const nextNodes = hasLiveAgents
    ? snapshot.graph.nodes.map((node) => {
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
      })
    : snapshot.graph.nodes;

  if (!changed) return snapshot;

  const activeAgents = nextNodes.filter((n) => n?.type === 'agent' && (n.working === true || n.active === true));
  const activeAgentKeys = activeAgents.map((n) => normalizeAgentKey(n.key || n.id)).filter(Boolean);
  const prevSummary = snapshot.summary || {};

  return {
    ...snapshot,
    timestamp: payload.timestamp || snapshot.timestamp,
    operations: payload.operations ? { ...snapshot.operations, ...payload.operations } : snapshot.operations,
    server: payload.server ? { ...snapshot.server, ...payload.server } : snapshot.server,
    handoffs: Array.isArray(payload.handoffs) ? payload.handoffs : snapshot.handoffs,
    summary: {
      ...prevSummary,
      ...payload.summary,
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

function createCoalescedSnapshotRunner<TSnap extends LiveActivitySnapshot>(
  options: Pick<ActivityRealtimeOptions<TSnap>, 'fetchSnapshot' | 'onSnapshot'>,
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
    onConnected: (raw?: unknown) => void;
    onActivityEvent: (raw: unknown) => void;
    onServerMetricsEvent: (raw: unknown) => void;
    onRefresh: (reason: string) => void;
    onTokenRotated: () => void;
    onError: (closed: boolean) => void;
  }
): void {
  es.onopen = () => {
    if (isCurrent()) callbacks.onConnected();
  };
  es.addEventListener('connected', (ev) => {
    if (isCurrent()) callbacks.onConnected((ev as { data?: unknown })?.data);
  });
  es.addEventListener('agent_activity_updated', (ev) => {
    if (isCurrent()) callbacks.onActivityEvent((ev as { data?: unknown })?.data);
  });
  es.addEventListener('server_metrics_updated', (ev) => {
    if (isCurrent()) callbacks.onServerMetricsEvent((ev as { data?: unknown })?.data);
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

function bindWindowLifecycleListeners(
  win: Window | null,
  doc: Document | null,
  handlers: { onOnline: () => void; onAuthRefreshed: () => void; onVisible: () => void }
): () => void {
  const handleVisibility = () => {
    if (doc && doc.visibilityState === 'visible') handlers.onVisible();
  };
  win?.addEventListener('online', handlers.onOnline);
  win?.addEventListener('konoha:auth-refreshed', handlers.onAuthRefreshed);
  doc?.addEventListener('visibilitychange', handleVisibility);
  return () => {
    win?.removeEventListener('online', handlers.onOnline);
    win?.removeEventListener('konoha:auth-refreshed', handlers.onAuthRefreshed);
    doc?.removeEventListener('visibilitychange', handleVisibility);
  };
}

function wrapBrowserEventSource(raw: EventSource): ActivityEventSourceLike {
  return {
    get readyState() {
      return raw.readyState;
    },
    get onopen() {
      return raw.onopen ? () => raw.onopen?.call(raw, new Event('open')) : null;
    },
    set onopen(handler: (() => void) | null) {
      raw.onopen = handler ? () => handler() : null;
    },
    get onerror() {
      return raw.onerror ? () => raw.onerror?.call(raw, new Event('error')) : null;
    },
    set onerror(handler: (() => void) | null) {
      raw.onerror = handler ? () => handler() : null;
    },
    addEventListener(type: string, listener: (ev: unknown) => void) {
      raw.addEventListener(type, (ev: Event) => listener(ev));
    },
    close() {
      raw.close();
    }
  };
}

export function createActivityRealtimeController<TSnap extends LiveActivitySnapshot = LiveActivitySnapshot>(options: ActivityRealtimeOptions<TSnap>): ActivityRealtimeController {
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
  let unbindLifecycle: (() => void) | null = null;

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
        : (typeof EventSource !== 'undefined' ? wrapBrowserEventSource(new EventSource(eventsUrl, { withCredentials: true })) : null);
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
      onConnected: (rawData) => {
        const wasReconnect = reconnectAttempt > 0;
        reconnectAttempt = 0;
        clearReconnectTimer();
        setStatus('connected', '');
        const parsed = parseSseActivityPayload(rawData);
        if (parsed?.server && options.onServerMetrics) options.onServerMetrics(parsed.server);
        if (wasReconnect) void refresh('sse_reconnected');
      },
      onActivityEvent: (rawData) => {
        const parsed = parseSseActivityPayload(rawData);
        if (parsed?.server && options.onServerMetrics) options.onServerMetrics(parsed.server);
        if (parsed && options.onSseHint) options.onSseHint(parsed);
        if (parsed?.full_state === true && Array.isArray(parsed.graph?.nodes)) {
          const fullSnap: LiveActivitySnapshot = { ok: true, ...parsed };
          options.onSnapshot(fullSnap as TSnap);
          return;
        }
        void refresh('sse_activity');
      },
      onServerMetricsEvent: (rawData) => {
        const parsed = parseSseActivityPayload(rawData) as SseServerMetricsEvent | null;
        if (parsed && options.onServerMetrics) options.onServerMetrics(parsed);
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

  return {
    start() {
      if (destroyed) return;
      void refresh('initial');
      pollTimer = setInterval(() => { void refresh('poll'); }, pollMs);
      connectEventSource();
      unbindLifecycle = bindWindowLifecycleListeners(win, doc, {
        onOnline: () => {
          if (destroyed) return;
          reconnectAttempt = 0;
          void refresh('online');
          if (!eventSource || eventSource.readyState === ES_CLOSED) connectEventSource();
        },
        onAuthRefreshed: () => {
          if (destroyed) return;
          reconnectAttempt = 0;
          connectEventSource();
          void refresh('auth_refreshed');
        },
        onVisible: () => {
          if (destroyed) return;
          void refresh('visibility');
          if (!eventSource || eventSource.readyState === ES_CLOSED) {
            reconnectAttempt = 0;
            connectEventSource();
          }
        }
      });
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
      if (unbindLifecycle) {
        unbindLifecycle();
        unbindLifecycle = null;
      }
    }
  };
}
