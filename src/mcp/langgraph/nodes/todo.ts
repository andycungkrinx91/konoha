'use strict';

import fs = require('fs');
import path = require('path');
import { swallow } from '@konoha/kernel';
import workflowCommon = require('../../workflow_common');
import type { WorkflowStatusRecord } from '../../workflow_common';

export interface TodoNodeState {
  taskDir?: string;
  status?: WorkflowStatusRecord | Record<string, unknown>;
  prompt?: string;
  intent?: string;
  client?: string;
  todos?: unknown[];
  tokenBudget?: number;
  turnTokensUsed?: number;
  [key: string]: unknown;
}

interface TodoItemInput {
  id: string;
  task: string;
  agent: string;
  status: string;
  parallel_group?: string;
}

interface WorkstreamLike {
  agent?: string;
  domain?: string;
  task?: string;
  parallel_group?: string;
  slices?: WorkstreamLike[];
}

function _requireModule<T>(candidates: readonly string[]): T {
  for (const candidate of candidates) {
    try {
      return require(candidate) as T;
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      const msg = (err as { message?: string } | null)?.message || '';
      if (code !== 'MODULE_NOT_FOUND' || !msg.includes(candidate)) throw err;
    }
  }
  throw new Error(`Module unreachable (tried ${candidates.join(', ')})`);
}

const { detectParallelWorkstreams } = _requireModule<{ detectParallelWorkstreams: (prompt: string) => { workstreams: WorkstreamLike[] } }>([
  '../../workflow_sannin',
]);
const { syncTodoAndWalkthrough } = _requireModule<{
  syncTodoAndWalkthrough: (
    status: Record<string, unknown>,
    opts: Record<string, unknown>
  ) => { todos: Record<string, unknown>[]; walkthrough_steps: unknown[]; client_todo_directive: Record<string, unknown> };
}>(['../../todo_walkthrough_sync', '../../../../src/mcp/todo_walkthrough_sync']);
const budget = _requireModule<{ finalizeNodeResult: (state: unknown, payload: Record<string, unknown>, nextNode?: string, opts?: Record<string, unknown>) => Record<string, unknown> }>([
  '../budget',
  '../../budget',
  '../../../../dist/mcp/langgraph/budget'
]);

export async function todoNode(state: TodoNodeState): Promise<Record<string, unknown>> {
  const taskDir = state.taskDir || '';
  const status: Record<string, unknown> = workflowCommon.resolveWorkflowNodeStatus(taskDir, state.status, {});
  const { buildLanguageStateFields, enforceOrInitializeTaskLanguageContract } = require('../../language_contract_boundary') as typeof import('../../language_contract_boundary');
  const langCtx = enforceOrInitializeTaskLanguageContract({ status, state, contextLabel: 'todoNode', allowAutoInit: true });

  const rawPrompt = String(status.original_prompt || state.prompt || (typeof status.prompt === 'string' ? status.prompt : '') || '').trim();
  const { isRawPromptTaskStub } = require('../../gate1_plan_compiler') as typeof import('../../gate1_plan_compiler');
  let tasks = (Array.isArray(status.tasks) ? status.tasks : []) as TodoItemInput[];
  if (!tasks.length || isRawPromptTaskStub(tasks, rawPrompt)) {
    let planSource = typeof status.plan === 'string' && status.plan.trim()
      ? status.plan
      : (status.plan ? JSON.stringify(status.plan) : '');
    if (!planSource && taskDir) {
      try {
        const { readPlanArtifact } = require('../../gate_payload') as typeof import('../../gate_payload');
        const artifact = readPlanArtifact(taskDir);
        if (artifact) planSource = artifact;
      } catch (err) {
        swallow(err, 'todoNode#readPlanArtifact');
      }
    }
    if (!planSource) {
      try {
        const { isWorkspacePlanOwnedByTask, readWorkspacePlanFile } = require('../../workspace_plan') as typeof import('../../workspace_plan');
        const projectPath = String(state.projectPath || status.project_path || '');
        const taskId = typeof status.task_id === 'string' ? status.task_id : '';
        const wsPlan = readWorkspacePlanFile(projectPath, taskDir);
        if (wsPlan && (!rawPrompt || isWorkspacePlanOwnedByTask(wsPlan, { taskId, prompt: rawPrompt }))) planSource = wsPlan;
      } catch (err) {
        swallow(err, 'todoNode#readWorkspacePlanFile');
      }
    }
    if (planSource) {
      const parsed = workflowCommon.workflowParseTasks(planSource) as TodoItemInput[];
      if (parsed.length > 0) {
        tasks = parsed;
      }
    }
  }

  if (!tasks.length) {
    const parallelAnalysis = detectParallelWorkstreams(state.prompt || (typeof status.prompt === 'string' ? status.prompt : '') || '');
    const workstreams = Array.isArray(parallelAnalysis)
      ? parallelAnalysis
      : (parallelAnalysis?.workstreams || []);

    if (workstreams.length > 1) {
      tasks = workstreams.map((ws, i) => ({
        id: `task_${i + 1}`,
        task: ws.task || `Implement ${ws.domain || ws.agent} requirements`,
        agent: ws.agent || 'anbu',
        status: 'pending',
        parallel_group: ws.parallel_group || 'parallel_group_1',
      }));
    } else {
      const singleWorkstreamAgent = workstreams.length === 1 && workstreams[0]?.agent ? workstreams[0].agent : null;
      const persistedAgent = (typeof status.selected_agent === 'string' && status.selected_agent && status.selected_agent !== 'sannin')
        ? status.selected_agent
        : ((typeof status.assigned_agent === 'string' && status.assigned_agent && status.assigned_agent !== 'sannin')
            ? status.assigned_agent
            : null);
      const assignedAgent = (state.intent === 'pentest')
        ? 'akatsuki'
        : (singleWorkstreamAgent || persistedAgent || 'anbu');
      const taskText = (workstreams.length === 1 && workstreams[0]?.task)
        ? workstreams[0].task
        : ((state.prompt as string) || 'Execute core task');
      tasks = [
        { id: 'task_1', task: taskText, agent: assignedAgent, status: 'pending' },
      ];
    }
  }

  status.tasks = tasks;
  if (taskDir) {
    fs.mkdirSync(taskDir, { recursive: true });
    workflowCommon.saveWorkflowStatus(taskDir, status);
  }
  try {
    const rootId = (typeof status.task_id === 'string' && status.task_id) || (taskDir ? path.basename(taskDir) : '');
    if (rootId) {
      const sdlcManager = require('../../../workflow/kage-reviewer/sdlc_manager') as typeof import('../../../workflow/kage-reviewer/sdlc_manager');
      const existing = sdlcManager.getTask(rootId);
      if (existing) {
        const prevEv = existing.evidence && typeof existing.evidence === 'object' ? existing.evidence : {};
        sdlcManager.updateTask(rootId, { evidence: { ...prevEv, tasks } });
      }
    }
  } catch (err) {
    swallow(err, 'todoNode#persistTasks');
  }

  const syncBundle = syncTodoAndWalkthrough(status, {
    client: state.client || (status.client as string) || '',
    taskDir,
    tasks
  });

  const payload = {
    status,
    ...buildLanguageStateFields(langCtx),
    todos: tasks,
    walkthrough_steps: syncBundle.walkthrough_steps,
    client_todo_directive: syncBundle.client_todo_directive,
    slices: tasks.filter(t => t.parallel_group),
    phase: 'execute',
  };
  return budget.finalizeNodeResult(state, payload, 'node_dispatch', { source: tasks }) as Record<string, unknown>;
}
