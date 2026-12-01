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
  [key: string]: unknown;
}

type SliceExecutorFn = (task: ExecuteTask, idx: number, status: ExecuteStatus, state: ExecuteState) => Promise<any>;

interface ExecuteConfig {
  configurable?: { thread_id?: string; [key: string]: unknown };
  recursionLimit?: number;
  [key: string]: unknown;
}

const fs = require('fs');
const { resolveWorkflowNodeStatus, saveWorkflowStatus } = require('../../workflow_common');
const { globalCircuitRegistry } = require('../../../circuit_breaker');
const { superviseLifecycleStage, evaluateWorkerTurnAsync } = require('../../../workflow/kage-reviewer/advisor_monitor');
const { runAkatsukiFinalGate } = require('../../../workflow/akatsuki/workflows');
const { runMcpAgentAsync } = require('../../memory_subagent_runner');
const { normalizeAgentName } = require('../../../canonical_agents');
const { getActiveClient } = require('../../runtime_state');
const { detectActiveClient, resolveFirstSpawnClient } = require('../../client_detection');
const { finalizeNodeResult } = require('../budget');
const { getSliceExecutor } = require('../slice_executor_registry');
const { syncTodoAndWalkthrough } = require('../../todo_walkthrough_sync');
const worktree = require('../../worktree_isolation');

function recordCompletedDispatch(status: ExecuteStatus, dispatchId: string | null | undefined): void {
  if (!dispatchId) return;
  status.completed_dispatches = status.completed_dispatches || [];
  if (!status.completed_dispatches.includes(dispatchId)) {
    status.completed_dispatches.push(dispatchId);
  }
}

function _branchFailed(branchResult: any): boolean { // branchResult: per-branch dispatch payload from the runner
  if (!branchResult) return false;
  if (branchResult.spawn_state) return branchResult.spawn_state === 'failed';
  return branchResult.status === 'failed'
    || branchResult.status === 'error'
    || branchResult.status === 'timeout'
    || Boolean(branchResult.error_code);
}

