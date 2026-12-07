'use strict';

/**
 * Live Agent Activity Controller (`GET /api/v1/activity/live`)
 * Aggregates real-time agent, client, SDLC task, and MCP tool execution telemetry
 * from SQLite (`active_sessions`, `sdlc_tasks`, `tool_calls`, `agents`) into an
 * execution graph for the interactive Agent Activity spider visualization.
 */

import type { IncomingMessage, ServerResponse } from 'http';
import { dbFacade as db } from '@konoha/kernel';
import common = require('./common');
import {
  normalizeAgentId,
  normalizeClientId,
  parseTimestampMs,
  loadCanonicalAgents,
  normalizeExecutionStatus,
  CLIENT_DEFINITIONS,
  createGraphHelpers,
  type GraphNode,
  type GraphEdge,
  type GraphHelpers
} from './activity_helpers';
import {
  resolveNinjaSquad,
  collectServerTelemetry,
  deriveOperationsSummary,
  overlaySdlcHarnessStates,
  collectHandoffTelemetry,
  type OperationsSummary,
  type ServerTelemetryMetrics,
  type LiveAgentHandoffSnapshot
} from './activity_telemetry';

const { sendSafeError, sendJson, isClientConfigured } = common;

type AnyRec = Record<string, unknown>;

let _activitySeq = 0;

interface ActivityRawData {
  nowMs: number;
  activeCutoffMs: number;
  liveBurstCutoffMs: number;
  activeSessions: AnyRec[];
  recentToolCalls: AnyRec[];
  sdlcTasks: AnyRec[];
  toolSummary: AnyRec[];
}

interface ActivitySnapshot {
  ok: true;
  seq: number;
  timestamp: string;
  summary: AnyRec;
  operations: OperationsSummary;
  server: ServerTelemetryMetrics;
  handoffs: LiveAgentHandoffSnapshot[];
  graph: { hub_id: string; nodes: GraphNode[]; edges: GraphEdge[] };
  clients: AnyRec[];
  tasks: AnyRec[];
  recent_calls: AnyRec[];
}

function queryDatabaseActivity(windowMinutes: number = 60, limit: number = 60): ActivityRawData {
  const { liveActivityState: liveActivity } = require('@konoha/kernel');
  const nowMs = Date.now();
  const activeCutoffMs = nowMs - (Math.max(5, windowMinutes) * 60 * 1000);
  const liveBurstCutoffMs = nowMs - liveActivity.TOOL_CALL_LIVE_BURST_MS;

  let activeSessions: AnyRec[] = [];
  let recentToolCalls: AnyRec[] = [];
  let sdlcTasks: AnyRec[] = [];
  let toolSummary: AnyRec[] = [];

  let conn: ReturnType<typeof db.getConnection> | null = null;
  try {
    conn = db.getConnection(null, true);
    try {
      activeSessions = conn.prepare(`
        SELECT session_id, client, workspace_root, project_hash, transcript_path, last_active_at AS last_active_ts
        FROM active_sessions ORDER BY last_active_at DESC LIMIT 32
      `).all() as AnyRec[];
    } catch (err) {
      if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) {
        require('@konoha/kernel').swallow(err, 'activity_controller:active_sessions');
      }
      activeSessions = [];
    }

    try {
      recentToolCalls = conn.prepare(`
        SELECT id, timestamp, tool, query, returned_bytes, total_library_bytes, bytes_saved, tokens_saved, agent, client
        FROM tool_calls ORDER BY id DESC LIMIT ?
      `).all(Math.min(150, Math.max(20, limit))) as AnyRec[];
    } catch (err) {
      if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) {
        require('@konoha/kernel').swallow(err, 'activity_controller:recent_tool_calls');
      }
      recentToolCalls = [];
    }

    try {
      const rawTasks = conn.prepare(`
        SELECT id, description, status, dor_result, review_mode, evidence, slop_result, slop_cycles, project_path, session_id, client, created_at, updated_at
        FROM sdlc_tasks ORDER BY updated_at DESC, id DESC LIMIT 40
      `).all() as AnyRec[];
      sdlcTasks = rawTasks.map((row) => parseTaskRow(row));
    } catch (err) {
      if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) {
        require('@konoha/kernel').swallow(err, 'activity_controller:sdlc_tasks');
      }
      sdlcTasks = [];
    }

    try {
      toolSummary = conn.prepare(`
        SELECT tool, COUNT(*) as call_count, COALESCE(SUM(tokens_saved), 0) as total_tokens_saved,
               COALESCE(SUM(returned_bytes), 0) as total_returned_bytes, MAX(timestamp) as last_called_at
        FROM tool_calls WHERE tool IS NOT NULL AND tool != ''
        GROUP BY tool ORDER BY MAX(id) DESC LIMIT 18
      `).all() as AnyRec[];
    } catch (err) {
      if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) {
        require('@konoha/kernel').swallow(err, 'activity_controller:tool_summary');
      }
      toolSummary = [];
    }
  } catch (err) {
    require('@konoha/kernel').swallow(err, 'activity_controller:query_db');
  } finally {
    if (conn) {
      try { conn.close(); } catch (closeErr) {
        require('@konoha/kernel').swallow(closeErr, 'activity_controller:close_db');
      }
    }
  }

  return { nowMs, activeCutoffMs, liveBurstCutoffMs, activeSessions, recentToolCalls, sdlcTasks, toolSummary };
}

