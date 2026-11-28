'use strict';

import { monitorEventLoopDelay } from 'node:perf_hooks';
import {
  liveActivityState,
  swallow,
  type HarnessAgentState,
  type LiveAgentHandoffRecord
} from '@konoha/kernel';
const { TOOL_CALL_LIVE_BURST_MS, readLiveAgentHandoffs } = liveActivityState;
import { normalizeAgentId, parseTimestampMs } from './activity_helpers';

export type NinjaSquadId = 'command' | 'engineering' | 'intel' | 'security';
export type LiveAgentHandoffSnapshot = LiveAgentHandoffRecord & { active: boolean };

export interface SquadMeta {
  squad: NinjaSquadId;
  island: NinjaSquadId;
  island_label: string;
}

export interface OperationsSummary {
  working: number;
  waiting_for_user: number;
  needs_look: number;
  standby: number;
  team_load: number;
  total_agents: number;
}

export interface ServerTelemetryMetrics {
  cpu_pct: number;
  rss_mb: number;
  heap_mb: number;
  delay_ms: number;
  active_connections: number;
}

export interface CompactSseAgentState {
  id: string;
  squad: NinjaSquadId;
  island: NinjaSquadId;
  status: string;
  harness_state: HarnessAgentState;
  active: boolean;
  tool: string | null;
}

const SQUAD_LABELS: Record<NinjaSquadId, string> = {
  command: 'Command Center',
  engineering: 'Engineering & Labs',
  intel: 'Intel & Scout Courtyard',
  security: 'Security & Gate Perimeter'
};

const NINJA_SQUAD_LOOKUP: Record<string, NinjaSquadId> = {
  sannin: 'command',
  kage: 'command',
  'tokubetsu-jonin': 'command',
  tokubetsu: 'command',
  anbu: 'engineering',
  jonin: 'engineering',
  yamanaka: 'engineering',
  chunin: 'intel',
  genin: 'intel',
  akatsuki: 'security'
};

const WAITING_TASK_STATUSES = new Set(['pending_plan_approval', 'pending_human_signoff', 'awaiting-approval']);
const ERROR_TASK_STATUSES = new Set(['failed', 'error']);
const RECENT_TASK_WINDOW_MS = 30 * 60 * 1000;

let loopMonitor: ReturnType<typeof monitorEventLoopDelay> | null = null;
let lastCpuUsage: NodeJS.CpuUsage | null = null;
let lastHrtimeNs: bigint | null = null;

export function resolveNinjaSquad(rawAgent: unknown): SquadMeta {
  const agentId = normalizeAgentId(rawAgent);
  const canonicalKey = agentId === 'tokubetsu' ? 'tokubetsu-jonin' : agentId;
  const squad: NinjaSquadId = NINJA_SQUAD_LOOKUP[canonicalKey] || 'command';
  return {
    squad,
    island: squad,
    island_label: SQUAD_LABELS[squad]
  };
}

export function startServerTelemetryMonitor(): void {
  if (!loopMonitor) {
    try {
      const histogram = monitorEventLoopDelay({ resolution: 20 });
      histogram.enable();
      loopMonitor = histogram;
    } catch (err) {
      swallow(err, 'activity_telemetry:start_loop_monitor');
    }
  }
  if (!lastCpuUsage) {
    lastCpuUsage = process.cpuUsage();
    lastHrtimeNs = process.hrtime.bigint();
  }
}

export function stopServerTelemetryMonitor(): void {
  if (loopMonitor) {
    try {
      loopMonitor.disable();
    } catch (err) {
      swallow(err, 'activity_telemetry:stop_loop_monitor');
    }
    loopMonitor = null;
  }
  lastCpuUsage = null;
  lastHrtimeNs = null;
}

export function collectServerTelemetry(activeConnections: number = 0): ServerTelemetryMetrics {
  const mem = process.memoryUsage();
  const rss_mb = Math.round((mem.rss / (1024 * 1024)) * 10) / 10;
  const heap_mb = Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10;

  let cpu_pct = 0;
  const cpuNow = process.cpuUsage();
  const hrNow = process.hrtime.bigint();
  if (lastCpuUsage && lastHrtimeNs !== null) {
    const cpuDeltaSec = ((cpuNow.user - lastCpuUsage.user) + (cpuNow.system - lastCpuUsage.system)) / 1e6;
    const wallDeltaSec = Number(hrNow - lastHrtimeNs) / 1e9;
    if (wallDeltaSec > 0 && Number.isFinite(cpuDeltaSec)) {
      cpu_pct = Math.max(0, Math.round((cpuDeltaSec / wallDeltaSec) * 1000) / 10);
    }
  }
  lastCpuUsage = cpuNow;
  lastHrtimeNs = hrNow;

  let delay_ms = 0;
  if (loopMonitor) {
    const rawNs = Number(loopMonitor.percentile(50)) || Number(loopMonitor.mean) || 0;
    if (Number.isFinite(rawNs) && rawNs > 0) {
      delay_ms = Math.round((rawNs / 1e6) * 100) / 100;
    }
    try {
      loopMonitor.reset();
    } catch (err) {
      swallow(err, 'activity_telemetry:reset_loop_monitor');
    }
  }

  return {
    cpu_pct,
    rss_mb,
    heap_mb,
    delay_ms,
    active_connections: Math.max(0, Number(activeConnections || 0))
  };
}

