'use strict';

/** A workflow task slice as carried in the persisted status document. */
interface ExecuteTask {
  id: string;
  task?: string;
  description?: string;
  agent?: string;
  status?: string;
  owned_files?: string[];
  worktree_path?: string | null;
  parallel_group?: string;
  dispatch_id?: string;
  [key: string]: unknown;
}

/** The persisted workflow status document (untyped on disk, JSON round-tripped). */
interface ExecuteStatus {
  tasks?: ExecuteTask[];
  spawn_pending?: unknown[];
  completed_dispatches?: string[];
  assigned_agent?: string;
  active_parallel_group?: string | null;
  project_path?: string;
  task_dir?: string;
  prompt?: string;
  client?: string;
  phase?: string;
  report?: unknown;
  parallel_execution_telemetry: Array<Record<string, unknown>>;
  parallel_execution_proof?: Record<string, unknown>;
  last_group_merge?: Record<string, unknown>;
  active_parallel_group_order?: string | null;
  slop_cycles?: number;
  invocation_mode?: string;
  [key: string]: unknown;
}

/** The Konoha graph state fields this node reads. */
interface ExecuteState {
  taskDir?: string;
  threadId?: string;
  status?: ExecuteStatus | Record<string, unknown> | null;
  prompt?: string;
  client?: string;
  report?: unknown;
  projectPath?: string;
  sliceResults?: Record<string, unknown>;
  tokenBudget?: number;
  sliceExecutor?: (...args: unknown[]) => unknown;
  subagentSpawner?: (options: Record<string, unknown>) => Promise<Record<string, unknown>>;
  [key: string]: unknown;
}

type SliceExecutorFn = (task: ExecuteTask, idx: number, status: ExecuteStatus, state: ExecuteState) => Promise<any>;
type SubagentSpawnerFn = (options: Record<string, unknown>) => Promise<Record<string, unknown>>;

interface ExecuteConfig {
  configurable?: { thread_id?: string; [key: string]: unknown };
  recursionLimit?: number;
  [key: string]: unknown;
}

const fs = require('fs');
const { resolveWorkflowNodeStatus, saveWorkflowStatus } = require('../../workflow_common');
const { globalCircuitRegistry, normalizeAgentName, getActiveClient, swallow } = require('@konoha/kernel');
const {
  superviseLifecycleStage,
  evaluateWorkerTurnAsync,
  peekPendingAdvisorSteers,
  formatSteerInjectionBlock
} = require('../../../workflow/kage-reviewer/advisor_monitor');
const { runAkatsukiFinalGate } = require('../../../workflow/akatsuki/workflows');
const { clearFailedGateCacheOnRemediate } = require('./remediate');
const { runMcpAgentAsync } = require('../../memory_subagent_runner');
const { detectActiveClient, resolveFirstSpawnClient } = require('../../client_detection');
const { finalizeNodeResult } = require('../budget');
const { getSliceExecutor, getSubagentSpawner } = require('../slice_executor_registry');
const { canonicalClientKey, validateSpawnCapability, spawnSubagent, HARNESS_BINARIES } = require('../../subagent_spawner');
const { serializeSpawnContext } = require('../../subagent_spawner_harness');
const { syncTodoAndWalkthrough } = require('../../todo_walkthrough_sync');
const { buildCompactChildBranchResult, buildCompactChildReplies } = require('./execute_reply_helpers');
const worktree = require('../../worktree_isolation');

function recordCompletedDispatch(status: ExecuteStatus, dispatchId: string | null | undefined): void {
  if (!dispatchId) return;
  status.completed_dispatches = status.completed_dispatches || [];
  if (!status.completed_dispatches.includes(dispatchId)) {
    status.completed_dispatches.push(dispatchId);
  }
}

function _branchFailed(branchResult: Record<string, unknown> | null | undefined): boolean {
  if (!branchResult) return false;
  if (branchResult.spawn_state) return branchResult.spawn_state === 'failed';
  return branchResult.status === 'failed'
    || branchResult.status === 'error'
    || branchResult.status === 'timeout'
    || Boolean(branchResult.error_code);
}

function _isVerifiedAdvisorSteer(steer: unknown): steer is Record<string, unknown> {
  if (!steer || typeof steer !== 'object') return false;
  const s = steer as Record<string, unknown>;
  return s.origin === 'advisor'
    && typeof s.advisor_id === 'string'
    && s.advisor_id.trim().length > 0
    && typeof s.directive === 'string'
    && s.directive.trim().length > 0;
}