function _extractActiveSliceAgents(evidenceObj: AnyRec): string[] {
  const result: string[] = [];
  const lists = [evidenceObj?.todos, evidenceObj?.tasks];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as AnyRec;
      const itemStatus = String(rec.status || '').trim().toLowerCase();
      if (itemStatus && !['in_progress', 'running', 'executing', 'remediating'].includes(itemStatus)) continue;
      const rawAgent = rec.agent || rec.assigned_agent;
      if (typeof rawAgent !== 'string' || !rawAgent.trim()) continue;
      const norm = normalizeAgentId(rawAgent);
      if (norm && norm !== 'sannin' && !result.includes(norm)) result.push(norm);
    }
  }
  return result;
}

function parseTaskRow(row: AnyRec): AnyRec {
  let evidenceObj: AnyRec = {};
  if (row && row.evidence) {
    try {
      evidenceObj = (typeof row.evidence === 'string' ? JSON.parse(row.evidence) : row.evidence) as AnyRec;
    } catch (_) {
      evidenceObj = {};
    }
  }
  const rawDesc = String(row?.description || '').trim();
  const derivedTitle = (evidenceObj?.title as string)
    || (rawDesc ? rawDesc.split('\n')[0].slice(0, 96) : '')
    || `Task #${row?.id || 'unknown'}`;
  const rawConf = (evidenceObj?.confidence_score ?? evidenceObj?.confidence ?? null) as unknown;
  const createdMs = parseTimestampMs(row?.created_at);
  const updatedMs = parseTimestampMs(row?.updated_at || row?.created_at);
  const durationMs = createdMs > 0 && updatedMs >= createdMs ? (updatedMs - createdMs) : 0;
  const normalizedStatus = normalizeExecutionStatus(evidenceObj?.hitl_gate || row?.status);
  const primaryAgent = evidenceObj?.active_agent
    || evidenceObj?.agent
    || evidenceObj?.assigned_agent
    || evidenceObj?.direct_subagent
    || evidenceObj?.subagent
    || 'sannin';
  const activeSliceAgents = _extractActiveSliceAgents(evidenceObj);
  return {
    ...row,
    title: derivedTitle,
    agent: primaryAgent,
    active_slice_agents: activeSliceAgents,
    client: normalizeClientId(row?.client || evidenceObj?.client || 'unattributed'),
    tool: evidenceObj?.tool || evidenceObj?.last_tool || 'sannin',
    workflow: evidenceObj?.workflow || evidenceObj?.phase || evidenceObj?.stage || row?.review_mode || 'sdlc-langgraph',
    phase: evidenceObj?.phase || evidenceObj?.stage || row?.review_mode || row?.status || 'implementation',
    execution_status: normalizedStatus,
    duration_ms: durationMs,
    evidence_summary: evidenceObj?.summary || evidenceObj?.exploration_evidence || (row?.dor_result ? String(row.dor_result).slice(0, 120) : 'Verified runtime telemetry'),
    verified: Boolean(evidenceObj?.verified || evidenceObj?.qa_verified || row?.status === 'completed'),
    confidence_score: rawConf !== null && rawConf !== undefined && Number.isFinite(Number(rawConf)) ? Number(rawConf) : null
  };
}

