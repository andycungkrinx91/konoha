'use strict';

const fs = require('fs');
const { resolveWorkflowNodeStatus, saveWorkflowStatus } = require('../../workflow_common');
const { _dispatchExecutePhase, _dispatchDocumentPhase } = require('../../workflow_runner');
const { finalizeNodeResult } = require('../budget');
const { getActiveClient, getWorkspaceRoot } = require('@konoha/kernel');
const { detectActiveClient, resolveFirstSpawnClient } = require('../../client_detection');
const { buildSpawnDirective, buildParallelSpawnDirective } = require('../../lazy_subagent');
const { consumeAdvisorSteerContext } = require('../../../workflow/kage-reviewer/advisor_monitor');
const { syncTodoAndWalkthrough } = require('../../todo_walkthrough_sync');
const { formatBriefBlock } = require('./brief');

interface DispatchState {
  taskDir?: string;
  status?: Record<string, any> | null;
  todos?: unknown[];
  client?: string | null;
  prompt?: string;
  tokenBudget?: number;
}

function _markStatusSteersDelivered(status: Record<string, any>, delivered: Array<Record<string, any>>): void {
  if (!Array.isArray(status?.advisor_steers) || !Array.isArray(delivered) || delivered.length === 0) return;
  const deliveredById = new Map<string, string>();
  for (const d of delivered) {
    if (d && typeof d.id === 'string' && d.id) {
      deliveredById.set(d.id, typeof d.delivered_at === 'string' ? d.delivered_at : new Date().toISOString());
    }
  }
  if (deliveredById.size === 0) return;
  for (const s of status.advisor_steers) {
    if (s && typeof s === 'object' && typeof s.id === 'string' && deliveredById.has(s.id) && s.status === 'pending') {
      s.status = 'delivered';
      s.delivered_at = deliveredById.get(s.id);
    }
  }
}

function _finalizeParallelDispatch(params: {
  state: DispatchState;
  status: Record<string, any>;
  parsed: Array<Record<string, any>>;
  taskDir: string;
  client: string;
  projectPath: string;
  langFields: Record<string, unknown>;
  languageAnchor?: string;
}): unknown {
  const { state, status, parsed, taskDir, client, projectPath, langFields, languageAnchor } = params;
  const parallelDispatches: Array<Record<string, any>> = parsed.map((d) => {
    const assignedAgent = d.agent || status.assigned_agent;
    const skills = d.skills || status.routed_skills || status.skills || [];
    const steerCtx = consumeAdvisorSteerContext(taskDir, assignedAgent, { taskId: d.task_id, workflowStatus: status });
    _markStatusSteersDelivered(status, steerCtx.pending);
    const taskPrompt = [d.task || state.prompt || '', formatBriefBlock(status.brief), steerCtx.block]
      .filter(Boolean)
      .join('\n\n');
    const spawnDirective = buildSpawnDirective({
      client,
      agent: assignedAgent,
      skills,
      projectPath: d.worktree_path || projectPath,
      prompt: taskPrompt,
      taskDir: taskDir || undefined,
      languageAnchor,
      worktree: d.worktree_path ? { worktree_path: d.worktree_path, branch: d.branch, base_sha: d.base_sha } : null
    });
    return {
      ...d,
      skills,
      turn_budget: state.tokenBudget || 8192,
      spawn_directive: spawnDirective,
      // The MCP runner prepares a directive; it never starts the child.
      spawn_state: 'directive_only',
      advisor_steers: steerCtx.pending.length > 0 ? steerCtx.pending : undefined,
      todo: {
        id: d.task_id,
        task: d.task,
        agent: assignedAgent,
        worktree_path: d.worktree_path || undefined,
        branch: d.branch || undefined
      }
    };
  });
  const parallelDirective = buildParallelSpawnDirective({
    client,
    projectPath,
    taskDir: taskDir || undefined,
    languageAnchor,
    dispatches: parallelDispatches
  });
  const todoSync = syncTodoAndWalkthrough(status, { client, taskDir });
  if (taskDir) saveWorkflowStatus(taskDir, status);
  const batchEnvelope = {
    status: 'parallel_ready',
    phase: 'execute',
    parallel_group: status.active_parallel_group || 'parallel_group_1',
    parallel_dispatches: parallelDispatches,
    parallel_spawn_directive: parallelDirective,
    advisor_supervisor: status.advisor_supervisor,
    todos: todoSync.todos,
    walkthrough_steps: todoSync.walkthrough_steps,
    client_todo_directive: todoSync.client_todo_directive,
    turn_budget: state.tokenBudget || 8192,
    task_dir: taskDir
  };
  const payload = {
    status,
    ...langFields,
    phase: 'execute',
    todos: todoSync.todos,
    walkthrough_steps: todoSync.walkthrough_steps,
    client_todo_directive: todoSync.client_todo_directive,
    result: batchEnvelope,
  };
  return finalizeNodeResult(state, payload, 'node_execute', {
    source: {
      status: batchEnvelope.status,
      phase: batchEnvelope.phase,
      parallel_group: batchEnvelope.parallel_group,
      task_ids: parallelDispatches.map((d) => d.task_id),
      turn_budget: batchEnvelope.turn_budget
    }
  });
}