function _collectDirectiveSteers(
  delivered: Array<Record<string, unknown>> | undefined,
  taskDir: string,
  targetAgent: string,
  taskId: string,
  status: ExecuteStatus
): { steers: Array<Record<string, unknown>>; steeringDirective: string | undefined } {
  const queuedSteers = (peekPendingAdvisorSteers(taskDir, targetAgent, { taskId }) as Array<Record<string, unknown>>)
    .filter((s) => _isVerifiedAdvisorSteer(s));
  const statusSteers = (Array.isArray(status.advisor_steers) ? status.advisor_steers : [])
    .filter((s): s is Record<string, unknown> => _isVerifiedAdvisorSteer(s) && s.status === 'pending')
    .filter((s) => {
      const sAgent = s.target_agent ? normalizeAgentName(String(s.target_agent)) : '';
      if (!sAgent) return false;
      if (sAgent === targetAgent) return true;
      if (taskId && s.task_id === taskId) return true;
      return sAgent === 'sannin' || sAgent === 'worker';
    });
  const verifiedDelivered = (Array.isArray(delivered) ? delivered : []).filter((s) => _isVerifiedAdvisorSteer(s));
  const combinedSteers: Array<Record<string, unknown>> = [];
  const seenSteerIds = new Set<string>();
  for (const s of [...verifiedDelivered, ...queuedSteers, ...statusSteers]) {
    const sid = String(s.id || s.directive || '');
    if (!sid || seenSteerIds.has(sid)) continue;
    seenSteerIds.add(sid);
    combinedSteers.push(s);
  }
  const steeringDirective = combinedSteers.length > 0 ? formatSteerInjectionBlock(combinedSteers) : undefined;
  return { steers: combinedSteers, steeringDirective };
}

// Every supported harness is an open harness: the orchestrator never branches on
// the client identity. A client that can host a child may spawn it natively; any
// client that cannot is handed a directive and spawns it from its own loop. The
// registry below is the only authority on which clients exist, so a new harness
// is added in one place and needs no control-flow change here.
const OPEN_HARNESS_CLIENTS = new Set(Object.keys(HARNESS_BINARIES));

function _resolveHarnessSpawn(
  rawClient: unknown,
  injectedSpawner: SubagentSpawnerFn | null | undefined
): { attempt: boolean; client: string; useInjected: boolean; capabilityError: Record<string, unknown> | null } {
  const client = canonicalClientKey(typeof rawClient === 'string' ? rawClient : '');
  if (!OPEN_HARNESS_CLIENTS.has(client)) return { attempt: false, client, useInjected: false, capabilityError: null };
  if (process.env.KONOHA_DISABLE_AUTO_SPAWN === '1' || process.env.KONOHA_DISABLE_AUTO_SPAWN === 'true') {
    return { attempt: false, client, useInjected: false, capabilityError: null };
  }
  if (typeof injectedSpawner === 'function') return { attempt: true, client, useInjected: true, capabilityError: null };
  // A blocking headless child inside `sannin` is what timed out four times on
  // `claude -p`: the orchestrator must return the directive in its own turn
  // instead of waiting on another model turn. Only an explicit opt-in pays that.
  const forceEnable = process.env.KONOHA_AUTO_SPAWN === '1' || process.env.KONOHA_AUTO_SPAWN === 'true';
  if (!forceEnable) return { attempt: false, client, useInjected: false, capabilityError: null };
  const capability = validateSpawnCapability(client, { execute: true });
  if (capability && capability.ok) return { attempt: true, client, useInjected: false, capabilityError: null };
  // The caller opted in and still cannot run a child. Hand back the gate's own
  // payload so the reason survives instead of being flattened into a directive.
  return { attempt: false, client, useInjected: false, capabilityError: (capability && capability.payload) || null };
}

