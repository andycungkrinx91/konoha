const { estimateTokens, normalizeTokenBudget } = require('./token_guard') as {
  estimateTokens: (source: unknown) => number;
  normalizeTokenBudget: (budget: unknown) => number;
};

export interface GraphState {
  turnTokensUsed?: number;
  tokenBudget?: unknown;
  [key: string]: unknown;
}

export interface FinalizeOptions {
  selfResume?: boolean;
  selfNode?: string;
  source?: unknown;
  resumeNode?: string;
}

export interface FinalizedNodeResult extends Record<string, unknown> {
  tokensUsed: number;
  turnTokensUsed: number;
  budgetExceeded: boolean;
  resumeNode: string;
}

/**
 * `selfResume: true` resumes at THIS node (HITL pause / error); `resumeNode` overrides
 * the successor explicitly.
 */
export function finalizeNodeResult(
  state: GraphState,
  payload: Record<string, unknown> = {},
  nextNode = '',
  opts: FinalizeOptions = {}
): FinalizedNodeResult {
  const source = opts.source !== undefined ? opts.source : payload;
  const delta = estimateTokens(source);
  const turnUsed = (state.turnTokensUsed || 0) + delta;
  const budget = normalizeTokenBudget(state.tokenBudget);
  const exceeded = turnUsed >= budget;
  const resumeNode = opts.selfResume
    ? opts.selfNode || nextNode
    : opts.resumeNode !== undefined
      ? opts.resumeNode
      : nextNode;

  return {
    ...payload,
    tokensUsed: delta,
    turnTokensUsed: turnUsed,
    budgetExceeded: exceeded,
    resumeNode,
  };
}