async function _executeTaskBranchConcurrently(task: ExecuteTask, idx: number, status: ExecuteStatus, state: ExecuteState, sliceExecutor: SliceExecutorFn | null | undefined): Promise<{ task: ExecuteTask; branchResult: any; telemetry: Record<string, unknown> }> {
  const startedAt = Date.now();
  await new Promise((resolve) => setTimeout(resolve, 2));
  let branchResult = null;
  const targetAgent = normalizeAgentName(task.agent || status.assigned_agent || 'anbu');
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
    const projectPath = state.projectPath || status.project_path || process.cwd();
    const taskDir = state.taskDir || status.task_dir || '';
    const spawnClient = resolveFirstSpawnClient([
      state.client,
      status.client,
      typeof getActiveClient === 'function' ? getActiveClient() : null,
      detectActiveClient()
    ], 'universal');
    const rawMcp = await runMcpAgentAsync(targetAgent, {
      task: task.task || task.description || `Execute task slice ${task.id}`,
      projectPath,
      taskDir,
      taskId: task.id,
      client: spawnClient,
      worktree: task.worktree_path || null
    });
    let parsedMcp: { agent?: string; model?: string; spawn_directive?: unknown; spawn_error?: unknown } = {};
    try { parsedMcp = JSON.parse(rawMcp); } catch (_) { parsedMcp = {}; }
    // `runMcpAgentAsync` prepares a prompt and a spawn directive; it never starts
    // a child process. Reporting the slice as completed with "exit 0" made an
    // unspawned slice indistinguishable from a finished one, which is how a run
    // could reach Gate 2 having executed nothing. Without a sliceExecutor there
    // is no exit code to cite, so the slice stays pending and carries the
    // directive the client must actually run.
    branchResult = {
      task_id: task.id,
      agent: parsedMcp.agent || targetAgent,
      model: parsedMcp.model || 'inherit',
      spawn_directive: parsedMcp.spawn_directive || null,
      spawn_error: parsedMcp.spawn_error || null,
      summary: `Spawn directive prepared for @${targetAgent} slice (${task.id}); no child process was started by the MCP runner`,
      status: 'spawn_pending',
      spawn_state: 'directive_only',
      child_execution_verified: false,
      validation: []
    };
  }
  const completedAt = Date.now();
  const childVerified = branchResult?.child_execution_verified === true;
  const advisorEval = await evaluateWorkerTurnAsync({
    agent: task.agent || status.assigned_agent || 'anbu',
    taskId: task.id,
    goal: status.prompt || state.prompt || '',
    delegatedTodo: task.task || '',
    summary: branchResult?.summary || `Completed ${task.task || task.id}`,
    ownedFiles: task.owned_files || [],
    filesModified: branchResult?.filesModified || [],
    worktreePath: task.worktree_path || null,
    status: childVerified ? 'completed' : 'spawn_pending',
    validation: branchResult?.validation || []
  });
  return {
    task,
    branchResult,
    telemetry: {
      task_id: task.id,
      agent: task.agent || status.assigned_agent || 'anbu',
      parallel_group: task.parallel_group || status.active_parallel_group || 'parallel_batch',
      started_at: startedAt,
      completed_at: completedAt,
      elapsed_ms: Math.max(1, completedAt - startedAt),
      worktree_path: task.worktree_path || null,
      child_execution_verified: childVerified,
      advisor_status: advisorEval.status,
      advisor_judge_tokens: (advisorEval.judge_usage && advisorEval.judge_usage.total_tokens) || 0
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
  const sliceExecutor = state.sliceExecutor || getSliceExecutor(state.threadId || config?.configurable?.thread_id);
  if ((state.requireExplicitDelegation || status.require_explicit_delegation) && !sliceExecutor) {
    throw new Error('Explicit delegation required: provide a sliceExecutor or delegated dispatch for pending tasks.');
  }

  const branchOutcomes = await Promise.all(
    pendingTasks.map((t, idx) => _executeTaskBranchConcurrently(t, idx, status, state, sliceExecutor))
  );

  status.parallel_execution_telemetry = Array.isArray(status.parallel_execution_telemetry)
    ? status.parallel_execution_telemetry
    : [];

  for (const outcome of branchOutcomes) {
    const verified = outcome.branchResult && outcome.branchResult.child_execution_verified === true;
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
      // The result stays attached so a caller can read the directive it must run;
      // `status` on the task is what marks the slice as unfinished.
      outcome.task.result = outcome.branchResult;
      status.spawn_pending = Array.isArray(status.spawn_pending) ? status.spawn_pending : [];
      status.spawn_pending.push({
        task_id: outcome.task.id,
        agent: outcome.task.agent || null,
        spawn_directive: outcome.task.spawn_directive,
        spawn_error: (outcome.branchResult && outcome.branchResult.spawn_error) || null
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
  if (state.skipAkatsukiBlueMode || status.skip_akatsuki_blue_mode) {
    return;
  }
  const projectPath = state.projectPath || status.project_path || process.cwd();
  try {
    runAkatsukiFinalGate(projectPath, status, {
      taskDir: taskDir || state.taskDir || status.task_dir || null,
      skip_if_not_applicable: false
    });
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
  const defaultReport = 'Documentation synthesized according to Tokubetsu-Jonin engineering standard.';
  if (allCompleted) {
    const mergeOutcome = _tryMergeActiveParallelGroup(status);
    if (!mergeOutcome.ok) {
      throw new Error(mergeOutcome.error || 'Parallel worktree merge-back failed');
    }
    const isRemediating = status.slop_cycles && status.slop_cycles > 0;
    const isDirectSubagent = status.invocation_mode === 'direct_subagent' || state.invocationMode === 'direct_subagent';
    if (isRemediating || isDirectSubagent || status.report || state.report) {
      _runMandatoryAkatsukiPreReview(status, state, taskDir);
      status.phase = 'review';
      status.assigned_agent = 'kage';
      return;
    }
    status.phase = 'document';
    status.assigned_agent = 'tokubetsu-jonin';
    status.report = defaultReport;
    return;
  }

  if (status.phase === 'document') {
    if (!status.report && !state.report) {
      status.report = defaultReport;
    }
    _runMandatoryAkatsukiPreReview(status, state, taskDir);
    status.phase = 'review';
    status.assigned_agent = 'kage';
  }
}

async function executeNode(state: ExecuteState, config: ExecuteConfig = {}): Promise<unknown> {
  const taskDir = state.taskDir || '';
  const status = resolveWorkflowNodeStatus(taskDir, state.status, {});
  const threadId = state.threadId || config?.configurable?.thread_id || '';
  const breakerKey = threadId ? `workflow:${threadId}` : 'workflow';
  const breaker = globalCircuitRegistry.getOrCreate(breakerKey);

  let executionError = null;

  let todoSync = null;
  try {
    const tasks = await completePendingTasks(status, state, config);
    const allCompleted = tasks.length > 0 && tasks.every(t => t.status === 'completed');
    advancePostExecutionPhase(status, state, allCompleted, taskDir);
    superviseLifecycleStage('execute', {
      status,
      taskDir,
      goal: status.prompt || state.prompt || '',
      todos: status.tasks || []
    });

    todoSync = syncTodoAndWalkthrough(status, { client: state.client || status.client || '', taskDir });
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
  const outputPayload = {
    status,
    phase: status.phase || (executionError ? 'error' : 'execute'),
    report: status.report || state.report || '',
    todos: todoSync ? todoSync.todos : undefined,
    walkthrough_steps: todoSync ? todoSync.walkthrough_steps : undefined,
    client_todo_directive: todoSync ? todoSync.client_todo_directive : undefined,
    circuitOpen,
    circuitState: breakerStatus.state,
    error: executionError,
    // A slice whose child was never started cannot be reviewed. Returning here
    // hands the directive to the client, which spawns the child and reports back
    // through `report_from_agent`; the next invoke resumes at this node with the
    // tasks completed. Without this the graph bounced execute -> review ->
    // dispatch until the remediation cap opened the circuit breaker.
    spawnPending,
    spawn_pending: spawnPending ? status.spawn_pending : undefined,
  };

  const nextNode = spawnPending
    ? '__end__'
    : (executionError ? 'node_error' : (outputPayload.phase === 'document' ? 'node_dispatch' : 'node_review'));
  return finalizeNodeResult(state, outputPayload, nextNode, {
    resumeNode: spawnPending ? 'node_execute' : undefined,
    source: {
      status,
      phase: outputPayload.phase,
      report: outputPayload.report,
      circuitOpen,
      circuitState: breakerStatus.state,
      error: executionError,
      spawnPending,
    }
  });
}

export { executeNode };