async function _executeTaskBranchConcurrently(
  task: ExecuteTask,
  idx: number,
  status: ExecuteStatus,
  state: ExecuteState,
  sliceExecutor: SliceExecutorFn | null | undefined,
  subagentSpawner?: SubagentSpawnerFn | null
): Promise<{ task: ExecuteTask; branchResult: Record<string, unknown> | null; telemetry: Record<string, unknown>; advisorEval: Record<string, unknown> | null }> {
  const startedAt = Date.now();
  await new Promise((resolve) => setTimeout(resolve, 2));
  let branchResult: Record<string, unknown> | null = null;
  const targetAgent = normalizeAgentName(task.agent || status.assigned_agent || 'anbu');
  const projectPath = state.projectPath || status.project_path || process.cwd();
  const taskDir = state.taskDir || status.task_dir || '';
  const spawnClient = resolveFirstSpawnClient([
    state.client,
    status.client,
    typeof getActiveClient === 'function' ? getActiveClient() : null,
    detectActiveClient()
  ], 'universal');

  if (typeof sliceExecutor === 'function') {
    branchResult = await sliceExecutor(task, idx, status, state);
    // A sliceExecutor is the caller's own trusted executor: it ran the work and
    // reports the outcome. Absent an explicit denial, its documented `completed`
    // status is the completion signal — the MCP runner path below is the one
    // that never spawns anything and therefore never earns that status.
    if (branchResult && branchResult.child_execution_verified === undefined) {
      branchResult.child_execution_verified = branchResult.status === 'completed';
    }
  } else {
    const autoSpawn = _resolveHarnessSpawn(spawnClient, subagentSpawner);
    // A capability gate that fired before launch is a real environment failure:
    // keep its payload so the missing binary is reported, never smoothed over.
    let deferredSpawnFailure: Record<string, unknown> | null = autoSpawn.capabilityError;

    if (autoSpawn.attempt) {
      const { steers: combinedSteers, steeringDirective } = _collectDirectiveSteers(undefined, taskDir, targetAgent, task.id, status);
      const runnerFn = autoSpawn.useInjected && subagentSpawner ? subagentSpawner : spawnSubagent;
      const spawnRes = await runnerFn({
        agent: targetAgent,
        task: task.task || task.description || `Execute task slice ${task.id}`,
        context: serializeSpawnContext(status.brief, 300) || undefined,
        constraints: steeringDirective || null,
        skills: Array.isArray(task.skills) ? task.skills : (Array.isArray(status.routed_skills) ? status.routed_skills : []),
        projectPath,
        cwd: task.worktree_path || projectPath,
        taskDir: taskDir || null,
        taskId: task.id,
        dispatchId: task.dispatch_id || null,
        sessionId: typeof status.session_id === 'string' ? status.session_id : null,
        flowHash: typeof status.flow_hash === 'string' ? status.flow_hash : null,
        client: autoSpawn.client,
        execute: true,
        autoReport: true
      });
      if (spawnRes && spawnRes.ok === true) {
        const verifiedSummary = typeof spawnRes.summary === 'string' && spawnRes.summary.trim()
          ? spawnRes.summary.trim()
          : `Spawned @${targetAgent} child via ${autoSpawn.client}${spawnRes.child_pid ? ` (pid ${spawnRes.child_pid})` : ''}`;
        const validation = Array.isArray(spawnRes.validation) && spawnRes.validation.length > 0
          ? spawnRes.validation
          : [`child_spawn_verified:${targetAgent}:${autoSpawn.client} (exit 0)`];
        branchResult = buildCompactChildBranchResult({
          spawnRes,
          taskId: task.id,
          targetAgent,
          client: autoSpawn.client,
          verifiedSummary,
          validation,
          combinedSteers,
          steeringDirective
        });
      } else {
        deferredSpawnFailure = spawnRes && typeof spawnRes === 'object' ? spawnRes : { ok: false, error: `Child spawn failed for @${targetAgent}.` };
      }
    }

    if (!branchResult) {
      const { runDelegatedSliceViaSpecialistGraph } = require('../agent_graphs') as typeof import('../agent_graphs');
      const { rawMcp, langgraph } = await runDelegatedSliceViaSpecialistGraph({
        targetAgent, task, projectPath, taskDir, spawnClient, parentThreadId: state.threadId || null, status, runner: (a, o) => runMcpAgentAsync(a, o)
      });
      let parsedMcp: {
        agent?: string; model?: string; spawn_directive?: unknown; spawn_error?: unknown;
        advisor_steers_delivered?: Array<Record<string, unknown>>; langgraph?: unknown; langchain?: unknown;
      } = {};
      try { parsedMcp = JSON.parse(rawMcp); } catch (err) { swallow(err, 'execute_node:parse_raw_mcp'); parsedMcp = {}; }
      const { steers: combinedSteers, steeringDirective } = _collectDirectiveSteers(
        parsedMcp.advisor_steers_delivered,
        taskDir,
        targetAgent,
        task.id,
        status
      );
      const errCode = deferredSpawnFailure && typeof deferredSpawnFailure.error_code === 'string'
        ? deferredSpawnFailure.error_code
        : '';
      // A missing harness binary is an environment defect the operator must fix,
      // not a capability gap like `pi` without its subagent extension. Only the
      // latter is "unavailable"; the former has to read as a failed spawn.
      const isUnavailable = errCode === 'UNSUPPORTED_NATIVE_SPAWN';
      const isRealFailure = Boolean(deferredSpawnFailure && !isUnavailable);
      const mcpSpawnError = (parsedMcp.spawn_error && typeof parsedMcp.spawn_error === 'object')
        ? (parsedMcp.spawn_error as Record<string, unknown>)
        : null;
      const spawnError = (deferredSpawnFailure || mcpSpawnError || null) as Record<string, unknown> | null;
      const cliFallback = (spawnError && typeof spawnError.cli_fallback === 'string' && spawnError.cli_fallback)
        || (mcpSpawnError && typeof mcpSpawnError.cli_fallback === 'string' && mcpSpawnError.cli_fallback)
        || null;
      branchResult = {
        task_id: task.id,
        agent: parsedMcp.agent || targetAgent,
        model: parsedMcp.model || 'inherit',
        spawn_directive: parsedMcp.spawn_directive || null,
        cli_fallback: cliFallback,
        spawn_error: spawnError,
        error_code: errCode || undefined,
        pending_advisor_steers: combinedSteers.length > 0 ? combinedSteers : undefined,
        steering_directive: steeringDirective,
        langgraph: parsedMcp.langgraph || langgraph,
        langchain: parsedMcp.langchain || undefined,
        summary: isRealFailure
          ? String(deferredSpawnFailure?.error || `Child spawn failed for @${targetAgent} (${task.id})`)
          : `Spawn directive prepared for @${targetAgent} slice (${task.id}); no child process was started by the MCP runner`,
        status: isRealFailure ? 'failed' : 'spawn_pending',
        spawn_state: isRealFailure ? 'failed' : 'directive_only',
        child_execution_verified: false,
        validation: []
      };
    }
  }
  const completedAt = Date.now();
  const childVerified = branchResult?.child_execution_verified === true;
  const executedWorker = childVerified;
  const branchStatus = childVerified ? 'completed' : (branchResult?.status === 'failed' ? 'failed' : 'spawn_pending');
  const branchValidation = Array.isArray(branchResult?.validation)
    ? branchResult.validation
    : (childVerified ? ['sliceExecutor verified (exit 0)'] : []);
  const advisorEval = executedWorker
    ? await evaluateWorkerTurnAsync({
        agent: targetAgent,
        taskId: task.id,
        goal: status.prompt || state.prompt || '',
        plan: status.plan || state.plan || '',
        delegatedTodo: task.task || task.description || '',
        todos: status.tasks || [],
        summary: branchResult?.summary || `Completed ${task.task || task.id}`,
        ownedFiles: task.owned_files || [],
        filesCreated: Array.isArray(branchResult?.filesCreated) ? branchResult.filesCreated : [],
        filesModified: Array.isArray(branchResult?.filesModified) ? branchResult.filesModified : [],
        worktreePath: task.worktree_path || null,
        projectPath,
        taskDir: taskDir || undefined,
        workflowStatus: status,
        client: spawnClient,
        checkDiskExistence: Boolean(branchResult?.checkDiskExistence),
        status: branchStatus,
        validation: branchValidation
      })
    : { status: 'IDLE_OK', interrupted: false, judge_usage: null };
  return {
    task,
    branchResult,
    advisorEval,
    telemetry: {
      task_id: task.id,
      agent: targetAgent,
      parallel_group: task.parallel_group || status.active_parallel_group || 'parallel_batch',
      started_at: startedAt,
      completed_at: completedAt,
      elapsed_ms: Math.max(1, completedAt - startedAt),
      worktree_path: task.worktree_path || null,
      child_execution_verified: childVerified,
      advisor_status: advisorEval.status,
      advisor_interrupted: Boolean(advisorEval.interrupted),
      advisor_judge_tokens: (advisorEval.judge_usage && (advisorEval.judge_usage as { total_tokens?: number }).total_tokens) || 0
    }
  };
}

