'use strict';

import fs = require('fs');
import workflowCommon = require('../../workflow_common');
import circuitBreaker = require('@konoha/kernel');
import budget = require('../budget');
import todoSyncMod = require('../../todo_walkthrough_sync');

export interface RemediateNodeState {
  taskDir?: string;
  status?: workflowCommon.WorkflowStatusRecord | Record<string, unknown>;
  threadId?: string | null;
  client?: string;
  turnTokensUsed?: number;
  tokenBudget?: number;
  [key: string]: unknown;
}

export interface RemediateNodeConfig {
  configurable?: {
    thread_id?: string;
  };
}

export async function remediateNode(
  state: RemediateNodeState,
  config?: RemediateNodeConfig
): Promise<Record<string, unknown>> {
  const taskDir = state.taskDir || '';
  if (taskDir) fs.mkdirSync(taskDir, { recursive: true });
  const status: Record<string, unknown> = workflowCommon.loadWorkflowStatus(taskDir) || state.status || {};
  const threadId = state.threadId || config?.configurable?.thread_id || '';
  const breakerKey = threadId ? `workflow:${threadId}` : 'workflow';
  const breaker = circuitBreaker.globalCircuitRegistry.getOrCreate(breakerKey);

  const prevCycles = typeof status.slop_cycles === 'number' ? status.slop_cycles : 0;
  const currentCycles = prevCycles + 1;
  status.slop_cycles = currentCycles;

  const breakerStatus = breaker.getStatus();
  const maxCyclesExceeded = currentCycles >= 7;
  const circuitTripped = breakerStatus.state === 'OPEN' || maxCyclesExceeded;

  if (circuitTripped) {
    status.circuit_broken = true;
    status.phase = 'error';
    status.gateVerdict = 'circuit_open';
    if (taskDir) workflowCommon.saveWorkflowStatus(taskDir, status);

    const payload = {
      status,
      phase: 'error',
      circuitOpen: true,
      circuitState: 'OPEN',
      remediationCount: currentCycles,
      error: `Circuit breaker tripped: remediation cycle limit (7) or failure threshold reached (cycles=${currentCycles}, state=${breakerStatus.state}).`
    };
    return budget.finalizeNodeResult(state, payload, 'node_error', {
      source: { circuitTripped, currentCycles }
    });
  }

  status.phase = 'execute';
  let pendingAgent = '';
  if (Array.isArray(status.tasks)) {
    for (const rawTask of status.tasks) {
      const t = rawTask as { status?: string; needs_remediation?: unknown; agent?: string };
      if (t.status !== 'completed' || t.needs_remediation) {
        t.status = 'pending';
        if (!pendingAgent && typeof t.agent === 'string' && t.agent.trim()) pendingAgent = t.agent.trim();
      }
    }
  }
  const fallbackAgent = typeof status.selected_agent === 'string' && status.selected_agent !== 'sannin'
    ? status.selected_agent
    : (typeof status.assigned_agent === 'string' && status.assigned_agent !== 'sannin' ? status.assigned_agent : 'anbu');
  status.assigned_agent = pendingAgent || fallbackAgent;
  const clientStr = state.client || (typeof status.client === 'string' ? status.client : '');
  const todoSync = todoSyncMod.syncTodoAndWalkthrough(status, { client: clientStr, taskDir });
  if (taskDir) workflowCommon.saveWorkflowStatus(taskDir, status);

  const payload = {
    status,
    phase: 'execute',
    circuitOpen: false,
    remediationCount: currentCycles,
    todos: todoSync.todos,
    walkthrough_steps: todoSync.walkthrough_steps,
    client_todo_directive: todoSync.client_todo_directive
  };
  return budget.finalizeNodeResult(state, payload, 'node_dispatch', {
    source: { remediationCycle: currentCycles }
  });
}
