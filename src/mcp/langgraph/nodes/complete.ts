'use strict';

import fs = require('fs');
import path = require('path');
import workflowCommon = require('../../workflow_common');
import sdlcManager = require('../../../workflow/kage-reviewer/sdlc_manager');
import budget = require('../budget');
import todoSyncMod = require('../../todo_walkthrough_sync');
import { buildLanguageStateFields, enforceOrInitializeTaskLanguageContract } from '../../language_contract_boundary';

export interface CompleteNodeState {
  taskDir?: string;
  status?: workflowCommon.WorkflowStatusRecord | Record<string, unknown>;
  threadId?: string | null;
  client?: string;
  tokensUsed?: number;
  turnTokensUsed?: number;
  tokenBudget?: number;
  remediationCount?: number;
  circuitState?: string;
  [key: string]: unknown;
}

export async function completeNode(state: CompleteNodeState): Promise<Record<string, unknown>> {
  const taskDir = state.taskDir || '';
  const status: Record<string, unknown> = workflowCommon.loadWorkflowStatus(taskDir) || state.status || {};
  const langCtx = enforceOrInitializeTaskLanguageContract({ status, state, contextLabel: 'completeNode', allowAutoInit: true });
  const langFields = buildLanguageStateFields(langCtx);
  const statusTaskId = typeof status.task_id === 'string' ? status.task_id : '';
  const rootId = statusTaskId || path.basename(taskDir) || process.env.KONOHA_TASK_ID || state.threadId;

  status.phase = 'done';
  const clientStr = state.client || (typeof status.client === 'string' ? status.client : '');
  const todoSync = todoSyncMod.syncTodoAndWalkthrough(status, { client: clientStr, taskDir });
  if (taskDir) {
    fs.mkdirSync(taskDir, { recursive: true });
    workflowCommon.cleanupTransientScratchFiles(taskDir, status);
    workflowCommon.saveWorkflowStatus(taskDir, status);
  }

  // Only mark the task completed when the work really ran. `planNode` treats a
  // `completed` DB record as "plan already approved", so stamping completion
  // here on a fast-track/no-op run silently skips Gate 1 on the next turn and
  // makes a spawned subagent arrive to an already-finished task.
  const tasks = Array.isArray(status.tasks) ? (status.tasks as Array<{ status?: string }>) : [];
  const allTasksDone = tasks.length > 0 && tasks.every((t) => t.status === 'completed');
  const completedDispatches = Array.isArray(status.completed_dispatches) ? status.completed_dispatches : [];
  const hasDelegatedWork = completedDispatches.length > 0 || allTasksDone;
  const isFastTrackNoOp = state.isFastTrack === true
    || status.execution_track === 'fast_track'
    || status.intent === 'fast_track'
    || (!hasDelegatedWork && status.human_signed_off !== true);
  if (status.phase === 'done' && !isFastTrackNoOp && (hasDelegatedWork || status.human_signed_off === true)) {
    workflowCommon.cleanupCompletedTaskArtifacts(taskDir || null, status);
  }
  try {
    if (hasDelegatedWork && rootId) {
      sdlcManager.updateTask(rootId, { status: 'completed' });
    }
  } catch (err) {
    require('@konoha/kernel').swallow(err, 'langgraph:complete:updateTask');
  }

  const confidence = typeof status.confidence === 'number' ? status.confidence : undefined;
  const aiSlopFindings = typeof status.ai_slop_findings === 'number' ? status.ai_slop_findings : undefined;
  const akatsukiGate = status.akatsuki_gate || status.akatsuki_final_gate || undefined;
  const finalOutput = {
    status: 'completed',
    phase: 'done',
    task_id: rootId,
    task_dir: taskDir,
    ...(confidence !== undefined ? { confidence } : {}),
    ...(aiSlopFindings !== undefined ? { ai_slop_findings: aiSlopFindings } : {}),
    ...(akatsukiGate !== undefined ? { akatsuki_gate: akatsukiGate } : {}),
    ...(langCtx ? { language_contract: langCtx.contract, original_prompt_hash: langCtx.originalPromptHash } : {}),
    tokens_used: state.tokensUsed || 0,
    turn_tokens_used: state.turnTokensUsed || 0,
    remediation_cycles: state.remediationCount,
    circuit_state: state.circuitState,
    todos: todoSync.todos,
    walkthrough_steps: todoSync.walkthrough_steps,
    client_todo_directive: todoSync.client_todo_directive,
    report: status.report || 'Workflow successfully executed and validated.'
  };

  const payload = {
    status,
    ...langFields,
    phase: 'done',
    ...(confidence !== undefined ? { confidence } : {}),
    ...(akatsukiGate !== undefined ? { akatsuki_gate: akatsukiGate } : {}),
    report: finalOutput.report,
    todos: todoSync.todos,
    walkthrough_steps: todoSync.walkthrough_steps,
    client_todo_directive: todoSync.client_todo_directive,
    result: finalOutput
  };
  const finalized = budget.finalizeNodeResult(state, payload, '__end__', { source: finalOutput });
  // `node_complete` is terminal (`__end__`): there is no next node to resume,
  // so finishing here must never trip `paused_budget_exceeded`.
  return { ...finalized, budgetExceeded: false };
}