async function completePendingTasks(status: ExecuteStatus, state: ExecuteState, config: ExecuteConfig): Promise<ExecuteTask[]> {
  const tasks = status.tasks || [];
  const pendingTasks = tasks.filter(t => t.status !== 'completed');
  // The previous turn's directives are stale by definition: a slice that was
  // reported complete is no longer waiting on a child, and leaving the old entry
  // in place made the graph end on a spawn that had already happened.
  status.spawn_pending = [];
  if (pendingTasks.length === 0) return tasks;

  const sliceResults = state.sliceResults;
  if (sliceResults && typeof sliceResults === 'object' && Object.keys(sliceResults).length > 0) {
    for (const t of tasks) {
      if (t.status !== 'completed' && sliceResults[t.id]) {
        t.status = 'completed';
        t.result = sliceResults[t.id];
        recordCompletedDispatch(status, t.dispatch_id);
      }
    }
    return tasks;
  }

  // `state.sliceExecutor` covers a direct node call; the registry covers a graph run,
  // because LangGraph rebuilds `configurable` and would drop a caller's function.
  const threadKey = state.threadId || config?.configurable?.thread_id;
  const sliceExecutor = state.sliceExecutor || getSliceExecutor(threadKey);
  const subagentSpawner = typeof state.subagentSpawner === 'function' ? state.subagentSpawner : getSubagentSpawner(threadKey);
  if ((state.requireExplicitDelegation || status.require_explicit_delegation) && !sliceExecutor) {
    throw new Error('Explicit delegation required: provide a sliceExecutor or delegated dispatch for pending tasks.');
  }

  const branchOutcomes = await Promise.all(
    pendingTasks.map((t, idx) => _executeTaskBranchConcurrently(t, idx, status, state, sliceExecutor, subagentSpawner))
  );

  status.parallel_execution_telemetry = Array.isArray(status.parallel_execution_telemetry)
    ? status.parallel_execution_telemetry
    : [];

  for (const outcome of branchOutcomes) {
    const verified = outcome.branchResult && outcome.branchResult.child_execution_verified === true;
    const interrupted = Boolean(outcome.advisorEval && outcome.advisorEval.interrupted);
    if (interrupted) {
      outcome.task.advisor_interrupted = true;
      outcome.task.advisor_violations = outcome.advisorEval?.violations || [];
      outcome.task.steering_directive = outcome.advisorEval?.directive || null;
    } else {
      delete outcome.task.advisor_interrupted;
    }
    if (verified) {
      outcome.task.status = 'completed';
      outcome.task.spawn_state = 'completed';
      outcome.task.result = outcome.branchResult;
      recordCompletedDispatch(status, outcome.task.dispatch_id);
    } else {
      // No child process produced this slice. Keep it visible as pending work and
      // hand the directive back so the client can actually spawn it; the review
      // node's delegation guard then routes to dispatch instead of Gate 2.
      outcome.task.status = 'spawn_pending';
      // `failed` when the attempt actually ran and lost; `directive_only` when
      // nothing was ever started and the client still owes the spawn.
      outcome.task.spawn_state = _branchFailed(outcome.branchResult) ? 'failed' : 'directive_only';
      outcome.task.spawn_directive = (outcome.branchResult && outcome.branchResult.spawn_directive) || null;
      // A failed capability gate must name its cause on the task itself, not only
      // inside the nested result a downstream reader may never unwrap.
      const branchErrorCode = outcome.branchResult?.error_code;
      if (typeof branchErrorCode === 'string' && branchErrorCode) outcome.task.error_code = branchErrorCode;
      else delete outcome.task.error_code;
      // The result stays attached so a caller can read the directive it must run;
      // `status` on the task is what marks the slice as unfinished.
      outcome.task.result = outcome.branchResult;
      status.spawn_pending = Array.isArray(status.spawn_pending) ? status.spawn_pending : [];
      status.spawn_pending.push({
        task_id: outcome.task.id,
        agent: outcome.task.agent || null,
        spawn_directive: outcome.task.spawn_directive,
        cli_fallback: outcome.branchResult?.cli_fallback || null,
        spawn_error: (outcome.branchResult && outcome.branchResult.spawn_error) || null,
        error_code: outcome.branchResult?.error_code || undefined,
        pending_advisor_steers: outcome.branchResult?.pending_advisor_steers || undefined,
        steering_directive: outcome.branchResult?.steering_directive || undefined
      });
    }
    outcome.task.started_at = outcome.telemetry.started_at;
    outcome.task.completed_at = verified ? outcome.telemetry.completed_at : null;
    status.parallel_execution_telemetry.push(outcome.telemetry);
  }
  // The status phase is what a resumed call and the delegation guard read; a slice
  // waiting on its client belongs to the execute stage, not to whatever phase the
  // previous node left behind.
  if (status.spawn_pending.length > 0) {
    status.phase = 'execute';
  }
  if (branchOutcomes.length >= 2 && branchOutcomes.every(o => o.branchResult && o.branchResult.child_execution_verified === true)) {
    status.parallel_execution_proof = {
      concurrent_count: branchOutcomes.length,
      branches: status.parallel_execution_telemetry.slice(-branchOutcomes.length),
      verified_at: new Date().toISOString()
    };
  }
  return tasks;
}