function populateClientAndAgentNodes(graph: GraphHelpers, rawData: ActivityRawData, canonicalAgents: AnyRec[]): AnyRec[] {
  const { activeSessions, activeCutoffMs } = rawData;
  const sessionByClient = new Map<string, AnyRec & { tsMs: number }>();
  for (const sess of activeSessions) {
    const cid = normalizeClientId(sess.client);
    const tsMs = parseTimestampMs(sess.last_active_ts);
    const prev = sessionByClient.get(cid);
    if (!prev || tsMs > prev.tsMs) sessionByClient.set(cid, { ...sess, tsMs });
  }

  const { liveActivityState: liveActivity } = require('@konoha/kernel');
  const sessionLiveCutoffMs = Date.now() - liveActivity.SESSION_LIVE_WINDOW_MS;
  const clientsPayload = CLIENT_DEFINITIONS.map((clientDef) => {
    const configured = isClientConfigured(clientDef.id);
    const sess = sessionByClient.get(clientDef.id);
    const isRecent = Boolean(sess && sess.tsMs >= activeCutoffMs);
    const isLive = Boolean(sess && sess.tsMs >= sessionLiveCutoffMs);
    const status = isLive ? 'executing' : (isRecent ? 'connected' : (configured ? 'ready' : 'unconfigured'));

    graph.upsertNode({
      id: `client:${clientDef.id}`,
      key: clientDef.id,
      type: 'client',
      label: clientDef.name,
      category: clientDef.category,
      status,
      active: isLive,
      configured,
      turn_count: sess ? Number(sess.turn_count || 0) : 0,
      session_id: sess ? sess.session_id : null,
      last_active_at: sess && sess.tsMs ? new Date(sess.tsMs).toISOString() : null,
      call_count: 0,
      tokens_saved: 0
    });

    return {
      id: clientDef.id, name: clientDef.name, category: clientDef.category,
      configured, status, active: isLive || isRecent,
      turn_count: sess ? Number(sess.turn_count || 0) : 0,
      last_active_at: sess && sess.tsMs ? new Date(sess.tsMs).toISOString() : null
    };
  });

  for (const agent of canonicalAgents) {
    const agentNodeId = `agent:${agent.id}`;
    const squadMeta = resolveNinjaSquad(agent.id);
    graph.upsertNode({
      id: agentNodeId, key: agent.id as string, type: 'agent', label: `@${agent.id}`,
      role: agent.role, model: agent.model || 'inherit', skills_count: agent.skills_count || 0,
      squad: squadMeta.squad, island: squadMeta.island, island_label: squadMeta.island_label,
      harness_state: 'standby', status: 'standby', active: false, task_id: null, task_title: null,
      phase: null, confidence_score: null, call_count: 0, tokens_saved: 0, last_active_at: null
    });
    if (agent.id !== 'sannin') {
      graph.upsertEdge('agent:sannin', agentNodeId, { kind: 'orchestration', status: 'standby', active: false, weight: 1, label: 'delegates' });
    }
  }

  return clientsPayload;
}

