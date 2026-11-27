'use strict';

import fs = require('fs');
import workflowCommon = require('../../workflow_common');
import budget = require('../budget');

export interface BriefObject {
  objective: string;
  plan_reference: string;
  architecture_boundaries: {
    zero_slop: boolean;
    circuit_breaker_active: boolean;
    token_budget: number;
    max_remediations: number;
  };
  validation_criteria: string;
  created_at: string;
}

export interface BriefNodeState {
  taskDir?: string;
  status?: workflowCommon.WorkflowStatusRecord | Record<string, unknown>;
  plan?: unknown;
  prompt?: string;
  tokenBudget?: number;
  turnTokensUsed?: number;
  [key: string]: unknown;
}

export async function briefNode(state: BriefNodeState): Promise<Record<string, unknown>> {
  const taskDir = state.taskDir || '';
  const status: Record<string, unknown> = workflowCommon.resolveWorkflowNodeStatus(taskDir, state.status, {});

  const planText = typeof state.plan === 'string'
    ? state.plan
    : JSON.stringify(state.plan || status.plan || 'Standard implementation plan.');

  const promptStr = typeof state.prompt === 'string' && state.prompt
    ? state.prompt
    : (typeof status.prompt === 'string' && status.prompt ? status.prompt : 'Execute engineering workflow according to plan.');

  const brief: BriefObject = {
    objective: promptStr,
    plan_reference: planText.slice(0, 300),
    architecture_boundaries: {
      zero_slop: true,
      circuit_breaker_active: true,
      token_budget: state.tokenBudget || 8192,
      max_remediations: 7
    },
    validation_criteria: 'All tests pass with 0 errors and 0 warnings. Kage confidence >= 98%. Zero AI slop findings.',
    created_at: new Date().toISOString()
  };

  status.brief = brief;
  if (taskDir) {
    fs.mkdirSync(taskDir, { recursive: true });
    workflowCommon.saveWorkflowStatus(taskDir, status);
  }

  const payload = {
    status,
    brief,
    phase: 'todo'
  };
  return budget.finalizeNodeResult(state, payload, 'node_todo', { source: brief });
}