export function deriveOperationsSummary(
  agentNodes: Array<Record<string, unknown>>,
  totalAgentsFallback: number
): OperationsSummary {
  let working = 0;
  let waiting_for_user = 0;
  let needs_look = 0;
  let standby = 0;

  for (const node of agentNodes) {
    const hs = String(node.harness_state || '').trim().toLowerCase();
    if (hs === 'waiting_for_user') waiting_for_user += 1;
    else if (hs === 'needs_look') needs_look += 1;
    else if (hs === 'working' || Boolean(node.active)) working += 1;
    else standby += 1;
  }

  const total_agents = Math.max(agentNodes.length, Number(totalAgentsFallback || 0));
  return {
    working,
    waiting_for_user,
    needs_look,
    standby,
    team_load: working + waiting_for_user + needs_look,
    total_agents
  };
}

export function overlaySdlcHarnessStates(
  nodeMap: Map<string, Record<string, unknown>>,
  formattedTasks: Array<Record<string, unknown>>,
  nowMs: number
): void {
  const cutoffMs = nowMs - RECENT_TASK_WINDOW_MS;
  for (const task of formattedTasks) {
    const agentId = normalizeAgentId(task.agent || 'sannin');
    const agentNode = nodeMap.get(`agent:${agentId}`);
    if (!agentNode) continue;

    const statusLower = String(task.status || '').toLowerCase();
    const execLower = String(task.execution_status || '').toLowerCase();
    const updatedMs = parseTimestampMs(task.updated_at || task.created_at);

    if (WAITING_TASK_STATUSES.has(statusLower) || WAITING_TASK_STATUSES.has(execLower)) {
      if (agentNode.harness_state !== 'working' || Number(agentNode.in_flight || 0) === 0) {
        agentNode.harness_state = 'waiting_for_user';
        agentNode.status = 'waiting_for_user';
        agentNode.execution_status = 'awaiting-approval';
        agentNode.active = false;
      }
      continue;
    }

    if ((ERROR_TASK_STATUSES.has(statusLower) || ERROR_TASK_STATUSES.has(execLower)) && updatedMs >= cutoffMs) {
      if (!agentNode.active) {
        agentNode.harness_state = 'needs_look';
        agentNode.status = 'needs_look';
        agentNode.execution_status = 'failed';
        agentNode.active = false;
      }
    }
  }
}

export function collectHandoffTelemetry(
  nodeMap: Map<string, Record<string, unknown>>,
  upsertEdge: (source: string, target: string, meta?: Record<string, unknown>) => unknown,
  nowMs: number
): LiveAgentHandoffSnapshot[] {
  const handoffs = readLiveAgentHandoffs(nowMs);
  return handoffs.map((item: any) => {
    const isPulseActive = (nowMs - item.timestamp_ms) <= TOOL_CALL_LIVE_BURST_MS;
    const sourceId = `agent:${item.from_agent}`;
    const targetId = `agent:${item.to_agent}`;
    if (nodeMap.has(sourceId) && nodeMap.has(targetId)) {
      upsertEdge(sourceId, targetId, {
        kind: 'handoff',
        status: isPulseActive ? 'executing' : 'recent',
        active: isPulseActive,
        weight: isPulseActive ? 3 : 1,
        last_timestamp: item.timestamp,
        label: item.tool || item.detail
      });
    }
    return {
      ...item,
      active: isPulseActive
    };
  });
}

export function buildCompactSseAgents(agentNodes: Array<Record<string, unknown>>): CompactSseAgentState[] {
  return agentNodes.map((node) => {
    const id = String(node.key || '');
    const squadMeta = resolveNinjaSquad(id);
    return {
      id,
      squad: squadMeta.squad,
      island: squadMeta.island,
      status: String(node.status || 'standby'),
      harness_state: (String(node.harness_state || 'standby') as HarnessAgentState),
      active: Boolean(node.active),
      tool: node.tool ? String(node.tool) : null
    };
  });
}
