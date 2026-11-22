import * as fs from 'fs';
import * as path from 'path';
import { finalizeNodeResult } from '../budget';

const { loadWorkflowStatus, saveWorkflowStatus, cleanupTransientScratchFiles } = require('../../workflow_common') as {
  loadWorkflowStatus: (taskDir: string) => Record<string, unknown> | null;
  saveWorkflowStatus: (taskDir: string, status: Record<string, unknown>) => void;
  cleanupTransientScratchFiles: (taskDir: string) => void;
};
const sdlcManager = require('../../../workflow/kage-reviewer/sdlc_manager') as {
  updateTask: (id: string, patch: Record<string, unknown>) => void;
};
const { syncTodoAndWalkthrough } = require('../../todo_walkthrough_sync') as {
  syncTodoAndWalkthrough: (
    status: Record<string, unknown>,
    opts: { client: string; taskDir: string }
  ) => { todos: unknown; walkthrough_steps: unknown; client_todo_directive: unknown };
};

export async function completeNode(state: Record<string, unknown>): Promise<unknown> {
  const taskDir = (state.taskDir as string) || '';
  const status =
    (loadWorkflowStatus(taskDir) || (state.status as Record<string, unknown>)) || {};
  const rootId =
    process.env.KONOHA_TASK_ID ||
    (state.threadId as string) ||
    (status.task_id as string) ||
    path.basename(taskDir);

  status.phase = 'done';
  const todoSync = syncTodoAndWalkthrough(status, {
    client: (state.client as string) || (status.client as string) || '',
    taskDir
  });
  if (taskDir) {
    fs.mkdirSync(taskDir, { recursive: true });
    saveWorkflowStatus(taskDir, status);
    cleanupTransientScratchFiles(taskDir);
  }

  // Only mark the task completed when the work really ran. `planNode` treats a
  // `completed` DB record as "plan already approved", so stamping completion here on a
  // fast-track/no-op run silently skips Gate 1 on the next turn and makes a spawned
  // subagent arrive to an already-finished task.
  const tasks = Array.isArray(status.tasks) ? (status.tasks as Record<string, unknown>[]) : [];
  const allTasksDone = tasks.length > 0 && tasks.every((t) => t.status === 'completed');
  const dispatches = Array.isArray(status.completed_dispatches) ? status.completed_dispatches : [];
  const hasDelegatedWork = dispatches.length > 0 || allTasksDone;
  try {
    if (hasDelegatedWork) {
      sdlcManager.updateTask(rootId, { status: 'completed' });
    }
  } catch {
    /* optional db update */
  }

  const finalOutput = {
    status: 'completed',
    phase: 'done',
    task_id: rootId,
    task_dir: taskDir,
    tokens_used: (state.tokensUsed as number) || 0,
    turn_tokens_used: (state.turnTokensUsed as number) || 0,
    remediation_cycles: state.remediationCount,
    circuit_state: state.circuitState,
    todos: todoSync.todos,
    walkthrough_steps: todoSync.walkthrough_steps,
    client_todo_directive: todoSync.client_todo_directive,
    report: (status.report as string) || 'Workflow successfully executed and validated.',
  };

  const payload = {
    status,
    phase: 'done',
    todos: todoSync.todos,
    walkthrough_steps: todoSync.walkthrough_steps,
    client_todo_directive: todoSync.client_todo_directive,
    result: finalOutput,
  };
  return finalizeNodeResult(state, payload, '__end__', { source: finalOutput });
}