function _activateTaskSliceNodes(
  graph: GraphHelpers,
  task: AnyRec,
  primaryAgentId: string,
  execStatus: string
): void {
  if (!Array.isArray(task.active_slice_agents)) return;
  for (const sliceAgent of task.active_slice_agents as string[]) {
    if (!sliceAgent || sliceAgent === primaryAgentId) continue;
    const sliceNode = graph.nodeMap.get(`agent:${sliceAgent}`);
    if (!sliceNode) continue;
    sliceNode.active = true;
    sliceNode.status = (task.execution_status || task.status || 'running') as string;
    sliceNode.harness_state = 'working';
    sliceNode.last_active_at = (task.updated_at || task.created_at) as string;
    if (!sliceNode.task_id) {
      sliceNode.task_id = task.id;
      sliceNode.task_title = task.title;
      sliceNode.phase = task.phase || 'implementation';
      sliceNode.workflow = task.workflow || task.phase || 'sdlc-langgraph';
      sliceNode.client = task.client || 'unattributed';
      sliceNode.tool = task.tool || 'sannin';
      sliceNode.execution_status = execStatus;
      sliceNode.evidence = task.evidence_summary || 'Verified runtime telemetry';
    }
    graph.upsertEdge('agent:sannin', `agent:${sliceAgent}`, {
      kind: 'sdlc_task', status: (task.execution_status || task.status || 'running') as string, active: true, weight: 2,
      last_timestamp: (task.updated_at || task.created_at) as string, label: (task.phase || task.status || 'active') as string
    });
  }
}

