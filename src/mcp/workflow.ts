'use strict';

const path = require('path');
import workflowCommon = require('./workflow_common');
import langgraph = require('./langgraph');
import type WorkflowSanninMod = require('./workflow_sannin');

export const WORKFLOW_PHASES = workflowCommon.WORKFLOW_PHASES;
export const HITL_GATES = workflowCommon.HITL_GATES;

function _requireModule<T>(candidates: readonly string[]): T {
  for (const candidate of candidates) {
    try {
      return require(candidate) as T;
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      const msg = (err as { message?: string } | null)?.message || '';
      if (code !== 'MODULE_NOT_FOUND' || !msg.includes(candidate)) throw err;
    }
  }
  throw new Error(`Module unreachable (tried ${candidates.join(', ')})`);
}

const gates = _requireModule<{
  GATE1_CHOICES: readonly string[];
  GATE1_REFINE_LABEL: string;
  GATE2_CHOICES: readonly string[];
  buildGate1Prompt: (...args: unknown[]) => string;
  buildGate2Prompt: (...args: unknown[]) => string;
  parseGateChoice: (choice: unknown, refinement?: unknown) => unknown;
  applyGate1Choice: (...args: unknown[]) => { ok: boolean; nextPhase?: string };
  applyGate2Choice: (...args: unknown[]) => { ok: boolean; nextPhase?: string };
}>(['./workflow_gates', '../../src/mcp/workflow_gates']);
const dispatchMod = _requireModule<{
  runAislopGate: (...args: unknown[]) => unknown;
  workflowDispatch: (...args: unknown[]) => unknown;
  workflowDispatchCompleted: (...args: unknown[]) => unknown;
  workflowReviewApproved: (...args: unknown[]) => boolean;
}>(['./workflow_dispatch', '../../src/mcp/workflow_dispatch']);
const runner = _requireModule<{ runMcpWorkflow: (taskDir?: string | null, options?: Record<string, unknown>) => string }>([
  './workflow_runner',
  '../../src/mcp/workflow_runner'
]);
const sannin: typeof WorkflowSanninMod = require('./workflow_sannin');

export const GATE1_CHOICES = gates.GATE1_CHOICES;
export const GATE1_REFINE_LABEL = gates.GATE1_REFINE_LABEL;
export const GATE2_CHOICES = gates.GATE2_CHOICES;
export const buildGate1Prompt = gates.buildGate1Prompt;
export const buildGate2Prompt = gates.buildGate2Prompt;
export const parseGateChoice = gates.parseGateChoice;
export const applyGate1Choice = gates.applyGate1Choice;
export const applyGate2Choice = gates.applyGate2Choice;

export const getResolvedTaskDir = workflowCommon.getResolvedTaskDir;
export const readFileSafe = workflowCommon.readFileSafe;
export const runAislopGate = dispatchMod.runAislopGate;
export const loadWorkflowStatus = workflowCommon.loadWorkflowStatus;
export const saveWorkflowStatus = workflowCommon.saveWorkflowStatus;
export const parseKonohaCommandInvocation = sannin.parseKonohaCommandInvocation;
export const routeByKeywordsWithPrompt = sannin.routeByKeywordsWithPrompt;
export const dispatchParallelSlices = sannin.dispatchParallelSlices;
export const dispatchParallelSlicesAsync = sannin.dispatchParallelSlicesAsync;
export const runSannin = sannin.runSannin;
export const runSanninAsync = sannin.runSanninAsync;
export const computeFlowHash = sannin.computeFlowHash;
export const compute_flow_hash = sannin.computeFlowHash;
export const workflowHash = workflowCommon.workflowHash;
export const workflowDispatch = dispatchMod.workflowDispatch;
export const workflowDispatchCompleted = dispatchMod.workflowDispatchCompleted;
export const VALIDATION_EVIDENCE_PATTERN = workflowCommon.VALIDATION_EVIDENCE_PATTERN;
export const isPentestTask = workflowCommon.isPentestTask;
export const isCleanValidation = workflowCommon.isCleanValidation;
export const workflowParseTasks = workflowCommon.workflowParseTasks;
export const workflowReviewApproved = dispatchMod.workflowReviewApproved;
export const cleanupTransientScratchFiles = workflowCommon.cleanupTransientScratchFiles;
export const classifyExecutionTrack = sannin.classifyExecutionTrack;
export const detectParallelWorkstreams = sannin.detectParallelWorkstreams;
export const runMcpWorkflow = runner.runMcpWorkflow;
export const buildKonohaGraph = langgraph.buildKonohaGraph;
export const getWorkflowGraph = langgraph.getWorkflowGraph;
export const runKonohaGraph = langgraph.runKonohaGraph;
export const KonohaWorkflowState = langgraph.KonohaWorkflowState;
export const KonohaCheckpointSaver = langgraph.KonohaCheckpointSaver;