function _tryMergeActiveParallelGroup(status: ExecuteStatus): { ok: boolean; error?: string } {
  if (!status.active_parallel_group) return { ok: true };
  const groupName = status.active_parallel_group;
  try {
    const mergeBack = worktree.mergeBackParallelGroup({ status, groupName });
    if (!mergeBack || !mergeBack.ok) {
      const reason = (mergeBack && 'reason' in mergeBack && mergeBack.reason)
        ? String(mergeBack.reason)
        : `Failed to merge parallel worktree group '${groupName}'`;
      (status as Record<string, unknown>).last_group_merge_error = reason;
      return { ok: false, error: reason };
    }
    (status.tasks || []).filter(t => t.parallel_group === groupName).forEach(t => { t.worktree_merged = true; });
    status.last_group_merge = {
      group: mergeBack.group,
      results: (mergeBack.results || []).map((r: { task_id?: unknown; merged?: unknown; reason?: unknown } | string) => (typeof r === 'string' ? { task_id: r, merged: false, reason: null } : { task_id: r.task_id, merged: r.merged, reason: r.reason }))
    };
    delete (status as Record<string, unknown>).last_group_merge_error;
    status.active_parallel_group = null;
    status.active_parallel_group_order = null;
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    (status as Record<string, unknown>).last_group_merge_error = msg;
    process.stderr.write(`[workflow execute] worktree merge-back error (${groupName}): ${msg}\n`);
    return { ok: false, error: msg };
  }
}