function populateTasksAndTools(graph: GraphHelpers, rawData: ActivityRawData): { formattedTasks: AnyRec[]; formattedToolCalls: AnyRec[] } {
  const { liveActivityState: liveActivity } = require('@konoha/kernel');
  const { sdlcTasks, toolSummary, recentToolCalls, activeCutoffMs, liveBurstCutoffMs } = rawData;
  const nowMs = Date.now();
  const staleTaskCutoffMs = nowMs - (30 * 60 * 1000);
  const assignedTaskStatuses = new Set(['in_progress', 'queued', 'pending_plan_approval', 'pending_human_signoff', 'remediating']);
  const liveTaskStatuses = new Set(['in_progress', 'remediating', 'running', 'executing']);

  const formattedTasks = sdlcTasks.map((t) => {
    const agentId = normalizeAgentId(t.agent || 'sannin');
    const updatedMs = parseTimestampMs(t.updated_at || t.created_at);
    const statusLower = String(t.status || '').toLowerCase();
    const isTaskAssigned = assignedTaskStatuses.has(statusLower) || (updatedMs >= liveBurstCutoffMs);
    const isTaskActive = liveTaskStatuses.has(statusLower) && updatedMs >= staleTaskCutoffMs;
    const agentNode = graph.nodeMap.get(`agent:${agentId}`);
    if (agentNode && (isTaskAssigned || !agentNode.task_id)) {
      agentNode.task_id = t.id;
      agentNode.task_title = t.title;
      agentNode.phase = t.phase || 'implementation';
      agentNode.workflow = t.workflow || t.phase || 'sdlc-langgraph';
      agentNode.client = t.client || 'unattributed';
      agentNode.tool = t.tool || 'sannin';
      agentNode.duration_ms = t.duration_ms || 0;
      agentNode.evidence = t.evidence_summary || 'Verified runtime telemetry';
      agentNode.execution_status = (t.execution_status || normalizeExecutionStatus(t.status)) as string;
      agentNode.confidence_score = t.confidence_score;
    }
    if (agentNode && isTaskActive) {
      agentNode.active = true;
      agentNode.status = (t.execution_status || t.status || 'running') as string;
      agentNode.harness_state = 'working';
      agentNode.last_active_at = (t.updated_at || t.created_at) as string;
      graph.upsertEdge('agent:sannin', `agent:${agentId}`, {
        kind: 'sdlc_task', status: (t.execution_status || t.status || 'running') as string, active: true, weight: 2,
        last_timestamp: (t.updated_at || t.created_at) as string, label: (t.phase || t.status || 'active') as string
      });
    }
    if (isTaskActive) {
      _activateTaskSliceNodes(graph, t, agentId, (t.execution_status || normalizeExecutionStatus(t.status)) as string);
    }
    return {
      id: t.id, task_id: t.id, title: t.title || `Task #${t.id}`, description: t.description || '',
      agent: agentId, client: t.client || 'unattributed', tool: t.tool || 'sannin',
      workflow: t.workflow || t.phase || 'sdlc-langgraph',
      status: t.status || 'queued', execution_status: t.execution_status || normalizeExecutionStatus(t.status),
      phase: t.phase || 'planning', duration_ms: t.duration_ms || 0,
      evidence: t.evidence_summary || 'Verified runtime telemetry',
      verified: Boolean(t.verified), confidence_score: t.confidence_score !== undefined ? t.confidence_score : null,
      created_at: t.created_at, updated_at: t.updated_at, active: isTaskActive
    };
  });

  for (const item of toolSummary.slice(0, 12)) {
    const toolName = String(item.tool || '').trim();
    if (!toolName) continue;
    const lastMs = parseTimestampMs(item.last_called_at);
    const isToolInWindow = lastMs >= activeCutoffMs;
    const isToolLive = lastMs >= liveBurstCutoffMs;
    graph.upsertNode({
      id: `tool:${toolName}`, key: toolName, type: 'tool', label: toolName,
      category: 'Konoha MCP Tool',
      status: isToolLive ? 'executing' : (isToolInWindow ? 'warm' : 'idle'),
      active: isToolLive, call_count: Number(item.call_count || 0),
      tokens_saved: Number(item.total_tokens_saved || 0),
      returned_bytes: Number(item.total_returned_bytes || 0),
      last_active_at: (item.last_called_at || null) as string
    });
  }

  const formattedToolCalls = recentToolCalls.slice(0, 40).map((call) => {
    const toolName = String(call.tool || 'mcp_tool').trim();
    const agentId = normalizeAgentId(liveActivity.resolveAttributedAgent(call.agent, toolName, call.query));
    const clientId = normalizeClientId(call.client || 'unattributed');
    const callMs = parseTimestampMs(call.timestamp);
    const isInWindow = callMs >= activeCutoffMs;
    const isLive = callMs >= liveBurstCutoffMs;
    const tokensSaved = Number(call.tokens_saved || 0);
    const edgeStatus = isLive ? 'executing' : (isInWindow ? 'warm' : 'idle');

    const toolNodeId = `tool:${toolName}`;
    if (!graph.nodeMap.has(toolNodeId)) {
      graph.upsertNode({
        id: toolNodeId, key: toolName, type: 'tool', label: toolName, category: 'Konoha MCP Tool',
        status: isLive ? 'executing' : (isInWindow ? 'warm' : 'idle'), active: isLive,
        call_count: 1, tokens_saved: tokensSaved, returned_bytes: Number(call.returned_bytes || 0),
        last_active_at: (call.timestamp || null) as string
      });
    }

    const agentNode = graph.nodeMap.get(`agent:${agentId}`);
    if (agentNode) {
      agentNode.call_count = (agentNode.call_count || 0) + 1;
      agentNode.tokens_saved = (agentNode.tokens_saved || 0) + tokensSaved;
      if (!agentNode.last_active_at || (call.timestamp && call.timestamp > agentNode.last_active_at)) {
        agentNode.last_active_at = call.timestamp as string;
      }
      if (isLive) {
        agentNode.active = true;
        agentNode.status = 'executing';
        agentNode.harness_state = 'working';
        agentNode.execution_status = 'running';
      }
    }

    const clientNode = graph.nodeMap.get(`client:${clientId}`);
    if (clientNode) {
      clientNode.call_count = (clientNode.call_count || 0) + 1;
      clientNode.tokens_saved = (clientNode.tokens_saved || 0) + tokensSaved;
      if (isLive) {
        clientNode.active = true;
        clientNode.status = 'executing';
        clientNode.execution_status = 'running';
      } else if (isInWindow && (clientNode.status === 'ready' || clientNode.status === 'unconfigured')) {
        clientNode.status = 'connected';
      }
    }

    const hasAgentNode = graph.nodeMap.has(`agent:${agentId}`);
    graph.upsertEdge(`client:${clientId}`, 'agent:sannin', { kind: 'client_dispatch', status: edgeStatus, active: isLive, weight: 1, tokens_saved: tokensSaved, last_timestamp: call.timestamp as string, label: clientId });
    if (agentId !== 'sannin' && hasAgentNode) {
      graph.upsertEdge('agent:sannin', `agent:${agentId}`, { kind: 'orchestration', status: edgeStatus, active: isLive, weight: 1, tokens_saved: tokensSaved, last_timestamp: call.timestamp as string, label: `@${agentId}` });
    }
    if (hasAgentNode) {
      graph.upsertEdge(`agent:${agentId}`, toolNodeId, { kind: 'tool_invocation', status: edgeStatus, active: isLive, weight: 1, tokens_saved: tokensSaved, last_timestamp: call.timestamp as string, label: toolName });
    }

    return {
      id: call.id, timestamp: call.timestamp, tool: toolName, query: String(call.query || '').slice(0, 140),
      agent: agentId, client: clientId, returned_bytes: Number(call.returned_bytes || 0),
      baseline_bytes: Number(call.total_library_bytes || call.bytes_saved || 0),
      tokens_saved: tokensSaved, skill_id: null, active: isLive, live: isLive
    };
  });

  return { formattedTasks, formattedToolCalls };
}

