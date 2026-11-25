'use strict';

/**
 * Sannin graph dispatch for tool_dispatch.
 *
 * Extracted from tool_dispatch.ts to keep both under the 700-line cap. The
 * async path turns until the workflow parks on a gate or finishes; the merge
 * keeps checkpoint/HITL metadata on the client-facing envelope.
 */

import * as path from 'node:path';
import runtimeState = require('./runtime_state');
import skillsMod = require('./skills');
import workflowMod = require('./workflow');

type AnyRec = Record<string, unknown>;

const { logToolCall } = skillsMod;
const { getResolvedTaskDir, runSanninAsync } = workflowMod;

// A single MCP call may have to spend several per-turn budgets before the
// workflow parks on a gate or finishes. Bounded so a pathological loop still
// returns something the caller can act on.
const MAX_GRAPH_TURNS = 6;

/**
 * Sync `executeToolSync` returns routing metadata alone for these names; every
 * MCP transport must await the async path instead.
 */
export const WORKFLOW_GRAPH_TOOLS = Object.freeze(['sannin']);

/** Coerce a possibly-unknown dispatch arg to string|null without changing values. */
function _str(v: unknown): string | null {
  return v === undefined || v === null ? null : String(v);
}

/** The graph parks on a gate with the prompt envelope as a JSON string. */
function _parseGateEnvelope(raw: unknown): AnyRec | null {
  if (raw && typeof raw === 'object') return raw as AnyRec;
  if (typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed as AnyRec : null;
  } catch (_) {
    return null;
  }
}

interface GateEnvelope {
  hitl_gate?: string;
  picker?: unknown;
  [key: string]: unknown;
}

function _mergeSanninGraphResponse(parsedSannin: AnyRec | null, graphInitRes: unknown, threadId: string): unknown {
  if (!parsedSannin || typeof graphInitRes !== 'object' || graphInitRes === null) {
    return graphInitRes;
  }
  const graphInit = graphInitRes as AnyRec;
  const checkpoint = {
    thread_id: threadId,
    graph_phase: graphInit.phase,
    hitl_stage: graphInit.hitlStage || null,
    flow_hash: graphInit.flowHash || parsedSannin.flow_hash
  };
  // LangGraph only carries channels declared in KonohaWorkflowState, so the
  // Akatsuki verdict never survives as a top-level node key. It is persisted on
  // the workflow status, which `formatGraphOutput` exposes as `workflow_status`.
  const wfStatus = (graphInit.workflow_status && typeof graphInit.workflow_status === 'object')
    ? graphInit.workflow_status as AnyRec
    : (graphInit.status && typeof graphInit.status === 'object' ? graphInit.status as AnyRec : null);

  // A parked gate IS the answer to this call. Merging the routing envelope over
  // it would leave `instructions: spawn a subagent` on top of a paused workflow,
  // so the agent never raises the picker and the gate is never answered.
  // The envelope itself is the proof: a turn that stopped on the token budget
  // also carries `hitlPending` from the checkpoint, but has no gate to answer.
  const gateEnvelope = _parseGateEnvelope(graphInit.result) as GateEnvelope | null;
  if (gateEnvelope && gateEnvelope.hitl_gate && gateEnvelope.picker) {
    return {
      ...gateEnvelope,
      status: 'awaiting_human',
      phase: graphInit.phase,
      task_id: parsedSannin.task_id,
      task_dir: parsedSannin.task_dir,
      flow_hash: parsedSannin.flow_hash,
      session_id: parsedSannin.session_id,
      client: parsedSannin.client,
      selected_agent: parsedSannin.selected_agent,
      confidence: graphInit.confidence ?? wfStatus?.confidence,
      akatsukiPassed: wfStatus?.blue_mode_before_kage_verified,
      akatsuki_gate: wfStatus?.akatsuki_gate || wfStatus?.akatsuki_final_gate,
      hitlPending: true,
      hitlStage: graphInit.hitlStage || null,
      next_action: 'answer_hitl_gate',
      langgraph_checkpoint: checkpoint
    };
  }

  // A slice that only has a spawn directive is not routed work: the client has to
  // run the directive and report back. Answering it with the routing envelope made
  // the caller believe a subagent had been dispatched.
  if (graphInit.spawnPending) {
    return {
      ...parsedSannin,
      status: 'spawn_pending',
      phase: graphInit.phase,
      spawn_pending: graphInit.spawn_pending || (wfStatus && wfStatus.spawn_pending) || [],
      next_action: 'spawn_and_report',
      resume_node: 'node_execute',
      langgraph_checkpoint: checkpoint,
      workflow_state: typeof graphInit.status === 'object' ? graphInit.status : undefined
    };
  }

  if (parsedSannin.status === 'routed') {
    return {
      ...graphInit,
      ...parsedSannin,
      status: 'routed',
      phase: parsedSannin.phase || 'delegation',
      langgraph_checkpoint: checkpoint,
      workflow_state: typeof graphInit.status === 'object' ? graphInit.status : undefined,
      selected_agent: parsedSannin.selected_agent || graphInit.assigned_agent || (graphInit.status && (graphInit.status as AnyRec).assigned_agent),
    };
  }
  const graphStatusStr = typeof graphInit.status === 'string'
    ? graphInit.status
    : (graphInit.status && typeof (graphInit.status as AnyRec).status === 'string' ? (graphInit.status as AnyRec).status : parsedSannin.status);
  return {
    ...parsedSannin,
    ...graphInit,
    status: graphStatusStr || parsedSannin.status,
    workflow_state: typeof graphInit.status === 'object' ? graphInit.status : undefined,
    selected_agent: parsedSannin.selected_agent || graphInit.assigned_agent || (graphInit.status && (graphInit.status as AnyRec).assigned_agent),
  };
}

