'use strict';

/**
 * Sannin graph dispatch for tool_dispatch.
 *
 * Extracted from tool_dispatch.ts to keep both under the 700-line cap. The
 * async path turns until the workflow parks on a gate or finishes; the merge
 * keeps checkpoint/HITL metadata on the client-facing envelope.
 */

import * as path from 'node:path';

type AnyRec = Record<string, unknown>;

const runtimeState = require('@konoha/kernel') as typeof import('@konoha/kernel');
const { logToolCall } = require('./skills') as typeof import('./skills');
const { getResolvedTaskDir, runSanninAsync } = require('./workflow') as typeof import('./workflow');

// A single MCP call may have to spend several per-turn budgets before the
// workflow parks on a gate or finishes. Bounded so a pathological loop still
// returns something the caller can act on.
const MAX_GRAPH_TURNS = 6;

/**
 * Sync `executeToolSync` returns routing metadata alone for these names; every
 * MCP transport must await the async path instead.
 */
export const WORKFLOW_GRAPH_TOOLS = runtimeState.WORKFLOW_GRAPH_TOOLS;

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
  } catch (err) {
    runtimeState.swallow(err, 'workflow_graph_dispatch:parse_gate_envelope');
    return null;
  }
}

interface GateEnvelope {
  hitl_gate?: string;
  picker?: unknown;
  [key: string]: unknown;
}

/** Return the first explicit, non-placeholder client identifier. */
function _validClient(...candidates: unknown[]): string | undefined {
  for (const c of candidates) {
    if (typeof c === 'string') {
      const trimmed = c.trim();
      if (trimmed && trimmed !== 'unattributed' && trimmed !== 'unknown') return trimmed;
    }
  }
  return undefined;
}

function _resolveBriefSummary(graphInit: AnyRec, wfStatus: AnyRec | null, gateEnvelope?: GateEnvelope | null): unknown {
  if (graphInit && graphInit.brief && typeof graphInit.brief === 'object') return graphInit.brief;
  if (wfStatus && wfStatus.brief && typeof wfStatus.brief === 'object') return wfStatus.brief;
  if (gateEnvelope && gateEnvelope.brief && typeof gateEnvelope.brief === 'object') return gateEnvelope.brief;
  return null;
}

function _buildAwaitingHumanEnvelope(
  gateEnvelope: GateEnvelope,
  parsedSannin: AnyRec,
  graphInit: AnyRec,
  wfStatus: AnyRec | null,
  checkpoint: AnyRec
): AnyRec {
  const resolvedClient = _validClient(graphInit.client, parsedSannin.client, wfStatus?.client);
  const briefSummary = _resolveBriefSummary(graphInit, wfStatus, gateEnvelope);
  const langContract = graphInit.languageContract || wfStatus?.language_contract || parsedSannin.language_contract;
  let picker = gateEnvelope.picker;
  if (!picker && gateEnvelope.interactive_prompt && typeof gateEnvelope.interactive_prompt === 'object') {
    try {
      const { buildPickerBinding } = require('./hitl_picker') as typeof import('./hitl_picker');
      picker = buildPickerBinding(
        gateEnvelope.interactive_prompt as Record<string, unknown>,
        { client: resolvedClient || null, taskDir: String(parsedSannin.task_dir || '') }
      );
    } catch (err) {
      require('@konoha/kernel').swallow(err, 'workflow_graph_dispatch#pickerFallback');
    }
  }
  return {
    ...gateEnvelope,
    ...(picker ? { picker } : {}),
    brief: briefSummary,
    status: 'awaiting_human',
    phase: graphInit.phase || gateEnvelope.phase,
    task_id: parsedSannin.task_id,
    task_dir: parsedSannin.task_dir,
    flow_hash: parsedSannin.flow_hash,
    session_id: parsedSannin.session_id,
    client: resolvedClient || parsedSannin.client,
    selected_agent: parsedSannin.selected_agent || wfStatus?.assigned_agent || undefined,
    confidence: graphInit.confidence ?? wfStatus?.confidence,
    akatsukiPassed: wfStatus?.blue_mode_before_kage_verified,
    akatsuki_gate: wfStatus?.akatsuki_gate || wfStatus?.akatsuki_final_gate,
    hitlPending: true,
    hitlStage: graphInit.hitlStage || null,
    ...(langContract ? { language_contract: langContract } : {}),
    next_action: 'answer_hitl_gate',
    langgraph_checkpoint: checkpoint
  };
}

