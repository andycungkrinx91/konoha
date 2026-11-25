'use strict';

import fs = require('fs');
import workflowCommon = require('../../workflow_common');
import contextCompaction = require('../../../context_compaction');

export interface BudgetExceededTodoItem {
  id?: string;
  status?: string;
  agent?: string;
  content?: string;
  task?: string;
}

export interface BudgetExceededNodeState {
  taskDir?: string;
  status?: workflowCommon.WorkflowStatusRecord | Record<string, unknown>;
  resumeNode?: string;
  turnIndex?: number;
  turnTokensUsed?: number;
  tokensUsed?: number;
  tokenBudget?: number;
  projectPath?: string;
  sessionId?: string;
  prompt?: string;
  threadId?: string | null;
  todos?: BudgetExceededTodoItem[];
  phase?: string;
  [key: string]: unknown;
}

function asStr(val: unknown): string {
  if (typeof val === 'string') return val;
  return val ? String(val) : '';
}

export async function budgetExceededNode(state: BudgetExceededNodeState): Promise<{
  status: Record<string, unknown>;
  compaction: unknown;
  agentSnapshots: unknown;
  budgetExceeded: true;
  resumeNode: string;
  result: Record<string, unknown>;
  error: null;
}> {
  const taskDir = state.taskDir || '';
  if (taskDir) fs.mkdirSync(taskDir, { recursive: true });
  const status: Record<string, unknown> = workflowCommon.loadWorkflowStatus(taskDir) || state.status || {};

  const resumeNode = state.resumeNode || 'node_classify';
  const turnIndex = state.turnIndex || 1;
  const turnTokensUsed = state.turnTokensUsed || state.tokensUsed || 0;
  const tokenBudget = state.tokenBudget || 8192;

  status.budget_exceeded = true;
  status.tokens_used = state.tokensUsed || 0;
  status.token_budget = tokenBudget;
  status.resume_node = resumeNode;
  status.turn_index = turnIndex;
  status.turn_tokens_used = turnTokensUsed;

  const statusTodos = Array.isArray(status.tasks)
    ? (status.tasks as BudgetExceededTodoItem[])
    : undefined;

  const compaction = contextCompaction.compactAndBuildLatestCondition({
    taskDir,
    projectPath: state.projectPath || asStr(status.project_path),
    sessionId: state.sessionId || asStr(status.session_id),
    agent: asStr(status.assigned_agent) || 'sannin',
    task: state.prompt || asStr(status.prompt),
    taskId: asStr(status.task_id) || state.threadId || '',
    todos: statusTodos || state.todos || [],
    work: asStr(status.plan) || asStr(status.brief),
    contextText: asStr(status.report),
    quotaTokens: contextCompaction.resolveDynamicInputQuota({ explicitQuota: status.agent_input_token_quota }),
    observedInputTokens: turnTokensUsed,
    trigger: 'langgraph_turn_budget',
    status,
    saveStatusFn: taskDir ? workflowCommon.saveWorkflowStatus : null
  });

  if (taskDir) {
    workflowCommon.saveWorkflowStatus(taskDir, status);
  }

  const payload: Record<string, unknown> = {
    status: 'paused_budget_exceeded',
    resume_node: resumeNode,
    turn_index: turnIndex,
    turn_tokens_used: turnTokensUsed,
    token_budget: tokenBudget,
    tokens_used: state.tokensUsed || 0,
    workflow_complete: false,
    phase: state.phase,
    task_dir: taskDir,
    thread_id: state.threadId || null,
    compaction: compaction.compaction,
    checkpoint_ns: compaction.checkpoint_ns,
    checkpoint_id: compaction.checkpoint_id,
    latest_condition: compaction.latest_condition,
    agent_snapshots: compaction.agent_snapshots,
    auto_continue: true,
    message: `Workflow turn halted: per-turn token budget reached (${turnTokensUsed} >= ${tokenBudget}). State persisted for continuation at ${resumeNode}.`,
    next_action: `Continue with another turn: call sannin again with the same task_dir to resume at ${resumeNode}. Do not resupply token_budget unless you want a different ceiling.`
  };

  return {
    status,
    compaction: compaction.compaction,
    agentSnapshots: compaction.agent_snapshots,
    budgetExceeded: true,
    resumeNode,
    result: payload,
    error: null
  };
}