function applyLiveToolOverlay(
  graph: GraphHelpers,
  agentId: string,
  toolName: string,
  state: 'executing' | 'active' | 'idle',
  liveIso: string,
  edgeStatus: string
): void {
  if (!toolName) return;
  const toolNodeId = `tool:${toolName}`;
  const existingTool = graph.nodeMap.get(toolNodeId);
  if (existingTool) {
    existingTool.active = true;
    existingTool.status = state === 'executing' ? 'executing' : 'warm';
    existingTool.execution_status = 'running';
    if (!existingTool.last_active_at || liveIso > String(existingTool.last_active_at)) {
      existingTool.last_active_at = liveIso;
    }
  } else {
    graph.upsertNode({
      id: toolNodeId, key: toolName, type: 'tool', label: toolName, category: 'Konoha MCP Tool',
      status: state === 'executing' ? 'executing' : 'warm', active: true,
      execution_status: 'running', call_count: 0, tokens_saved: 0, returned_bytes: 0,
      last_active_at: liveIso
    });
  }
  if (graph.nodeMap.has(`agent:${agentId}`)) {
    graph.upsertEdge(`agent:${agentId}`, toolNodeId, {
      kind: 'tool_invocation', status: edgeStatus, active: true, weight: 2,
      last_timestamp: liveIso, label: toolName
    });
  }
}

function applyLiveRecordToGraph(
  graph: GraphHelpers,
  rec: import('@konoha/kernel').LiveAgentRecord
): void {
  const agentId = normalizeAgentId(rec.agent);
  const clientId = normalizeClientId(rec.client || 'unattributed');
  const liveIso = new Date(rec.updated_at_ms).toISOString();
  const edgeStatus = rec.state === 'executing' ? 'executing' : 'active';

  const agentNode = graph.nodeMap.get(`agent:${agentId}`);
  if (agentNode) {
    const harnessState = rec.harness_state || (rec.state === 'executing' ? 'working' : 'working');
    const existingActiveMs = parseTimestampMs(agentNode.last_active_at);
    const hasNewerActiveWork = Boolean(agentNode.active) && existingActiveMs > rec.updated_at_ms;
    if (harnessState === 'waiting_for_user') {
      agentNode.harness_state = harnessState;
      agentNode.active = false;
      agentNode.status = 'waiting_for_user';
      agentNode.execution_status = 'awaiting-approval';
    } else if (harnessState === 'needs_look') {
      if (!hasNewerActiveWork) {
        agentNode.harness_state = harnessState;
        agentNode.active = false;
        agentNode.status = 'needs_look';
        agentNode.execution_status = 'failed';
      }
    } else {
      agentNode.harness_state = harnessState;
      agentNode.active = true;
      agentNode.status = rec.state === 'executing' ? 'executing' : 'active';
      agentNode.execution_status = 'running';
    }
    agentNode.in_flight = Math.max(Number(agentNode.in_flight || 0), rec.in_flight);
    agentNode.live_source = rec.source;
    agentNode.client = clientId;
    if (rec.detail) agentNode.detail = rec.detail;
    if (rec.tool) agentNode.tool = rec.tool;
    if (!agentNode.last_active_at || liveIso > String(agentNode.last_active_at)) {
      agentNode.last_active_at = liveIso;
    }
  }

  const clientNode = graph.nodeMap.get(`client:${clientId}`);
  if (clientNode) {
    clientNode.active = true;
    clientNode.status = 'executing';
    clientNode.execution_status = 'running';
    if (!clientNode.last_active_at || liveIso > String(clientNode.last_active_at)) {
      clientNode.last_active_at = liveIso;
    }
  }

  applyLiveToolOverlay(graph, agentId, rec.tool, rec.state, liveIso, edgeStatus);

  graph.upsertEdge(`client:${clientId}`, 'agent:sannin', {
    kind: 'client_dispatch', status: edgeStatus, active: true, weight: 1,
    last_timestamp: liveIso, label: clientId
  });
  if (agentId !== 'sannin' && graph.nodeMap.has(`agent:${agentId}`)) {
    graph.upsertEdge('agent:sannin', `agent:${agentId}`, {
      kind: 'orchestration', status: edgeStatus, active: true, weight: 2,
      last_timestamp: liveIso, label: `@${agentId}`
    });
  }
}