function _compactSpawnEntry(entry: unknown): unknown {
  if (!entry || typeof entry !== 'object') return entry;
  const { cli_fallback, spawn_error, ...rest } = entry as AnyRec;
  let directive = typeof rest.spawn_directive === 'string' ? rest.spawn_directive : '';
  const hasNativeCall = directive.startsWith('## Spawn (mandatory)') && directive.includes(' via `') && !directive.includes('via CLI fallback:');
  if (hasNativeCall && !spawn_error) {
    directive = directive.replace(/\s*\(CLI fallback: `[^`]+`\)\./, '.');
  }
  return {
    ...rest,
    ...(directive ? { spawn_directive: directive } : {}),
    ...(spawn_error ? { spawn_error } : {}),
    ...(!hasNativeCall && cli_fallback ? { cli_fallback } : {})
  };
}

function _buildSpawnPendingEnvelope(
  parsedSannin: AnyRec,
  graphInit: AnyRec,
  wfStatus: AnyRec | null,
  briefSummary: unknown,
  checkpoint: AnyRec
): AnyRec {
  const rawSpawnList = (Array.isArray(graphInit.spawn_pending) && graphInit.spawn_pending.length > 0)
    ? graphInit.spawn_pending
    : (Array.isArray(wfStatus?.spawn_pending) ? wfStatus.spawn_pending : []);
  const spawnList = rawSpawnList.map(_compactSpawnEntry);
  const hasEmbeddedSteers = spawnList.some((entry: unknown) => {
    if (!entry || typeof entry !== 'object') return false;
    const e = entry as AnyRec;
    return (Array.isArray(e.pending_advisor_steers) && e.pending_advisor_steers.length > 0)
      || (typeof e.steering_directive === 'string' && e.steering_directive.trim().length > 0);
  });
  const wfSteers = wfStatus && Array.isArray(wfStatus.advisor_steers)
    ? wfStatus.advisor_steers.filter((s: unknown) => {
      if (!s || typeof s !== 'object') return false;
      const r = s as AnyRec;
      return r.status === 'pending' && r.origin === 'advisor' && typeof r.advisor_id === 'string' && r.advisor_id.trim().length > 0;
    })
    : [];
  const pendingSteers = Array.isArray(graphInit.pending_advisor_steers) && graphInit.pending_advisor_steers.length > 0
    ? graphInit.pending_advisor_steers
    : wfSteers;
  const steeringDirective = graphInit.steering_directive
    || (pendingSteers.length > 0 ? String((pendingSteers[pendingSteers.length - 1] as AnyRec).directive || '') : undefined);
  const {
    instructions: _dropInstructions,
    parallel_spawn_directive: _dropParallelDirective,
    delegation_envelope: _dropDelegationEnvelope,
    ...compactParsedSannin
  } = parsedSannin;
  return {
    ...compactParsedSannin,
    status: 'spawn_pending',
    phase: graphInit.phase,
    ...(briefSummary ? { brief: briefSummary } : {}),
    spawn_pending: spawnList,
    spawn_hint: 'Spawn every listed specialist concurrently via its spawn_directive, then report each via report_from_agent.',
    ...(!hasEmbeddedSteers && pendingSteers.length > 0 ? { pending_advisor_steers: pendingSteers } : {}),
    ...(!hasEmbeddedSteers && steeringDirective ? { steering_directive: steeringDirective } : {}),
    next_action: 'spawn_and_report',
    resume_node: 'node_execute',
    langgraph_checkpoint: checkpoint
  };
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
  let gateEnvelope = _parseGateEnvelope(graphInit.result) as GateEnvelope | null;
  if ((!gateEnvelope || !gateEnvelope.hitl_gate) && graphInit.hitlPending) {
    try {
      const { buildPendingGatePayload } = require('./workflow_gates') as typeof import('./workflow_gates');
      const reconstructed = buildPendingGatePayload({
        status: wfStatus as Record<string, unknown> | null,
        resolvedTaskDir: String(parsedSannin.task_dir || ''),
        taskId: String(parsedSannin.task_id || ''),
        confidence: typeof graphInit.confidence === 'number' ? graphInit.confidence : undefined,
        client: _validClient(graphInit.client, parsedSannin.client, wfStatus?.client)
      });
      if (reconstructed && reconstructed.hitl_gate) {
        gateEnvelope = reconstructed as GateEnvelope;
      }
    } catch (err) {
      require('@konoha/kernel').swallow(err, 'workflow_graph_dispatch#reconstructGate');
    }
  }
  if (gateEnvelope && gateEnvelope.hitl_gate) {
    return _buildAwaitingHumanEnvelope(gateEnvelope, parsedSannin, graphInit, wfStatus, checkpoint);
  }

  // Never let `parsedSannin.status === 'routed'` mask an explicit graph error,
  // budget pause, delegation pause, remediation bounce, or completed workflow.
  if (graphInit.status === 'error' || graphInit.error || wfStatus?.phase === 'error') {
    return {
      ...parsedSannin,
      ...graphInit,
      status: 'error',
      langgraph_checkpoint: checkpoint
    };
  }
  const isWorkflowDone = graphInit.workflow_complete === true || (graphInit.phase === 'done' && graphInit.status === 'completed');
  if (!graphInit.hitlPending && !isWorkflowDone && (graphInit.status === 'paused_budget_exceeded' || graphInit.budgetExceeded)) {
    return {
      ...parsedSannin,
      ...graphInit,
      status: 'paused_budget_exceeded',
      langgraph_checkpoint: checkpoint
    };
  }

  // A slice that only has a spawn directive is not routed work: the client has to
  // run the directive and report back. Answering it with the routing envelope made
  // the caller believe a subagent had been dispatched.
  const briefSummary = _resolveBriefSummary(graphInit, wfStatus, null);
  if (graphInit.spawnPending) {
    return _buildSpawnPendingEnvelope(parsedSannin, graphInit, wfStatus, briefSummary, checkpoint);
  }
  if (graphInit.delegationPending) {
    return {
      ...parsedSannin,
      ...graphInit,
      ...(briefSummary ? { brief: briefSummary } : {}),
      status: 'execute',
      phase: graphInit.phase || 'execute',
      delegationPending: true,
      langgraph_checkpoint: checkpoint
    };
  }
  if (graphInit.phase === 'remediate' || graphInit.gateVerdict === 'remediate') {
    return {
      ...parsedSannin,
      ...graphInit,
      ...(briefSummary ? { brief: briefSummary } : {}),
      status: 'remediate',
      phase: 'remediate',
      langgraph_checkpoint: checkpoint
    };
  }
  if (graphInit.phase === 'done' || graphInit.workflow_complete === true) {
    const resultObj = _parseGateEnvelope(graphInit.result);
    return {
      ...parsedSannin,
      ...graphInit,
      ...(briefSummary ? { brief: briefSummary } : {}),
      status: 'completed',
      phase: 'done',
      confidence: graphInit.confidence ?? resultObj?.confidence ?? wfStatus?.confidence,
      ai_slop_findings: wfStatus?.ai_slop_findings ?? resultObj?.ai_slop_findings,
      akatsukiPassed: wfStatus?.blue_mode_before_kage_verified,
      akatsuki_gate: graphInit.akatsuki_gate ?? wfStatus?.akatsuki_gate ?? wfStatus?.akatsuki_final_gate,
      report: graphInit.report ?? resultObj?.report ?? wfStatus?.report ?? 'Workflow successfully executed and validated.',
      langgraph_checkpoint: checkpoint
    };
  }

  if (parsedSannin.status === 'routed') {
    return {
      ...graphInit,
      ...parsedSannin,
      ...(briefSummary ? { brief: briefSummary } : {}),
      status: 'routed',
      phase: parsedSannin.phase || 'delegation',
      langgraph_checkpoint: checkpoint,
      selected_agent: parsedSannin.selected_agent || graphInit.assigned_agent || (graphInit.status && (graphInit.status as AnyRec).assigned_agent),
    };
  }
  const graphStatusStr = typeof graphInit.status === 'string'
    ? graphInit.status
    : (graphInit.status && typeof (graphInit.status as AnyRec).status === 'string' ? (graphInit.status as AnyRec).status : parsedSannin.status);
  return {
    ...parsedSannin,
    ...graphInit,
    ...(briefSummary ? { brief: briefSummary } : {}),
    status: graphStatusStr || parsedSannin.status,
    selected_agent: parsedSannin.selected_agent || graphInit.assigned_agent || (graphInit.status && (graphInit.status as AnyRec).assigned_agent),
  };
}

function _fallbackWorkflowOnGraphError(ctx: {
  graphErr: Error;
  resolvedTaskDir: unknown;
  dirTaskId: string;
  threadId: string;
  projPath: string;
  sessId: unknown;
  prompt: unknown;
  resolvedClient?: string;
  parsedSannin: AnyRec | null;
  sanninRes: string;
  sdlcCfg: { hitl_mode?: string } | null | undefined;
  args: AnyRec;
}): unknown {
  const { graphErr, resolvedTaskDir, dirTaskId, threadId, projPath, sessId, prompt, resolvedClient, parsedSannin, sanninRes, sdlcCfg, args } = ctx;
  if (typeof logToolCall === 'function') {
    logToolCall('sannin', `task_dir=${String(resolvedTaskDir)} fallback=runMcpWorkflow error=${graphErr.message}`, sanninRes, 'sannin');
  }
  try {
    const { runMcpWorkflow } = require('./workflow_runner') as { runMcpWorkflow: (dir?: string | null, opts?: AnyRec) => string };
    const fallbackRaw = runMcpWorkflow(String(resolvedTaskDir), { ...args, project_path: projPath, session_id: sessId, prompt, client: resolvedClient });
    const fallbackParsed = _parseGateEnvelope(fallbackRaw) as GateEnvelope | null;
    if (fallbackParsed && fallbackParsed.hitl_gate) {
      return _buildAwaitingHumanEnvelope(
        fallbackParsed,
        parsedSannin || { task_id: dirTaskId, task_dir: resolvedTaskDir, client: resolvedClient },
        { phase: fallbackParsed.phase, hitlStage: fallbackParsed.gate === 'gate_2' ? 'gate2' : 'gate1', client: resolvedClient },
        null,
        { thread_id: String(threadId), graph_phase: fallbackParsed.phase }
      );
    }
    return fallbackParsed || fallbackRaw;
  } catch (_) {
    const hitlEnforced = ((sdlcCfg && sdlcCfg.hitl_mode) || 'enabled') !== 'disabled'
      && (!parsedSannin || parsedSannin.execution_track !== 'fast_track');
    if (hitlEnforced) {
      return JSON.stringify({
        status: 'error',
        hitl_fail_closed: true,
        task_id: (parsedSannin && parsedSannin.task_id) || dirTaskId,
        task_dir: String(resolvedTaskDir),
        message: `Workflow graph failed while HITL gates are enabled: ${graphErr.message}`
      });
    }
    return sanninRes;
  }
}

export async function dispatchWorkflowGraphAsync(toolName: string, args: AnyRec, _agent: string): Promise<unknown | null> {
  if (!WORKFLOW_GRAPH_TOOLS.includes(toolName)) return null;

  const prompt = args.prompt || args.task || args.instructions;
  const projPath = String(args.project_path || runtimeState.getWorkspaceRoot());
  const sessId = args.session_id || args.sessionId;
  const sanninRes = String(await runSanninAsync(
    prompt as string,
    _str(args.task_dir),
    projPath,
    sessId as string | null,
    { ...args, deferGraphGateExecution: true }
  ));
  let parsedSannin: AnyRec | null = null;
  try {
    parsedSannin = JSON.parse(sanninRes) as AnyRec;
  } catch (err) { runtimeState.swallow(err, 'workflow_graph_dispatch:parse_sannin_res'); }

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
  const resolvedClient = _validClient(args.client, parsedSannin && parsedSannin.client);

  try {
    const { sanninWorkflowInit } = require('./workflow');
    // Gate answers and client identity must reach the graph state: without
    // `client` the picker degrades to the web picker, and without `choice` a
    // resumed gate is re-raised instead of applied.
    const graphOptions = {
      prompt: prompt || (parsedSannin && parsedSannin.prompt),
      projectPath: projPath,
      tokenBudget,
      threadId,
      autoSignoff,
      selectedAgent: (parsedSannin && (parsedSannin.selected_agent || parsedSannin.assigned_agent)) || undefined,
      choice: args.choice || args.gate_choice || args.gateChoice || args.hitl_choice || args.action,
      refinement: args.refinement || args.feedback || args.notes,
      client: resolvedClient,
      language: args.language ?? args.explicitLanguage ?? args.explicit_language ?? args.lang,
      sessionId: (parsedSannin && parsedSannin.session_id) || sessId,
    };
    let graphInitRes = await sanninWorkflowInit(String(resolvedTaskDir), graphOptions);
    // The per-turn token budget halts the graph mid-flight. A client that made
    // one tool call expects a gate or a result, not a resume instruction, so
    // keep turning until the workflow is parked or done.
    for (let turn = 1; turn < MAX_GRAPH_TURNS && graphInitRes.status === 'paused_budget_exceeded' && !graphInitRes.hitlPending; turn++) {
      graphInitRes = await sanninWorkflowInit(String(resolvedTaskDir), { ...graphOptions, choice: null, refinement: null });
    }
    return _mergeSanninGraphResponse(parsedSannin, graphInitRes, String(threadId));
  } catch (graphErr) {
    return _fallbackWorkflowOnGraphError({
      graphErr: graphErr as Error,
      resolvedTaskDir,
      dirTaskId,
      threadId: String(threadId),
      projPath,
      sessId,
      prompt,
      resolvedClient,
      parsedSannin,
      sanninRes,
      sdlcCfg: _sdlcCfg,
      args
    });
  }
}