function _runMandatoryAkatsukiPreReview(status: ExecuteStatus, state: ExecuteState, taskDir: string): unknown {
  if (state.skipAkatsukiBlueMode || status.skip_akatsuki_blue_mode) return;
  const projectPath = state.projectPath || status.project_path || process.cwd();
  const effectiveTaskDir = taskDir || state.taskDir || status.task_dir || '';
  try {
    if (typeof status.slop_cycles === 'number' && status.slop_cycles > 0) clearFailedGateCacheOnRemediate(status, effectiveTaskDir);
    runAkatsukiFinalGate(projectPath, status, { taskDir: effectiveTaskDir || null, skip_if_not_applicable: false });
  } catch (err) {
    status.akatsuki_gate = {
      gate: 'akatsuki_security',
      mode: 'blue',
      decision: 'failed',
      passed: false,
      reason: `Akatsuki Blue Mode execution error: ${err instanceof Error ? err.message : String(err)}`
    };
  }
}

function advancePostExecutionPhase(status: ExecuteStatus, state: ExecuteState, allCompleted: boolean, taskDir: string): void {
  const docSlice = (status.tasks || []).find((t) => normalizeAgentName(t.agent || '') === 'tokubetsu_jonin' && t.status === 'completed');
  const rawDocSummary = docSlice?.result && typeof docSlice.result === 'object'
    ? (docSlice.result as { summary?: unknown }).summary
    : (typeof docSlice?.result === 'string' ? docSlice.result : undefined);
  const docSummary = typeof rawDocSummary === 'string' && rawDocSummary.trim() ? rawDocSummary.trim() : '';

  if (status.phase === 'document') {
    const curDisp = status.current_dispatch as { id?: string; phase?: string } | null | undefined;
    const dispRes = curDisp?.phase === 'document' && curDisp.id && (status.completed_dispatches || []).includes(curDisp.id)
      ? (status.dispatch_results as Record<string, unknown> | undefined)?.[curDisp.id]
      : undefined;
    const realReport = (typeof dispRes === 'string' && dispRes.trim()) ? dispRes.trim() : docSummary;
    if (realReport && !status.report && !state.report) status.report = realReport;
    _runMandatoryAkatsukiPreReview(status, state, taskDir);
    status.phase = 'review';
    status.assigned_agent = 'kage';
    return;
  }

  if (allCompleted) {
    const mergeOutcome = _tryMergeActiveParallelGroup(status);
    if (!mergeOutcome.ok) throw new Error(mergeOutcome.error || 'Parallel worktree merge-back failed');
    const isRemediating = status.slop_cycles && status.slop_cycles > 0;
    const isDirectSubagent = status.invocation_mode === 'direct_subagent' || state.invocationMode === 'direct_subagent';
    if (docSummary && !status.report && !state.report) status.report = docSummary;
    if (isRemediating || isDirectSubagent || status.report || state.report) {
      _runMandatoryAkatsukiPreReview(status, state, taskDir);
      status.phase = 'review';
      status.assigned_agent = 'kage';
      return;
    }
    status.phase = 'document';
    status.assigned_agent = 'tokubetsu-jonin';
  }
}

