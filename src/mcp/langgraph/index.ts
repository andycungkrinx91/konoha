'use strict';

/** Fields of the Konoha graph state this module reads or reseeds. */
interface GraphStateInput {
  taskDir?: string;
  threadId?: string;
  flowHash?: string;
  tokenBudget?: number;
  sliceExecutor?: (...args: unknown[]) => unknown;
  subagentSpawner?: (options: Record<string, unknown>) => Promise<Record<string, unknown>>;
  [key: string]: unknown;
}

interface GraphOptions {
  fresh?: boolean;
  checkpointer?: unknown;
  recursionLimit?: number;
  tokenBudget?: number;
  turnBudget?: number;
  taskDir?: string;
  threadId?: string;
  configurable?: Record<string, unknown>;
  sliceExecutor?: (...args: unknown[]) => unknown;
  subagentSpawner?: (options: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

const path = require('path');
const { StateGraph } = require('@langchain/langgraph');
const { KonohaWorkflowState } = require('./state');
const { KonohaCheckpointSaver } = require('./checkpointer');
const { getDb, registerDbCloseListener } = require('../../db');
const { normalizeTokenBudget } = require('./token_guard');
const { wrapGuardedNode } = require('./node_guard');
const {
  buildLanguageStateFields,
  enforceOrInitializeTaskLanguageContract,
  extractExplicitLanguageOption
} = require('../language_contract_boundary') as typeof import('../language_contract_boundary');
const workflowCommonMod = require('../workflow_common') as typeof import('../workflow_common');
const {
  setSliceExecutor,
  getSliceExecutor,
  clearSliceExecutor,
  setSubagentSpawner,
  getSubagentSpawner,
  clearSubagentSpawner
} = require('./slice_executor_registry');

// macOS and Windows use case-insensitive filesystems, so a require('./nodes/Plan')
// typed against a plan.js on disk resolves locally but fails on Linux CI and on
// case-sensitive macOS volumes. Read the modules we are about to require and
// fail loudly at load time instead of at first node dispatch.
function assertExactCaseRequires(): void {
  const fs = require('fs');
  const dir = path.join(__dirname, 'nodes');
  const onDisk = new Set(fs.readdirSync(dir));
  const source = fs.readFileSync(__filename, 'utf8');
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const missing: string[] = [];
  for (const match of withoutComments.matchAll(/require\('\.\/nodes\/([A-Za-z0-9_-]+)'\)/g)) {
    if (!onDisk.has(`${match[1]}.js`) && !onDisk.has(`${match[1]}.ts`)) missing.push(match[1]);
  }
  if (missing.length > 0) {
    throw new Error(`langgraph node modules missing (case/existence mismatch): ${missing.join(', ')}`);
  }
}

assertExactCaseRequires();

const { classifyNode } = require('./nodes/classify');
const { planNode } = require('./nodes/plan');
const { briefNode } = require('./nodes/brief');
const { todoNode } = require('./nodes/todo');
const { dispatchNode } = require('./nodes/dispatch');
const { executeNode } = require('./nodes/execute');
const { reviewNode } = require('./nodes/review');
const { remediateNode } = require('./nodes/remediate');
const { completeNode } = require('./nodes/complete');
const { budgetExceededNode } = require('./nodes/budget_exceeded');
const { errorNode } = require('./nodes/error');

const {
  entryRouter,
  classifyRouter,
  planRouter,
  briefRouter,
  todoRouter,
  dispatchRouter,
  executeRouter,
  reviewRouter,
  remediateRouter,
} = require('./edges/router');

// LangGraph's builder type is generated per state annotation and is not exported;
// the graph handle stays dynamic and is narrowed at each call site.
function createGraphBuilder(): any {
  const workflow = new StateGraph(KonohaWorkflowState)
    .addNode('node_classify', wrapGuardedNode('node_classify', classifyNode))
    .addNode('node_plan', wrapGuardedNode('node_plan', planNode))
    .addNode('node_brief', wrapGuardedNode('node_brief', briefNode))
    .addNode('node_todo', wrapGuardedNode('node_todo', todoNode))
    .addNode('node_dispatch', wrapGuardedNode('node_dispatch', dispatchNode))
    .addNode('node_execute', wrapGuardedNode('node_execute', executeNode))
    .addNode('node_review', wrapGuardedNode('node_review', reviewNode))
    .addNode('node_remediate', wrapGuardedNode('node_remediate', remediateNode))
    .addNode('node_complete', wrapGuardedNode('node_complete', completeNode))
    .addNode('node_budget_exceeded', budgetExceededNode)
    .addNode('node_error', errorNode)

    .addConditionalEdges('__start__', entryRouter, {
      node_classify: 'node_classify',
      node_plan: 'node_plan',
      node_brief: 'node_brief',
      node_todo: 'node_todo',
      node_dispatch: 'node_dispatch',
      node_execute: 'node_execute',
      node_review: 'node_review',
      node_remediate: 'node_remediate',
      node_complete: 'node_complete',
    })

    .addConditionalEdges('node_classify', classifyRouter, {
      node_error: 'node_error',
      node_budget_exceeded: 'node_budget_exceeded',
      node_complete: 'node_complete',
      node_plan: 'node_plan',
      node_dispatch: 'node_dispatch',
    })

    .addConditionalEdges('node_plan', planRouter, {
      node_error: 'node_error',
      node_budget_exceeded: 'node_budget_exceeded',
      __end__: '__end__',
      node_brief: 'node_brief',
    })

    .addConditionalEdges('node_brief', briefRouter, {
      node_error: 'node_error',
      node_budget_exceeded: 'node_budget_exceeded',
      node_todo: 'node_todo',
    })

    .addConditionalEdges('node_todo', todoRouter, {
      node_error: 'node_error',
      node_budget_exceeded: 'node_budget_exceeded',
      node_dispatch: 'node_dispatch',
    })

    .addConditionalEdges('node_dispatch', dispatchRouter, {
      node_error: 'node_error',
      node_budget_exceeded: 'node_budget_exceeded',
      node_complete: 'node_complete',
      node_execute: 'node_execute',
    })

    .addConditionalEdges('node_execute', executeRouter, {
      node_error: 'node_error',
      node_budget_exceeded: 'node_budget_exceeded',
      node_dispatch: 'node_dispatch',
      node_review: 'node_review',
      __end__: '__end__',
    })

    .addConditionalEdges('node_review', reviewRouter, {
      node_error: 'node_error',
      node_budget_exceeded: 'node_budget_exceeded',
      __end__: '__end__',
      node_dispatch: 'node_dispatch',
      node_complete: 'node_complete',
      node_remediate: 'node_remediate',
    })

    .addConditionalEdges('node_remediate', remediateRouter, {
      node_error: 'node_error',
      node_budget_exceeded: 'node_budget_exceeded',
      node_complete: 'node_complete',
      node_dispatch: 'node_dispatch',
    })

    .addEdge('node_complete', '__end__')
    .addEdge('node_budget_exceeded', '__end__')
    .addEdge('node_error', '__end__');

  return workflow;
}

let defaultSaver: { db?: { open?: boolean; close?: () => void } } | null = null;
let defaultSaverDbPath: string | null = null;
// Compiled LangGraph handle; see createGraphBuilder for the typing boundary.
let compiledGraphInstance: any = null;
let compiledGraphDbPath: string | null = null;

function _normalizeTargetDbPath(dbPath: string | null): string | null {
  if (!dbPath) return null;
  return dbPath === ':memory:' ? ':memory:' : path.resolve(path.normalize(dbPath));
}

function _shouldResetCachedPath(cachedPath: string | null, targetResolved: string | null): boolean {
  return targetResolved === null || _normalizeTargetDbPath(cachedPath) === targetResolved;
}

function _closeHandleBestEffort(handle: { close?: () => void } | null | undefined): void {
  if (typeof handle?.close !== 'function') return;
  try {
    handle.close();
  } catch (_) {
    /* best-effort close stale handle */
  }
}

function closeDefaultCheckpointer(targetDbPath: string | null = null): void {
  const targetResolved = _normalizeTargetDbPath(targetDbPath);
  if (defaultSaver && _shouldResetCachedPath(defaultSaverDbPath, targetResolved)) {
    _closeHandleBestEffort(defaultSaver.db);
    defaultSaver = null;
    defaultSaverDbPath = null;
  }
  if (compiledGraphInstance && _shouldResetCachedPath(compiledGraphDbPath, targetResolved)) {
    compiledGraphInstance = null;
    compiledGraphDbPath = null;
  }
}

if (typeof registerDbCloseListener === 'function') {
  registerDbCloseListener(closeDefaultCheckpointer);
}

function getDefaultCheckpointer(): unknown {
  const dbModule = require('../../db') as { DB_PATH?: string };
  const currentDbPath = String(dbModule.DB_PATH || '');
  if (
    !defaultSaver ||
    defaultSaver.db?.open === false ||
    (defaultSaverDbPath !== null && defaultSaverDbPath !== currentDbPath)
  ) {
    _closeHandleBestEffort(defaultSaver?.db);
    try {
      const db = getDb();
      defaultSaver = new KonohaCheckpointSaver(db);
      defaultSaverDbPath = currentDbPath;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[langgraph] Failed to initialize SQLite checkpointer: ${msg}\n`);
      throw err instanceof Error ? err : new Error(msg);
    }
  }
  return defaultSaver;
}

// See createGraphBuilder: the compiled handle has no exported concrete type.
function buildKonohaGraph(options: GraphOptions = {}): any {
  const builder = createGraphBuilder();
  const checkpointer = options.checkpointer !== undefined
    ? options.checkpointer
    : getDefaultCheckpointer();

  const compileOptions: Record<string, unknown> = {};
  if (checkpointer) {
    compileOptions.checkpointer = checkpointer;
  }

  const compiled = builder.compile(compileOptions);
  const defaultRecursionLimit: number = options.recursionLimit || 60;
  const origInvoke = compiled.invoke.bind(compiled);
  const origStream = compiled.stream.bind(compiled);

  compiled.invoke = (input: unknown, config: Record<string, unknown> = {}) => {
    return origInvoke(input, {
      recursionLimit: config.recursionLimit || defaultRecursionLimit,
      ...config,
    });
  };

  compiled.stream = (input: unknown, config: Record<string, unknown> = {}) => {
    return origStream(input, {
      recursionLimit: config.recursionLimit || defaultRecursionLimit,
      ...config,
    });
  };

  return compiled;
}

// Cached compiled LangGraph handle; see createGraphBuilder for the typing boundary.
function getWorkflowGraph(options: GraphOptions = {}): any {
  if (options.checkpointer !== undefined) {
    return buildKonohaGraph(options);
  }
  const dbModule = require('../../db') as { DB_PATH?: string };
  const currentDbPath = String(dbModule.DB_PATH || '');
  if (
    !compiledGraphInstance ||
    options.fresh ||
    compiledGraphDbPath !== currentDbPath ||
    !defaultSaver ||
    defaultSaver.db?.open === false
  ) {
    compiledGraphInstance = buildKonohaGraph(options);
    compiledGraphDbPath = currentDbPath;
  }
  return compiledGraphInstance;
}

const MAX_IN_MEMORY_TURN_COUNTERS = 1000;
const inMemoryTurnCounters = new Map<string, number>();

async function resolveTurnIndex(graph: any, config: Record<string, unknown>, threadId: string): Promise<number> { // graph: compiled LangGraph handle
  let prevTurnIndex = 0;
  try {
    const snapshot = await graph.getState(config);
    if (snapshot && snapshot.values && typeof snapshot.values.turnIndex === 'number') {
      prevTurnIndex = snapshot.values.turnIndex;
    }
  } catch (err) {
    process.stderr.write(`[langgraph] getState fallback for ${threadId}: ${err instanceof Error ? err.message : String(err)}\n`);
  }

  if (!prevTurnIndex && inMemoryTurnCounters.has(threadId)) {
    prevTurnIndex = inMemoryTurnCounters.get(threadId) ?? 0;
  }

  const nextTurnIndex = prevTurnIndex + 1;
  if (!inMemoryTurnCounters.has(threadId) && inMemoryTurnCounters.size >= MAX_IN_MEMORY_TURN_COUNTERS) {
    const oldestKey = inMemoryTurnCounters.keys().next().value;
    if (oldestKey !== undefined) inMemoryTurnCounters.delete(oldestKey);
  }
  inMemoryTurnCounters.set(threadId, nextTurnIndex);
  return nextTurnIndex;
}

function formatGraphOutput(graphRes: any): any { // graphRes: dynamic LangGraph invoke result
  if (!graphRes || typeof graphRes !== 'object') return graphRes;

  const resultPayload = (graphRes.result && typeof graphRes.result === 'object')
    ? graphRes.result
    : {};

  const hasPendingGate = Boolean(graphRes.hitlPending);
  const isPaused = Boolean(
    !hasPendingGate &&
    resultPayload.status !== 'completed' &&
    (graphRes.budgetExceeded || resultPayload.status === 'paused_budget_exceeded')
  );
  const isComplete = !hasPendingGate && !isPaused && (graphRes.phase === 'done' || resultPayload.status === 'completed');
  const isError = Boolean(graphRes.error || resultPayload.status === 'error');

  const resumeNode = graphRes.resumeNode || resultPayload.resume_node || (graphRes.phase ? `node_${graphRes.phase}` : 'node_classify');
  const nextAction = resultPayload.next_action || (
    isPaused
      ? `Continue with another turn: call sannin again with the same task_dir to resume at ${resumeNode}. Do not resupply token_budget unless you want a different ceiling.`
      : (isError
        ? `Turn halted on error. Next call will retry at ${resumeNode}.`
        : (isComplete ? 'Workflow complete.' : (graphRes.hitlPending ? 'Awaiting human in the loop input.' : `In progress at ${resumeNode}.`)))
  );

  const workflowStatus = graphRes.status && typeof graphRes.status === 'object' ? graphRes.status : null;
  const languageContract = graphRes.languageContract || (workflowStatus && (workflowStatus as Record<string, unknown>).language_contract) || undefined;
  const originalPromptHash = graphRes.originalPromptHash || (workflowStatus && (workflowStatus as Record<string, unknown>).original_prompt_hash) || undefined;
  const status = resultPayload.status || (isPaused ? 'paused_budget_exceeded' : (isError ? 'error' : (isComplete ? 'completed' : (graphRes.status?.phase || graphRes.phase || 'in_progress'))));

  return {
    ...graphRes,
    status,
    workflow_status: workflowStatus,
    ...(languageContract ? { language_contract: languageContract } : {}),
    ...(originalPromptHash ? { original_prompt_hash: originalPromptHash } : {}),
    resume_node: resumeNode,
    next_action: nextAction,
    workflow_complete: isComplete,
  };
}

// Dynamic LangGraph invoke output; shape varies by terminal workflow node.
async function runKonohaGraph(input: GraphStateInput, options: GraphOptions = {}): Promise<any> {
  const graph = getWorkflowGraph(options);
  const taskDir = options.taskDir || input.taskDir || '';
  const taskDirBasename = taskDir ? path.basename(taskDir) : '';
  const threadId = options.threadId || input.threadId || input.flowHash || taskDirBasename || 'default-thread';

  const config = {
    recursionLimit: options.recursionLimit || 60,
    configurable: {
      thread_id: threadId,
      ...options.configurable,
    },
  };

  const hasExplicitBudget = options.tokenBudget != null || input.tokenBudget != null || options.turnBudget != null;
  const explicitBudget = hasExplicitBudget
    ? normalizeTokenBudget(options.tokenBudget || input.tokenBudget || options.turnBudget)
    : undefined;

  const turnIndex = await resolveTurnIndex(graph, config, threadId);

  let snapshotValues: Record<string, unknown> | null = null;
  try {
    const snap = await graph.getState(config);
    if (snap && snap.values && typeof snap.values === 'object') {
      snapshotValues = snap.values as Record<string, unknown>;
    }
  } catch (err) {
    process.stderr.write(`[langgraph] getState pre-check for ${threadId}: ${err instanceof Error ? err.message : String(err)}\n`);
  }

  const diskStatus = taskDir ? (workflowCommonMod.loadWorkflowStatus(taskDir) as Record<string, unknown>) : null;
  const { resumeNode: _stripResume, sliceExecutor: _stripExecutor, subagentSpawner: _stripSpawner, ...restInput } = input || {};
  void _stripResume;
  void _stripExecutor;
  void _stripSpawner;

  const explicitLang = extractExplicitLanguageOption(restInput);
  const boundaryState = snapshotValues?.languageContract
    ? snapshotValues
    : (restInput.languageContract || restInput.originalPromptHash || restInput.originalPrompt ? restInput : null);
  if (snapshotValues?.languageContract && (restInput.languageContract || restInput.originalPromptHash || restInput.originalPrompt)) {
    enforceOrInitializeTaskLanguageContract({
      status: diskStatus,
      state: restInput,
      incomingPrompt: typeof restInput.prompt === 'string' ? restInput.prompt : undefined,
      explicitLanguage: explicitLang,
      contextLabel: 'runKonohaGraph:incoming',
      allowAutoInit: false
    });
  }
  const hasPromptInput = typeof restInput.prompt === 'string' && restInput.prompt.length > 0;
  const langCtx = enforceOrInitializeTaskLanguageContract({
    status: diskStatus,
    state: boundaryState,
    incomingPrompt: hasPromptInput ? String(restInput.prompt) : undefined,
    explicitLanguage: explicitLang,
    contextLabel: 'runKonohaGraph',
    allowAutoInit: hasPromptInput || Boolean(diskStatus?.original_prompt || diskStatus?.prompt)
  });

  const invokeInput = {
    ...restInput,
    ...(langCtx ? buildLanguageStateFields(langCtx) : {}),
    taskDir: taskDir || restInput.taskDir || '',
    threadId,
    turnTokensUsed: 0,
    budgetExceeded: false,
    error: null,
    turnIndex,
  };

  if (explicitBudget !== undefined) {
    invokeInput.tokenBudget = explicitBudget;
  }

  // A caller may hand the executor either beside the input or inside it; both are
  // accepted because the state schema cannot carry a function through the
  // checkpointer, so it never becomes a channel either way.
  const executor = typeof options.sliceExecutor === 'function'
    ? options.sliceExecutor
    : (typeof input?.sliceExecutor === 'function' ? input.sliceExecutor : null);
  const spawner = typeof options.subagentSpawner === 'function'
    ? options.subagentSpawner
    : (typeof input?.subagentSpawner === 'function' ? input.subagentSpawner : null);
  const hasExecutor = executor !== null;
  const hasSpawner = spawner !== null;
  const priorExecutor = getSliceExecutor(threadId);
  const priorSpawner = getSubagentSpawner(threadId);
  if (hasExecutor) setSliceExecutor(threadId, executor);
  if (hasSpawner) setSubagentSpawner(threadId, spawner);
  try {
    const rawResult = await graph.invoke(invokeInput, config);
    return formatGraphOutput(rawResult);
  } finally {
    if (hasExecutor) {
      if (priorExecutor) setSliceExecutor(threadId, priorExecutor);
      else clearSliceExecutor(threadId);
    }
    if (hasSpawner) {
      if (priorSpawner) setSubagentSpawner(threadId, priorSpawner);
      else clearSubagentSpawner(threadId);
    }
  }
}

const agentGraphs = require('./agent_graphs') as typeof import('./agent_graphs');
const { AGENT_GRAPH_SPECS } = require('./agent_graph_specs') as typeof import('./agent_graph_specs');

export {
  createGraphBuilder,
  buildKonohaGraph,
  getWorkflowGraph,
  runKonohaGraph,
  formatGraphOutput,
  KonohaWorkflowState,
  KonohaCheckpointSaver,
  AGENT_GRAPH_SPECS,
};
export const ALL_AGENT_GRAPH_IDS = agentGraphs.ALL_AGENT_GRAPH_IDS;
export const buildSpecialistAgentGraph = agentGraphs.buildSpecialistAgentGraph;
export const getSpecialistAgentGraph = agentGraphs.getSpecialistAgentGraph;
export const runSpecialistAgentGraphAsync = agentGraphs.runSpecialistAgentGraphAsync;
export const recordAgentGraphReport = agentGraphs.recordAgentGraphReport;
export const closeSpecialistGraphConnections = agentGraphs.closeSpecialistGraphConnections;