interface InitOptions {
  projectPath?: string;
  project_path?: string;
  sessionId?: string;
  session_id?: string;
  prompt?: string;
  tokenBudget?: number;
  token_budget?: number;
  threadId?: string;
  taskId?: string;
  autoSignoff?: boolean;
  choice?: string;
  gate_choice?: string;
  gateChoice?: string;
  hitlChoice?: string;
  action?: string;
  refinement?: string;
  hitlRefinement?: string;
  feedback?: string;
  notes?: string;
  intent?: string;
  isFastTrack?: boolean;
  fast_track?: boolean;
  client?: string;
  budget?: number;
  selectedAgent?: string;
  language?: string;
  explicitLanguage?: string;
  lang?: string;
}

export async function sanninWorkflowInit(taskDir: string, options: InitOptions = {}): Promise<unknown> {
  const explicitProjectPath = options.projectPath ?? options.project_path;
  const explicitSessionId = options.sessionId ?? options.session_id;
  const safeTaskDir = taskDir ? workflowCommon.getResolvedTaskDir(taskDir, explicitProjectPath, explicitSessionId) : '';
  const explicitPrompt = options.prompt !== undefined && options.prompt !== '' ? options.prompt : undefined;
  const explicitTokenBudget = options.tokenBudget ?? options.token_budget ?? options.budget;
  const threadId = options.threadId || options.taskId || (safeTaskDir ? path.basename(safeTaskDir) : 'default-thread');
  const explicitAutoSignoff = options.autoSignoff !== undefined ? options.autoSignoff : undefined;
  const hitlChoice = options.choice || options.gate_choice || options.gateChoice || options.hitlChoice || options.action || null;
  const hitlRefinement = options.refinement || options.hitlRefinement || options.feedback || options.notes || null;
  const explicitIntent = options.intent !== undefined && options.intent !== '' ? options.intent : undefined;
  const explicitIsFastTrack = options.isFastTrack !== undefined
    ? options.isFastTrack
    : (options.fast_track !== undefined ? options.fast_track : undefined);
  const explicitClient = options.client !== undefined && options.client !== '' ? options.client : undefined;
  const normalizedProjectPath = explicitProjectPath !== undefined && explicitProjectPath !== '' ? explicitProjectPath : undefined;
  const normalizedSessionId = explicitSessionId !== undefined && explicitSessionId !== '' ? explicitSessionId : undefined;
  const { extractExplicitLanguageOption, enforceOrInitializeTaskLanguageContract } = require('./language_contract_boundary') as typeof import('./language_contract_boundary');
  const explicitLanguage = extractExplicitLanguageOption(options);
  const loadedSt = safeTaskDir ? (workflowCommon.loadWorkflowStatus(safeTaskDir) as Record<string, unknown>) : null;
  if (loadedSt && options.selectedAgent && (!loadedSt.selected_agent || loadedSt.assigned_agent === 'sannin')) {
    loadedSt.selected_agent = options.selectedAgent;
    loadedSt.assigned_agent = options.selectedAgent;
  }
  const langCtx = loadedSt
    ? enforceOrInitializeTaskLanguageContract({ status: loadedSt, incomingPrompt: explicitPrompt, explicitLanguage, contextLabel: 'sanninWorkflowInit', allowAutoInit: Boolean(explicitPrompt || loadedSt.prompt || loadedSt.original_prompt) })
    : null;
  if (safeTaskDir && loadedSt && (options.selectedAgent || langCtx)) {
    workflowCommon.saveWorkflowStatus(safeTaskDir, loadedSt);
  }

  const graphInput: Record<string, unknown> = {
    taskDir: safeTaskDir,
    threadId,
    hitlChoice,
    hitlRefinement,
    budgetExceeded: false,
    error: null,
  };
  if (explicitPrompt !== undefined) graphInput.prompt = explicitPrompt;
  if (langCtx) {
    graphInput.originalPrompt = langCtx.originalPrompt;
    graphInput.originalPromptHash = langCtx.originalPromptHash;
    graphInput.languageContract = langCtx.contract;
  }
  if (explicitLanguage) graphInput.explicitLanguage = explicitLanguage;
  if (normalizedProjectPath !== undefined) graphInput.projectPath = normalizedProjectPath;
  if (explicitTokenBudget !== undefined) graphInput.tokenBudget = explicitTokenBudget;
  if (explicitAutoSignoff !== undefined) graphInput.autoSignoff = explicitAutoSignoff;
  if (explicitIntent !== undefined) graphInput.intent = explicitIntent;
  if (explicitIsFastTrack !== undefined) graphInput.isFastTrack = explicitIsFastTrack;
  if (explicitClient !== undefined) graphInput.client = explicitClient;
  if (normalizedSessionId !== undefined) graphInput.sessionId = normalizedSessionId;

  return langgraph.runKonohaGraph(
    graphInput,
    { threadId, ...(explicitTokenBudget !== undefined ? { tokenBudget: explicitTokenBudget } : {}) }
  );
}

