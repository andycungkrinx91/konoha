import { Annotation } from '@langchain/langgraph';
import { assertValidTaskLanguageContract, type TaskLanguageContract } from '@konoha/kernel';

/** Last-write-wins channel reducer that preserves explicit null resets. */
function lastWrite<T>(curr: T, update: T | undefined): T {
  return update === undefined ? curr : update;
}

function appendOrReplaceStrings(curr: string[], update: string[] | string | null | undefined): string[] {
  if (Array.isArray(update)) return update;
  if (update == null) return curr || [];
  return [...(curr || []), update];
}

function mergeRecord(
  curr: Record<string, unknown>,
  update: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  if (!update || typeof update !== 'object') return curr || {};
  return { ...curr, ...update };
}

function immutablePromptReducer(curr: string | null, update: string | null | undefined): string | null {
  if (update === undefined || update === null) return curr;
  if (curr !== null && curr !== update) {
    throw new Error('originalPrompt channel is immutable once locked');
  }
  return update;
}

function immutableHashReducer(curr: string, update: string | null | undefined): string {
  if (update === undefined || update === null || update === '') return curr || '';
  if (curr && curr !== update) {
    throw new Error('originalPromptHash channel is immutable once locked');
  }
  return update;
}

function immutableLanguageContractReducer(
  curr: TaskLanguageContract | null,
  update: unknown
): TaskLanguageContract | null {
  if (update === undefined || update === null) return curr;
  const valid = assertValidTaskLanguageContract(update, undefined, 'langgraph:state');
  if (curr !== null) {
    if (
      valid.contract_hash !== curr.contract_hash ||
      valid.original_prompt_hash !== curr.original_prompt_hash ||
      valid.response_language !== curr.response_language
    ) {
      throw new Error('languageContract channel drift/tamper rejected once locked');
    }
    return curr;
  }
  return valid;
}

export const KonohaWorkflowState = Annotation.Root({
  threadId: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  taskDir: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  projectPath: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  prompt: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  originalPrompt: Annotation<string | null, string | null | undefined>({ reducer: immutablePromptReducer, default: () => null }),
  originalPromptHash: Annotation<string, string | null | undefined>({ reducer: immutableHashReducer, default: () => '' }),
  languageContract: Annotation<TaskLanguageContract | null, unknown>({ reducer: immutableLanguageContractReducer, default: () => null }),
  explicitLanguage: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  intent: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  sessionId: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  client: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  flowHash: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  invocationMode: Annotation<string>({ reducer: lastWrite, default: () => 'konoha_orchestrator' }),
  directSubagent: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  mandatoryKageReview: Annotation<boolean>({ reducer: lastWrite, default: () => false }),
  isFastTrack: Annotation<boolean>({ reducer: lastWrite, default: () => false }),
  phase: Annotation<string>({ reducer: lastWrite, default: () => 'init' }),

  plan: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  brief: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  todos: Annotation<string[], string[] | string | null | undefined>({
    reducer: appendOrReplaceStrings,
    default: () => [],
  }),
  walkthrough_steps: Annotation<unknown[]>({ reducer: lastWrite, default: () => [] }),
  client_todo_directive: Annotation<unknown>({ reducer: lastWrite, default: () => null }),

  slices: Annotation<string[], string[] | string | null | undefined>({
    reducer: appendOrReplaceStrings,
    default: () => [],
  }),

  sliceResults: Annotation<Record<string, unknown>, Record<string, unknown> | null | undefined>({
    reducer: mergeRecord,
    default: () => ({}),
  }),

  tokenBudget: Annotation<number>({ reducer: lastWrite, default: () => 8192 }),
  tokensUsed: Annotation<number, number | null | undefined>({
    reducer: (curr: number, update: number | null | undefined) => (curr || 0) + (typeof update === 'number' ? update : 0),
    default: () => 0,
  }),
  turnTokensUsed: Annotation<number, number | null | undefined>({
    reducer: (curr: number, update: number | null | undefined) => (typeof update === 'number' ? update : (curr || 0)),
    default: () => 0,
  }),
  turnIndex: Annotation<number>({ reducer: lastWrite, default: () => 1 }),
  resumeNode: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  trace: Annotation<string[], string[] | string | null | undefined>({
    reducer: (curr: string[], update: string[] | string | null | undefined) => {
      if (Array.isArray(update)) return [...(curr || []), ...update];
      if (update != null && update !== '') return [...(curr || []), update];
      return curr || [];
    },
    default: () => [],
  }),
  budgetExceeded: Annotation<boolean>({ reducer: lastWrite, default: () => false }),

  remediationCount: Annotation<number, number | null | undefined>({
    reducer: (curr: number, update: number | null | undefined) => {
      if (typeof update === 'number') return update;
      return (curr || 0) + 1;
    },
    default: () => 0,
  }),
  circuitOpen: Annotation<boolean>({ reducer: lastWrite, default: () => false }),
  circuitState: Annotation<string>({ reducer: lastWrite, default: () => 'CLOSED' }),

  status: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  compaction: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  agentSnapshots: Annotation<Record<string, unknown>, Record<string, unknown> | null | undefined>({
    reducer: mergeRecord,
    default: () => ({}),
  }),
  report: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  confidence: Annotation<number>({ reducer: lastWrite, default: () => 100 }),
  gateVerdict: Annotation<string>({ reducer: lastWrite, default: () => '' }),

  hitlPending: Annotation<boolean>({ reducer: lastWrite, default: () => false }),
  hitlStage: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  hitlChoice: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  hitlRefinement: Annotation<string | null>({ reducer: lastWrite, default: () => null }),
  autoSignoff: Annotation<boolean>({ reducer: lastWrite, default: () => false }),

  // Declared as channels or LangGraph drops them: the execute node ends the turn
  // here when a slice only has a spawn directive, and the router reads the flag.
  spawnPending: Annotation<boolean>({ reducer: lastWrite, default: () => false }),
  delegationPending: Annotation<boolean>({ reducer: lastWrite, default: () => false }),
  spawn_pending: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  pending_advisor_steers: Annotation<unknown[] | null>({ reducer: lastWrite, default: () => null }),
  steering_directive: Annotation<string | null>({ reducer: lastWrite, default: () => null }),

  result: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  error: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
});