async function dispatchNode(state: DispatchState): Promise<unknown> {
  const taskDir = state.taskDir || '';
  if (taskDir) fs.mkdirSync(taskDir, { recursive: true });
  const status = resolveWorkflowNodeStatus(taskDir, state.status, { tasks: state.todos || [] });
  const { buildLanguageStateFields, enforceOrInitializeTaskLanguageContract } = require('../../language_contract_boundary') as typeof import('../../language_contract_boundary');
  const langCtx = enforceOrInitializeTaskLanguageContract({ status, state, contextLabel: 'dispatchNode', allowAutoInit: true });
  const langFields = buildLanguageStateFields(langCtx);
  const languageAnchor = langCtx ? langCtx.anchor : undefined;
  if (!status.brief && taskDir) {
    try {
      const disk = require('../../workflow_common').loadWorkflowStatus(taskDir) as Record<string, unknown>;
      if (disk && disk.brief) status.brief = disk.brief;
    } catch { /* status stays briefless and the directive omits the block */ }
  }

  let dispatchResult = null;
  const targetPhase = status.phase || 'execute';

  if (targetPhase === 'document') {
    dispatchResult = _dispatchDocumentPhase(status, taskDir);
  } else {
    dispatchResult = _dispatchExecutePhase(status, taskDir);
  }

  if (!dispatchResult) {
    const nextPhase = status.phase || 'review';
    if (taskDir) saveWorkflowStatus(taskDir, status);
    const payload = {
      status,
      ...langFields,
      phase: nextPhase,
    };
    return finalizeNodeResult(state, payload, 'node_execute', { source: { phase: nextPhase } });
  }

  let parsed = null;
  try {
    parsed = JSON.parse(dispatchResult);
  } catch {
    parsed = { raw: dispatchResult };
  }

  const client = resolveFirstSpawnClient([
    state.client,
    status.client,
    typeof getActiveClient === 'function' ? getActiveClient() : null,
    detectActiveClient()
  ], 'universal');
  const projectPath = status.project_path || (typeof getWorkspaceRoot === 'function' ? getWorkspaceRoot() : null) || process.cwd();

  if (Array.isArray(parsed)) {
    return _finalizeParallelDispatch({ state, status, parsed, taskDir, client, projectPath, langFields, languageAnchor });
  }

  if (parsed && typeof parsed === 'object') {
    const assignedAgent = parsed.agent || status.assigned_agent;
    parsed.skills = status.routed_skills || status.skills || [];
    parsed.turn_budget = state.tokenBudget || 8192;
    const steerCtx = consumeAdvisorSteerContext(taskDir, assignedAgent, { taskId: parsed.task_id, workflowStatus: status });
    _markStatusSteersDelivered(status, steerCtx.pending);
    const taskPrompt = [parsed.task || state.prompt || '', formatBriefBlock(parsed.brief || status.brief), steerCtx.block]
      .filter(Boolean)
      .join('\n\n');
    parsed.spawn_directive = buildSpawnDirective({
      client,
      agent: assignedAgent,
      skills: parsed.skills,
      projectPath: parsed.worktree_path || projectPath,
      prompt: taskPrompt,
      taskDir: taskDir || undefined,
      languageAnchor,
      worktree: parsed.worktree_path ? { worktree_path: parsed.worktree_path, branch: parsed.branch, base_sha: parsed.base_sha } : null
    });
    parsed.spawn_state = 'directive_only';
    if (steerCtx.pending.length > 0) parsed.advisor_steers = steerCtx.pending;
    if (status.advisor_supervisor) parsed.advisor_supervisor = status.advisor_supervisor;
    if (parsed.task_id || parsed.task) {
      parsed.todo = {
        id: parsed.task_id,
        task: parsed.task,
        agent: assignedAgent,
      };
    }
  }

  const todoSync = syncTodoAndWalkthrough(status, { client, taskDir });
  if (taskDir) saveWorkflowStatus(taskDir, status);
  const payload = {
    status,
    ...langFields,
    phase: parsed ? (parsed.phase || targetPhase) : (status.phase || 'review'),
    todos: todoSync.todos,
    walkthrough_steps: todoSync.walkthrough_steps,
    client_todo_directive: todoSync.client_todo_directive,
    result: parsed,
  };
  return finalizeNodeResult(state, payload, 'node_execute', { source: parsed });
}

export { dispatchNode };