function _buildExecutionWorkerEvent(status: ExecuteStatus, state: ExecuteState): Record<string, unknown> | undefined {
  const tasks = Array.isArray(status.tasks) ? status.tasks : [];
  const executed = tasks.filter((t) => {
    const res = t && t.result && typeof t.result === 'object' ? (t.result as Record<string, unknown>) : null;
    return Boolean(res && res.spawn_state !== 'directive_only');
  });
  if (executed.length === 0) return undefined;
  const prioritized = executed.find((t) => Boolean(t.advisor_interrupted) || t.status === 'failed')
    || executed[executed.length - 1];
  const res = (prioritized.result && typeof prioritized.result === 'object' ? prioritized.result : {}) as Record<string, unknown>;
  const projectPath = state.projectPath || status.project_path || process.cwd();
  return {
    taskId: prioritized.id,
    agent: prioritized.agent || res.agent || status.assigned_agent || 'anbu',
    status: prioritized.status || res.status || 'completed',
    delegatedTodo: prioritized.task || prioritized.description || '',
    goal: status.prompt || state.prompt || '',
    plan: status.plan || state.plan || '',
    todos: tasks,
    summary: res.summary || `Executed slice ${prioritized.id}`,
    ownedFiles: Array.isArray(prioritized.owned_files) ? prioritized.owned_files : [],
    filesCreated: Array.isArray(res.filesCreated) ? res.filesCreated : [],
    filesModified: Array.isArray(res.filesModified) ? res.filesModified : [],
    worktreePath: prioritized.worktree_path || null,
    projectPath,
    checkDiskExistence: Boolean(res.checkDiskExistence),
    validation: Array.isArray(res.validation)
      ? res.validation
      : (res.child_execution_verified === true ? ['sliceResult verified (exit 0)'] : [])
  };
}

function _collectPendingAdvisorSteers(status: ExecuteStatus, taskDir: string): Array<Record<string, unknown>> {
  const fromQueue = ((peekPendingAdvisorSteers(taskDir) || []) as Array<Record<string, unknown>>)
    .filter((s) => _isVerifiedAdvisorSteer(s));
  const fromStatus = (Array.isArray(status.advisor_steers) ? status.advisor_steers : [])
    .filter((s): s is Record<string, unknown> => _isVerifiedAdvisorSteer(s) && s.status === 'pending');
  const spawnEntries = Array.isArray(status.spawn_pending) ? status.spawn_pending : [];
  const fromSpawns = spawnEntries.flatMap((entry) => {
    const steers = entry && typeof entry === 'object' ? (entry as Record<string, unknown>).pending_advisor_steers : null;
    return Array.isArray(steers) ? steers.filter((s): s is Record<string, unknown> => _isVerifiedAdvisorSteer(s)) : [];
  });
  const combined: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  for (const s of [...fromQueue, ...fromStatus, ...fromSpawns]) {
    const key = String(s.id || s.directive || '');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    combined.push(s);
  }
  return combined;
}