export async function dispatchWorkflowGraphAsync(toolName: string, args: AnyRec, _agent: string): Promise<unknown | null> {
  if (WORKFLOW_GRAPH_TOOLS.includes(toolName)) {
    const prompt = args.prompt || args.task || args.instructions;
    const projPath = String(args.project_path || runtimeState.getWorkspaceRoot());
    const sessId = args.session_id || args.sessionId;
    const sanninRes = String(await runSanninAsync(prompt as string, _str(args.task_dir), projPath, sessId as string | null, args));
    let parsedSannin: AnyRec | null = null;
    try {
      parsedSannin = JSON.parse(sanninRes) as AnyRec;
    } catch (_) { /* ignore JSON parse error */ }

    if (parsedSannin && (parsedSannin.status === 'blocked' || parsedSannin.status === 'completed' || parsedSannin.status === 'error')) {
      return sanninRes;
    }

    const resolvedTaskDir = (parsedSannin && parsedSannin.task_dir) || getResolvedTaskDir(_str(args.task_dir), projPath, sessId as string | undefined);
    const dirTaskId = resolvedTaskDir ? path.basename(String(resolvedTaskDir)) : '';
    const dirScopeHash = resolvedTaskDir
      ? require('crypto').createHash('sha256').update(path.resolve(String(resolvedTaskDir))).digest('hex').slice(0, 8) : '';
    const _sdlcCfg = require('../workflow/kage-reviewer/sdlc_manager').getProjectSdlcConfig(projPath);
    const tokenBudget = args.token_budget || args.tokenBudget;
    const threadId = (dirTaskId && dirScopeHash) ? `${dirTaskId}-${dirScopeHash}` : ((parsedSannin && parsedSannin.task_id) || dirTaskId || 'default-thread');
    const autoSignoff = Boolean(args.auto_signoff && ((_sdlcCfg && _sdlcCfg.hitl_mode) || 'enabled') === 'disabled');

    try {
      const { sanninWorkflowInit } = require('./workflow');
      // Gate answers and client identity must reach the graph state: without
      // `client` the picker degrades to the web picker, and without `choice` a
      // resumed gate is re-raised instead of applied.
      const graphOptions = {
        prompt: prompt || (parsedSannin && parsedSannin.prompt),
        tokenBudget,
        threadId,
        autoSignoff,
        choice: args.choice || args.gate_choice || args.gateChoice || args.hitl_choice || args.action,
        refinement: args.refinement || args.feedback || args.notes,
        client: (parsedSannin && parsedSannin.client) || args.client,
        sessionId: (parsedSannin && parsedSannin.session_id) || sessId,
      };
      let graphInitRes = await sanninWorkflowInit(String(resolvedTaskDir), graphOptions);
      // The per-turn token budget halts the graph mid-flight. A client that made
      // one tool call expects a gate or a result, not a resume instruction, so
      // keep turning until the workflow is parked or done.
      for (let turn = 1; turn < MAX_GRAPH_TURNS && graphInitRes.status === 'paused_budget_exceeded'; turn++) {
        graphInitRes = await sanninWorkflowInit(String(resolvedTaskDir), { ...graphOptions, choice: null, refinement: null });
      }
      return _mergeSanninGraphResponse(parsedSannin, graphInitRes, String(threadId));
    } catch (graphErr) {
      const gerr = graphErr as Error;
      if (typeof logToolCall === 'function') {
        logToolCall('sannin', `task_dir=${String(resolvedTaskDir)} fallback=runSannin error=${gerr.message}`, sanninRes, 'sannin');
      }
      return sanninRes;
    }
  }

  return null;
}
