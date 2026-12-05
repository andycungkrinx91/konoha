'use strict';

import tokenGuard = require('./token_guard');

interface LangGraphBudgetState {
  turnTokensUsed?: number;
  tokenBudget?: number;
}

interface FinalizeNodeOptions {
  selfResume?: boolean;
  selfNode?: string;
  source?: unknown;
  resumeNode?: string;
}

interface BudgetedPayload {
  tokensUsed: number;
  turnTokensUsed: number;
  budgetExceeded: boolean;
  resumeNode: string;
  [key: string]: unknown;
}

/**
 * Computes turn token usage and determines the resume node for a LangGraph step.
 */
function finalizeNodeResult(
  state: LangGraphBudgetState,
  payload: Record<string, unknown> = {},
  nextNode = '',
  opts: FinalizeNodeOptions = {}
): BudgetedPayload {
  const source = opts.source !== undefined ? opts.source : payload;
  const delta = tokenGuard.estimateTokens(source);
  const turnUsed = (state.turnTokensUsed || 0) + delta;
  const budget = tokenGuard.normalizeTokenBudget(state.tokenBudget);
  const exceeded = turnUsed >= budget;
  let resumeNode = nextNode;
  if (opts.selfResume) {
    resumeNode = opts.selfNode || nextNode;
  } else if (opts.resumeNode !== undefined) {
    resumeNode = opts.resumeNode;
  }

  return {
    ...payload,
    tokensUsed: delta,
    turnTokensUsed: turnUsed,
    budgetExceeded: exceeded,
    resumeNode
  };
}

export = {
  finalizeNodeResult
};