function overlayLiveAgentHeartbeats(graph: GraphHelpers, nowMs: number): void {
  const { liveActivityState: liveActivity } = require('@konoha/kernel');
  const liveRecords = liveActivity.readLiveAgentStates(nowMs);
  for (const rec of liveRecords) {
    applyLiveRecordToGraph(graph, rec);
  }
}

function buildExecutionGraph(
  rawData: ActivityRawData,
  canonicalAgents: AnyRec[],
  activeConnections: number = 0
): ActivitySnapshot {
  const { liveActivityState: liveActivity } = require('@konoha/kernel');
  const graph = createGraphHelpers();
  const clientsPayload = populateClientAndAgentNodes(graph, rawData, canonicalAgents);
  const { formattedTasks, formattedToolCalls } = populateTasksAndTools(graph, rawData);
  overlayLiveAgentHeartbeats(graph, rawData.nowMs);
  overlaySdlcHarnessStates(graph.nodeMap, formattedTasks, rawData.nowMs);
  const handoffs = collectHandoffTelemetry(graph.nodeMap, graph.upsertEdge, rawData.nowMs);

  const sanninNode = graph.nodeMap.get('agent:sannin');
  const hasActiveTaskDelegation = graph.edges.some((e) => (e.kind === 'sdlc_task' || e.kind === 'handoff') && e.active);
  if (sanninNode && hasActiveTaskDelegation) {
    sanninNode.active = true;
    if (sanninNode.status === 'standby') sanninNode.status = 'orchestrating';
    if (!sanninNode.harness_state || sanninNode.harness_state === 'standby') sanninNode.harness_state = 'working';
  }
  const activeEdgesCount = graph.edges.filter((e) => e.active).length;

  const stateCounts: Record<string, number> = {
    queued: 0, running: 0, completed: 0, failed: 0, paused: 0, 'awaiting-approval': 0
  };
  for (const t of formattedTasks) {
    const st = String(t.execution_status || normalizeExecutionStatus(t.status));
    if (stateCounts[st] !== undefined) stateCounts[st] += 1;
  }
  const agentNodes: GraphNode[] = [];
  for (const n of graph.nodes) {
    if (!n.execution_status) n.execution_status = n.active ? 'running' : normalizeExecutionStatus(n.status);
    if (n.type === 'agent') {
      if (!n.harness_state || (n.active && n.harness_state === 'standby')) n.harness_state = n.active ? 'working' : 'standby';
      n.working = n.harness_state === 'working' || (Boolean(n.active) && n.harness_state !== 'standby');
      agentNodes.push(n);
    }
  }

  const activeAgentNodes = agentNodes.filter((n) => n.active);
  const isSystemExecuting = activeAgentNodes.length > 0 || activeEdgesCount > 0;
  const operations = deriveOperationsSummary(agentNodes, canonicalAgents.length);
  const server = collectServerTelemetry(activeConnections);
  const syncedClients = clientsPayload.map((c: AnyRec) => {
    const node = graph.nodeMap.get(`client:${String(c.id || '')}`);
    return node
      ? {
          ...c, status: node.status, active: Boolean(node.active), execution_status: node.execution_status,
          call_count: Number(node.call_count || 0), tokens_saved: Number(node.tokens_saved || 0),
          last_active_at: node.last_active_at || c.last_active_at
        }
      : c;
  });
  _activitySeq += 1;

  return {
    ok: true,
    seq: _activitySeq,
    timestamp: new Date(rawData.nowMs).toISOString(),
    summary: {
      active_agents: activeAgentNodes.length, active_live_agents: activeAgentNodes.length,
      live_agents: activeAgentNodes.map((n) => String(n.key)), live_window_ms: liveActivity.TOOL_CALL_LIVE_BURST_MS,
      total_agents: canonicalAgents.length,
      active_tools: graph.nodes.filter((n) => n.type === 'tool' && n.active).length,
      total_tools: graph.nodes.filter((n) => n.type === 'tool').length,
      connected_clients: graph.nodes.filter((n) => n.type === 'client' && (n.active || n.configured)).length,
      total_clients: CLIENT_DEFINITIONS.length,
      active_tasks: formattedTasks.filter((t) => t.active).length, total_tasks: formattedTasks.length,
      active_edges: activeEdgesCount, total_edges: graph.edges.length,
      spider_leg_count: Math.max(6, Math.min(14, activeEdgesCount > 0 ? activeEdgesCount + 2 : 8)),
      recent_tokens_saved: formattedToolCalls.reduce((sum, c) => sum + ((c.tokens_saved as number) || 0), 0),
      recent_calls_count: formattedToolCalls.length,
      runtime_state: isSystemExecuting ? 'executing' : 'standby', state_counts: stateCounts
    },
    operations,
    server,
    handoffs,
    graph: { hub_id: 'agent:sannin', nodes: graph.nodes, edges: graph.edges },
    clients: syncedClients,
    tasks: formattedTasks.slice(0, 20),
    recent_calls: formattedToolCalls.slice(0, 25)
  };
}