export async function sanninWorkflowNext(taskDir: string, options: InitOptions = {}): Promise<unknown> {
  const safeTaskDir = taskDir ? workflowCommon.getResolvedTaskDir(taskDir, options.projectPath || options.project_path, options.sessionId || options.session_id) : '';
  const threadId = options.threadId || options.taskId || (safeTaskDir ? path.basename(safeTaskDir) : 'default-thread');
  const hitlChoice = options.choice || options.gate_choice || options.gateChoice || options.hitlChoice || options.action || null;
  const hitlRefinement = options.refinement || options.hitlRefinement || options.feedback || options.notes || null;
  const tokenBudget = options.tokenBudget || options.token_budget || options.budget;
  const client = options.client || '';
  const sessionId = options.sessionId || options.session_id || '';
  const { extractExplicitLanguageOption, enforceOrInitializeTaskLanguageContract } = require('./language_contract_boundary') as typeof import('./language_contract_boundary');
  const explicitLanguage = extractExplicitLanguageOption(options);
  const loadedSt = safeTaskDir ? (workflowCommon.loadWorkflowStatus(safeTaskDir) as Record<string, unknown>) : null;
  const langCtx = loadedSt
    ? enforceOrInitializeTaskLanguageContract({ status: loadedSt, explicitLanguage, contextLabel: 'sanninWorkflowNext', allowAutoInit: Boolean(loadedSt.prompt || loadedSt.original_prompt) })
    : null;
  const input: Record<string, unknown> = {
    taskDir: safeTaskDir,
    threadId,
    hitlChoice,
    hitlRefinement,
    ...(langCtx ? { originalPrompt: langCtx.originalPrompt, originalPromptHash: langCtx.originalPromptHash, languageContract: langCtx.contract } : {}),
    ...(explicitLanguage ? { explicitLanguage } : {}),
    ...(client ? { client } : {}),
    ...(sessionId ? { sessionId } : {}),
    budgetExceeded: false,
    error: null,
    ...(options.autoSignoff !== undefined ? { autoSignoff: options.autoSignoff } : {}),
  };
  if (tokenBudget) {
    input.tokenBudget = tokenBudget;
  }
  return langgraph.runKonohaGraph(input, { threadId, ...(tokenBudget ? { tokenBudget } : {}) });
}

export const sanninWorkflowStatus = workflowCommon.loadWorkflowStatus;

export function sanninWorkflowReset(taskDir: string): ReturnType<typeof workflowCommon.loadWorkflowStatus> {
  const status = workflowCommon.loadWorkflowStatus(taskDir);
  if (status) {
    status.phase = 'route';
    status.plan_approved = false;
    status.human_signed_off = false;
    status.hitl_gate = null;
    status.budget_exceeded = false;
    status.error = null;
    workflowCommon.saveWorkflowStatus(taskDir, status);
  }
  return status;
}