async function executeNode(state: ExecuteState, config: ExecuteConfig = {}): Promise<unknown> {
  const taskDir = state.taskDir || '';
  const status = resolveWorkflowNodeStatus(taskDir, state.status, {});
  const { buildLanguageStateFields, enforceOrInitializeTaskLanguageContract } = require('../../language_contract_boundary') as typeof import('../../language_contract_boundary');
  const langFields = buildLanguageStateFields(enforceOrInitializeTaskLanguageContract({ status, state, contextLabel: 'executeNode', allowAutoInit: true }));
  const threadId = state.threadId || config?.configurable?.thread_id || '';
  const breakerKey = threadId ? `workflow:${threadId}` : 'workflow';
  const breaker = globalCircuitRegistry.getOrCreate(breakerKey);

  let executionError = null;

  let execSupervision: Record<string, unknown> | null = null;
  let executedTasks: ExecuteTask[] = [];
  try {
    const tasks = await completePendingTasks(status, state, config);
    executedTasks = tasks;
    const allCompleted = tasks.length > 0 && tasks.every(t => t.status === 'completed');
    advancePostExecutionPhase(status, state, allCompleted, taskDir);
    const workerEvent = _buildExecutionWorkerEvent(status, state);
    execSupervision = superviseLifecycleStage('execute', {
      status,
      taskDir,
      projectPath: state.projectPath || status.project_path || process.cwd(),
      client: state.client || status.client,
      goal: status.prompt || state.prompt || '',
      plan: status.plan || state.plan || '',
      todos: status.tasks || [],
      ...(workerEvent?.agent ? { targetAgent: String(workerEvent.agent) } : {}),
      workerEvent
    }) as Record<string, unknown>;
    if (execSupervision?.interrupted && workerEvent?.taskId) {
      const flagged = tasks.find((t) => t.id === workerEvent.taskId);
      if (flagged) {
        flagged.advisor_interrupted = true;
        flagged.advisor_violations = execSupervision.violations || [];
      }
    }

    syncTodoAndWalkthrough(status, { client: state.client || status.client || '', taskDir });
    if (taskDir) {
      fs.mkdirSync(taskDir, { recursive: true });
      saveWorkflowStatus(taskDir, status);
    }
  } catch (err) {
    executionError = err instanceof Error ? err.message : String(err);
  }

  const breakerStatus = breaker.getStatus();
  const circuitOpen = breakerStatus.state === 'OPEN';

  const spawnPending = Array.isArray(status.spawn_pending) && status.spawn_pending.length > 0;
  const pendingSteers = _collectPendingAdvisorSteers(status, taskDir);
  const spawnDirectiveLine = Array.isArray(status.spawn_pending)
    ? (status.spawn_pending as Array<Record<string, unknown>>).map((s) => s.steering_directive).find((v) => typeof v === 'string' && v.length > 0)
    : undefined;
  const steeringDirective = typeof spawnDirectiveLine === 'string'
    ? spawnDirectiveLine
    : (pendingSteers.length > 0 ? formatSteerInjectionBlock(pendingSteers) : undefined);
  const advisorInterrupted = Boolean(execSupervision?.interrupted || executedTasks.some((t) => Boolean(t.advisor_interrupted)));
  const childReplies = buildCompactChildReplies(executedTasks);
  const primaryReply = childReplies[0] || null;
  const resolvedTaskId = (typeof status.task_id === 'string' && status.task_id) || (primaryReply ? primaryReply.task_id : null);
  const outputPayload = {
    status,
    ...langFields,
    phase: status.phase || (executionError ? 'error' : 'execute'),
    task_id: resolvedTaskId,
    record_id: primaryReply ? primaryReply.record_id : null,
    child_replies: childReplies.length > 0 ? childReplies : undefined,
    advisor_review: execSupervision || undefined,
    advisor_interrupted: advisorInterrupted,
    pending_advisor_steers: pendingSteers.length > 0 ? pendingSteers : undefined,
    steering_directive: steeringDirective,
    circuitOpen,
    circuitState: breakerStatus.state,
    error: executionError,
    // A slice whose child was never started cannot be reviewed. Returning here
    // hands the directive to the client, which spawns the child and reports back
    // through `report_from_agent`; the next invoke resumes at this node with the
    // tasks completed. Without this the graph bounced execute -> review ->
    // dispatch until the remediation cap opened the circuit breaker.
    spawnPending,
    delegationPending: false,
    spawn_pending: spawnPending ? status.spawn_pending : undefined,
  };

  const nextNode = spawnPending
    ? '__end__'
    : (executionError ? 'node_error' : (outputPayload.phase === 'document' ? 'node_dispatch' : 'node_review'));
  const finalized = finalizeNodeResult(state, outputPayload, nextNode, {
    resumeNode: spawnPending ? 'node_execute' : undefined,
    source: {
      phase: outputPayload.phase,
      taskId: outputPayload.task_id,
      recordId: outputPayload.record_id,
      taskCount: executedTasks.length,
      advisorInterrupted,
      circuitOpen,
      circuitState: breakerStatus.state,
      error: executionError,
      spawnPending,
    }
  });
  return spawnPending ? { ...finalized, budgetExceeded: false } : finalized;
}

export { executeNode };