function getLiveActivitySnapshot(options: { windowMinutes?: number; limit?: number; activeConnections?: number } = {}): ActivitySnapshot {
  const windowMinutes = Number(options.windowMinutes) || 60;
  const limit = Number(options.limit) || 60;
  const canonicalAgents = loadCanonicalAgents();
  const rawData = queryDatabaseActivity(windowMinutes, limit);
  return buildExecutionGraph(rawData, canonicalAgents, Number(options.activeConnections || 0));
}

async function handleActivityRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { broadcastEvent?: (event: string, payload: AnyRec) => void; sseClients?: Set<unknown> } | null | undefined,
  parsedUrl: { searchParams?: URLSearchParams; query?: AnyRec } | null | undefined,
  ...rest: unknown[]
): Promise<boolean> {
  const [pathname, method] = rest as [string, string];
  const activeConnections = ctx?.sseClients instanceof Set ? ctx.sseClients.size : 0;
  if (method === 'GET' && pathname === '/api/v1/activity/live') {
    try {
      const searchParams = parsedUrl?.searchParams;
      const windowMinutes = Number(searchParams ? searchParams.get('window') : (parsedUrl?.query?.window || 60)) || 60;
      const limit = Number(searchParams ? searchParams.get('limit') : (parsedUrl?.query?.limit || 60)) || 60;
      const payload = getLiveActivitySnapshot({ windowMinutes, limit, activeConnections });
      return sendJson(res, 200, payload);
    } catch (err) {
      return sendSafeError(res, err, 'activity#fail');
    }
  }

  if (method === 'POST' && pathname === '/api/v1/activity/ping') {
    try {
      const payload = getLiveActivitySnapshot({ windowMinutes: 60, limit: 40, activeConnections });
      if (ctx && typeof ctx.broadcastEvent === 'function') {
        ctx.broadcastEvent('agent_activity_updated', {
          seq: payload.seq,
          timestamp: payload.timestamp,
          summary: payload.summary,
          operations: payload.operations,
          server: payload.server,
          handoffs: payload.handoffs
        });
      }
      return sendJson(res, 200, payload);
    } catch (err) {
      return sendSafeError(res, err, 'activity#fail');
    }
  }

  return false;
}

export {
  getLiveActivitySnapshot,
  handleActivityRoutes,
  normalizeExecutionStatus
};
