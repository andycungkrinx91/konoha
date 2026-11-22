import * as fs from 'fs';

const { loadWorkflowStatus, saveWorkflowStatus } = require('../../workflow_common') as {
  loadWorkflowStatus: (taskDir: string) => Record<string, unknown> | null;
  saveWorkflowStatus: (taskDir: string, status: Record<string, unknown>) => void;
};

export async function errorNode(state: Record<string, unknown>): Promise<Record<string, unknown>> {
  const taskDir = (state.taskDir as string) || '';
  const status =
    ((taskDir ? loadWorkflowStatus(taskDir) : null) || (state.status as Record<string, unknown>)) || {};

  const errorMsg = (state.error as string) || 'Workflow execution error';
  const circuitState =
    (state.circuitState as string) || (state.circuitOpen ? 'OPEN' : 'CLOSED');
  const resumeNode = (state.resumeNode as string) || 'node_classify';
  const turnIndex = (state.turnIndex as number) || 1;

  status.error = errorMsg;
  status.resume_node = resumeNode;
  status.turn_index = turnIndex;
  if (taskDir) {
    try {
      fs.mkdirSync(taskDir, { recursive: true });
      saveWorkflowStatus(taskDir, status);
    } catch {
      /* intentional best-effort status persistence */
    }
  }

  const payload = {
    status: 'error',
    phase: 'error',
    error: errorMsg,
    circuit_open: Boolean(state.circuitOpen),
    circuit_state: circuitState,
    resume_node: resumeNode,
    turn_index: turnIndex,
    workflow_complete: false,
    retryable: true,
    task_dir: taskDir || null,
    thread_id: (state.threadId as string) || null,
    next_action: `Turn halted on error. Next call will retry at ${resumeNode}.`,
  };

  return {
    status,
    phase: 'error',
    error: errorMsg,
    circuitOpen: Boolean(state.circuitOpen),
    circuitState,
    resumeNode,
    result: payload,
  };
}
