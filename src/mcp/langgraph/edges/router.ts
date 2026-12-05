export interface WorkflowState {
  resumeNode?: string;
  error?: unknown;
  phase?: string;
  budgetExceeded?: boolean;
  invocationMode?: string;
  intent?: string;
  isFastTrack?: boolean;
  hitlPending?: boolean;
  spawnPending?: boolean;
  delegationPending?: boolean;
  circuitOpen?: boolean;
  gateVerdict?: string;
  [key: string]: unknown;
}

export const RESUMABLE_NODES: readonly string[] = Object.freeze([
  'node_classify',
  'node_plan',
  'node_brief',
  'node_todo',
  'node_dispatch',
  'node_execute',
  'node_review',
  'node_remediate',
  'node_complete',
] as const);

export function entryRouter(state: WorkflowState): string {
  const resume = state?.resumeNode;
  if (resume && RESUMABLE_NODES.includes(resume)) return resume;
  return 'node_classify';
}

export function classifyRouter(state: WorkflowState): string {
  if (state.error || state.phase === 'error') return 'node_error';
  if (state.budgetExceeded) return 'node_budget_exceeded';
  if (state.invocationMode === 'direct_subagent' || state.intent === 'direct_subagent') return 'node_dispatch';
  if (state.isFastTrack) return 'node_complete';
  return 'node_plan';
}

export function planRouter(state: WorkflowState): string {
  if (state.error || state.phase === 'error') return 'node_error';
  if (state.hitlPending) return '__end__';
  if (state.budgetExceeded) return 'node_budget_exceeded';
  return 'node_brief';
}

export function briefRouter(state: WorkflowState): string {
  if (state.error || state.phase === 'error') return 'node_error';
  if (state.budgetExceeded) return 'node_budget_exceeded';
  return 'node_todo';
}

export function todoRouter(state: WorkflowState): string {
  if (state.error || state.phase === 'error') return 'node_error';
  if (state.budgetExceeded) return 'node_budget_exceeded';
  return 'node_dispatch';
}

export function dispatchRouter(state: WorkflowState): string {
  if (state.error || state.phase === 'error') return 'node_error';
  if (state.budgetExceeded) return 'node_budget_exceeded';
  if (state.phase === 'done') return 'node_complete';
  return 'node_execute';
}

export function executeRouter(state: WorkflowState): string {
  if (state.error || state.phase === 'error') return 'node_error';
  if (state.budgetExceeded) return 'node_budget_exceeded';
  // No child ran, so there is nothing to review: end the turn and let the client
  // spawn the directive and report back. Resuming re-enters node_execute.
  if (state.spawnPending) return '__end__';
  if (state.phase === 'document') return 'node_dispatch';
  return 'node_review';
}

export function reviewRouter(state: WorkflowState): string {
  if (state.circuitOpen || state.gateVerdict === 'circuit_open') return 'node_error';
  if (state.error || state.phase === 'error') return 'node_error';
  if (state.hitlPending) return '__end__';
  if (state.budgetExceeded) return 'node_budget_exceeded';
  if (state.delegationPending) return 'node_dispatch';
  if (state.gateVerdict === 'pass') return 'node_complete';
  if (state.gateVerdict === 'remediate') return 'node_remediate';
  // Fail closed on unknown verdict
  return 'node_remediate';
}

export function remediateRouter(state: WorkflowState): string {
  if (state.circuitOpen || state.gateVerdict === 'circuit_open') return 'node_error';
  if (state.error || state.phase === 'error') return 'node_error';
  if (state.budgetExceeded) return 'node_budget_exceeded';
  return 'node_dispatch';
}
