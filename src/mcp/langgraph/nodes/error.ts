'use strict';

import * as fs from 'node:fs';
import { loadWorkflowStatus, saveWorkflowStatus, type WorkflowStatusRecord } from '../../workflow_common';

export interface ErrorNodeState {
  taskDir?: string;
  status?: WorkflowStatusRecord | Record<string, unknown>;
  error?: string | null;
  circuitState?: string;
  circuitOpen?: boolean;
  resumeNode?: string;
  turnIndex?: number;
  threadId?: string | null;
  [key: string]: unknown;
}

export interface ErrorNodeResultPayload {
  status: 'error';
  phase: 'error';
  error: string;
  circuit_open: boolean;
  circuit_state: string;
  resume_node: string;
  turn_index: number;
  workflow_complete: false;
  retryable: true;
  task_dir: string | null;
  thread_id: string | null;
  next_action: string;
}

export async function errorNode(state: ErrorNodeState): Promise<{
  status: Record<string, unknown>;
  phase: 'error';
  error: string;
  circuitOpen: boolean;
  circuitState: string;
  resumeNode: string;
  result: ErrorNodeResultPayload;
}> {
  const taskDir = state.taskDir || '';
  const status: Record<string, unknown> = (taskDir ? loadWorkflowStatus(taskDir) : null) || state.status || {};

  const errorMsg = state.error || 'Workflow execution error';
  const circuitState = state.circuitState || (state.circuitOpen ? 'OPEN' : 'CLOSED');
  const resumeNode = state.resumeNode || 'node_classify';
  const turnIndex = state.turnIndex || 1;

  status.error = errorMsg;
  status.resume_node = resumeNode;
  status.turn_index = turnIndex;
  if (taskDir) {
    try {
      fs.mkdirSync(taskDir, { recursive: true });
      saveWorkflowStatus(taskDir, status);
    } catch (_) { /* intentional best-effort status persistence */ }
  }

  const payload: ErrorNodeResultPayload = {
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
    thread_id: state.threadId || null,
    next_action: `Turn halted on error. Next call will retry at ${resumeNode}.`
  };

  return {
    status,
    phase: 'error',
    error: errorMsg,
    circuitOpen: Boolean(state.circuitOpen),
    circuitState,
    resumeNode,
    result: payload
  };
}
