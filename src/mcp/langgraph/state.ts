// converted langgraph/index.ts can require it. Re-type with the batch.
'use strict';

const { Annotation } = require('@langchain/langgraph');

const KonohaWorkflowState = Annotation.Root({
  threadId: Annotation({ default: () => '' }),
  taskDir: Annotation({ default: () => '' }),
  projectPath: Annotation({ default: () => '' }),
  prompt: Annotation({ default: () => '' }),
  intent: Annotation({ default: () => '' }),
  sessionId: Annotation({ default: () => '' }),
  client: Annotation({ default: () => '' }),
  flowHash: Annotation({ default: () => '' }),
  invocationMode: Annotation({ default: () => 'konoha_orchestrator' }),
  directSubagent: Annotation({ default: () => '' }),
  mandatoryKageReview: Annotation({ default: () => false }),
  isFastTrack: Annotation({ default: () => false }),
  phase: Annotation({ default: () => 'init' }),

  plan: Annotation({ default: () => null }),
  brief: Annotation({ default: () => null }),
  todos: Annotation({
    reducer: (curr: string[], update: string[] | string | null) => {
      if (Array.isArray(update)) return update;
      if (update == null) return curr;
      const base = curr || [];
      return [...base, update];
    },
    default: () => [],
  }),
  walkthrough_steps: Annotation({ default: () => [] }),
  client_todo_directive: Annotation({ default: () => null }),

  slices: Annotation({
    reducer: (curr: string[], update: string[] | string | null) => {
      if (Array.isArray(update)) return update;
      if (update == null) return curr;
      const base = curr || [];
      return [...base, update];
    },
    default: () => [],
  }),

  sliceResults: Annotation({
    reducer: (curr: Record<string, unknown>, update: Record<string, unknown> | null) => {
      if (!update || typeof update !== 'object') return curr;
      const base = curr || {};
      return { ...base, ...update };
    },
    default: () => ({}),
  }),

  tokenBudget: Annotation({ default: () => 8192 }),
  tokensUsed: Annotation({
    reducer: (curr: number, update: number | null) => (curr || 0) + (typeof update === 'number' ? update : 0),
    default: () => 0,
  }),
  turnTokensUsed: Annotation({
    reducer: (curr: number, update: number | null) => (typeof update === 'number' ? update : (curr || 0)),
    default: () => 0,
  }),
  turnIndex: Annotation({ default: () => 1 }),
  resumeNode: Annotation({ default: () => '' }),
  trace: Annotation({
    reducer: (curr: string[], update: string[] | string | null) => {
      if (Array.isArray(update)) return [...(curr || []), ...update];
      if (update != null && update !== '') return [...(curr || []), update];
      return curr || [];
    },
    default: () => [],
  }),
  budgetExceeded: Annotation({ default: () => false }),

  remediationCount: Annotation({
    reducer: (curr: number, update: number | null) => {
      if (typeof update === 'number') return update;
      return (curr || 0) + 1;
    },
    default: () => 0,
  }),
  circuitOpen: Annotation({ default: () => false }),
  circuitState: Annotation({ default: () => 'CLOSED' }),

  status: Annotation({ default: () => null }),
  compaction: Annotation({ default: () => null }),
  agentSnapshots: Annotation({
    reducer: (curr: Record<string, unknown>, update: Record<string, unknown> | null) => {
      if (!update || typeof update !== 'object') return curr;
      return { ...curr, ...update };
    },
    default: () => ({}),
  }),
  report: Annotation({ default: () => '' }),
  confidence: Annotation({ default: () => 100 }),
  gateVerdict: Annotation({ default: () => '' }),

  hitlPending: Annotation({ default: () => false }),
  hitlStage: Annotation({ default: () => null }),
  hitlChoice: Annotation({ default: () => null }),
  hitlRefinement: Annotation({ default: () => null }),
  autoSignoff: Annotation({ default: () => false }),

  // Declared as channels or LangGraph drops them: the execute node ends the turn
  // here when a slice only has a spawn directive, and the router reads the flag.
  spawnPending: Annotation({ default: () => false }),
  spawn_pending: Annotation({ default: () => null }),

  result: Annotation({ default: () => null }),
  error: Annotation({ default: () => null }),
});

export { KonohaWorkflowState };
