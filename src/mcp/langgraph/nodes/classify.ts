'use strict';

import fs = require('fs');
import path = require('path');
import workflowCommon = require('../../workflow_common');
import type { WorkflowStatusRecord } from '../../workflow_common';
import type AdvisorMonitorMod = require('../../../workflow/kage-reviewer/advisor_monitor');
import type AdvisorSteeringMod = require('../../../workflow/kage-reviewer/advisor_steering');

export interface ClassifyNodeState {
  prompt?: string;
  taskDir?: string;
  threadId?: string;
  projectPath?: string;
  client?: string;
  intent?: string;
  isFastTrack?: boolean;
  flowHash?: string;
  sessionId?: string;
  status?: WorkflowStatusRecord | Record<string, unknown>;
  tokenBudget?: number;
  turnTokensUsed?: number;
  [key: string]: unknown;
}

export interface ClassifyNodeConfig {
  configurable?: { thread_id?: string };
}

interface ParsedInvocation {
  invocationMode: string;
  explicitSlash: boolean;
  targetAgent: string | null;
  cleanPrompt: string;
}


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

const { classifyExecutionTrack, computeFlowHash, parseKonohaCommandInvocation, routeByKeywordsWithPrompt } = _requireModule<{
  classifyExecutionTrack: (prompt: string, parsedCmd?: unknown) => string;
  computeFlowHash: (sessionId: string, taskId: string, prompt: string) => string;
  parseKonohaCommandInvocation: (prompt?: string) => ParsedInvocation;
  routeByKeywordsWithPrompt?: (taskDir: string | null, prompt: string) => string;
}>(['../../workflow_sannin', '../../../../src/mcp/workflow_sannin']);
const advisorMonitor: typeof AdvisorMonitorMod = require('../../../workflow/kage-reviewer/advisor_monitor');
const { buildAdvisorStartupDirective } = _requireModule<{ buildAdvisorStartupDirective: (opts: Record<string, unknown>) => Record<string, unknown> }>([
  '../../lazy_subagent',
  '../../../../src/mcp/lazy_subagent'
]);
const budget = _requireModule<{ finalizeNodeResult: (state: unknown, payload: Record<string, unknown>, nextNode?: string, opts?: Record<string, unknown>) => Record<string, unknown> }>([
  '../budget',
  '../../../../dist/mcp/langgraph/budget'
]);

const EXPLORE_MAX_ENTRIES = 20;
const EXPLORE_MAX_FILES = 6;
const EXPLORE_IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', '.konoha', '.next', 'build', '.turbo']);
const EXPLORE_CANDIDATE_FILES = [
  'package.json',
  'tsconfig.json',
  'pyproject.toml',
  'go.mod',
  'Cargo.toml',
  'README.md',
  'src/index.ts',
  'src/main.ts',
  'src/app.ts',
  'app/page.tsx',
  'src/routes/+page.svelte',
  'index.ts',
  'index.js',
  'main.py'
] as const;

function _exploreWorkspaceReadOnly(projectPath: string): {
  status: 'explored' | 'not_required';
  rationale: string;
  findings: string[];
  files_inspected: string[];
  recorded_at: string;
} {
  const recordedAt = new Date().toISOString();
  const findings: string[] = [];
  const filesInspected: string[] = [];

  try {
    const entries = fs.readdirSync(projectPath)
      .filter((name) => !EXPLORE_IGNORED_DIRS.has(name))
      .sort()
      .slice(0, EXPLORE_MAX_ENTRIES);
    findings.push(`Workspace root entries (${entries.length}): ${entries.slice(0, 12).join(', ') || '(empty)'}${entries.length > 12 ? ', ...' : ''}`);
  } catch {
    return {
      status: 'not_required',
      rationale: 'Workspace directory could not be read for exploration.',
      findings: [],
      files_inspected: [],
      recorded_at: recordedAt
    };
  }

  for (const relPath of EXPLORE_CANDIDATE_FILES) {
    if (filesInspected.length >= EXPLORE_MAX_FILES) break;
    const absPath = path.join(projectPath, relPath);
    try {
      const stat = fs.lstatSync(absPath);
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      filesInspected.push(relPath);
      if (relPath === 'package.json') {
        const raw = fs.readFileSync(absPath, 'utf8');
        const pkg = JSON.parse(raw) as {
          name?: string;
          scripts?: Record<string, string>;
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        const pkgName = typeof pkg.name === 'string' && pkg.name ? pkg.name : '(unnamed)';
        const scriptNames = pkg.scripts && typeof pkg.scripts === 'object' ? Object.keys(pkg.scripts).slice(0, 8) : [];
        const depNames = [
          ...Object.keys(pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {}),
          ...Object.keys(pkg.devDependencies && typeof pkg.devDependencies === 'object' ? pkg.devDependencies : {})
        ].slice(0, 8);
        findings.push(
          `package.json: name=${pkgName}${scriptNames.length ? `, scripts=[${scriptNames.join(', ')}]` : ''}${depNames.length ? `, deps=[${depNames.join(', ')}]` : ''}`
        );
      } else {
        findings.push(`Detected ${relPath} (${stat.size} bytes)`);
      }
    } catch {
      // Skip unreadable or invalid files in read-only exploration
    }
  }

  return {
    status: 'explored',
    rationale: 'Bounded read-only inspection of workspace root, manifest, and entry points.',
    findings,
    files_inspected: filesInspected,
    recorded_at: recordedAt
  };
}

function _preserveStringArrayField(target: Record<string, unknown>, key: string, candidate: unknown): void {
  if (Array.isArray(target[key]) && (target[key] as unknown[]).length > 0) return;
  if (Array.isArray(candidate) && candidate.length > 0) {
    target[key] = candidate.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()));
  }
}

function _handleDirectSubagentClassify(params: {
  state: ClassifyNodeState;
  taskDir: string;
  threadId: string;
  prompt: string;
  flowHash: string;
  parsedCmd: ReturnType<typeof parseKonohaCommandInvocation>;
  langCtx: ReturnType<typeof import('../../language_contract_boundary').enforceOrInitializeTaskLanguageContract>;
  langFields: Record<string, unknown>;
}): Record<string, unknown> {
  const { state, taskDir, threadId, prompt, flowHash, parsedCmd, langCtx, langFields } = params;
  fs.mkdirSync(taskDir, { recursive: true });
  const status: Record<string, unknown> = workflowCommon.loadWorkflowStatus(taskDir) || state.status || {};
  const directAgent = (parsedCmd.targetAgent as string).replace(/_/g, '-');
  status.invocation_mode = 'direct_subagent';
  status.direct_subagent = directAgent;
  status.mandatory_kage_review = true;
  status.plan_approved = true;
  status.phase = 'execute';
  status.assigned_agent = directAgent;
  if (!Array.isArray(status.tasks) || status.tasks.length === 0) {
    status.tasks = [{
      id: 'direct-subagent-1',
      agent: directAgent,
      task: parsedCmd.cleanPrompt || prompt,
      status: 'pending'
    }];
  }
  const advisorSupervisor = advisorMonitor.initAdvisorSessionSupervisor({
    client: state.client || (status.client as string), status, goal: prompt, todos: (status.tasks as AdvisorSteeringMod.TodoItemLike[])
  });
  if (langCtx) {
    status.original_prompt = langCtx.originalPrompt;
    status.original_prompt_hash = langCtx.originalPromptHash;
    status.language_contract = langCtx.contract;
  }
  const advisorSpawnDirective = buildAdvisorStartupDirective({
    client: state.client || status.client, projectPath: status.project_path || state.projectPath, prompt, taskDir
  });
  advisorMonitor.superviseLifecycleStage('classify', { status, taskDir, goal: prompt, todos: (status.tasks as AdvisorSteeringMod.TodoItemLike[]) });
  workflowCommon.saveWorkflowStatus(taskDir, status);

  const gate2Waiting = Boolean(
    status.hitl_gate === 'pending_human_signoff' ||
    status.hitl_gate === 'delivery_signoff' ||
    status.hitl_gate === 'Gate 2 (Delivery Sign-Off)' ||
    status.phase === 'delivery_signoff'
  );
  const payload = {
    threadId,
    status,
    intent: 'direct_subagent',
    invocationMode: 'direct_subagent',
    directSubagent: directAgent,
    mandatoryKageReview: true,
    isFastTrack: false,
    phase: 'execute',
    flowHash,
    ...langFields,
    ...(gate2Waiting ? {} : { hitlChoice: null, hitlRefinement: null, hitlStage: null }),
    advisor_supervisor: advisorSupervisor,
    advisor_spawn_directive: advisorSpawnDirective,
  };
  return budget.finalizeNodeResult(state, payload, 'node_dispatch') as Record<string, unknown>;
}

export async function classifyNode(state: ClassifyNodeState, config?: ClassifyNodeConfig): Promise<Record<string, unknown>> {
  const taskDir = state.taskDir || '';
  const diskStatus: Record<string, unknown> = taskDir ? (workflowCommon.loadWorkflowStatus(taskDir) || {}) : {};
  const prompt = state.prompt || (typeof diskStatus.prompt === 'string' ? diskStatus.prompt : '') || '';
  const {
    buildLanguageStateFields,
    enforceOrInitializeTaskLanguageContract
  } = require('../../language_contract_boundary') as typeof import('../../language_contract_boundary');
  const langCtx = enforceOrInitializeTaskLanguageContract({
    status: diskStatus,
    state,
    incomingPrompt: prompt,
    contextLabel: 'classifyNode',
    allowAutoInit: true
  })!;
  const langFields = buildLanguageStateFields(langCtx);
  const threadId = state.threadId || config?.configurable?.thread_id || '';
  const parsedCmd = parseKonohaCommandInvocation(prompt);
  const isDirectSubagent = parsedCmd.invocationMode === 'direct_subagent' && Boolean(parsedCmd.targetAgent);
  const isExplicitKonoha = Boolean(parsedCmd.explicitSlash && parsedCmd.invocationMode === 'konoha_orchestrator');
  const persistedTrack = typeof diskStatus.execution_track === 'string' ? diskStatus.execution_track : '';

  const explicitTrack = isExplicitKonoha ? 'full_sdlc' : (
    state.isFastTrack ? 'fast_track' : (
      (state.intent === 'full_sdlc' || state.intent === 'pentest' || state.intent === 'fast_track')
        ? state.intent
        : (!isDirectSubagent && persistedTrack === 'full_sdlc' ? 'full_sdlc' : null)
    )
  );
  const isPentest = workflowCommon.isPentestTask(prompt) || explicitTrack === 'pentest';
  const track = isPentest ? 'pentest' : (explicitTrack || classifyExecutionTrack(prompt, parsedCmd));
  const isFastTrack = !isDirectSubagent && !isExplicitKonoha && track === 'fast_track';
  const taskId = path.basename(taskDir || 'default');
  const flowHash = state.flowHash || computeFlowHash(state.sessionId || threadId || 'default', taskId, prompt);

  if (isDirectSubagent && taskDir) {
    return _handleDirectSubagentClassify({ state, taskDir, threadId, prompt, flowHash, parsedCmd, langCtx, langFields });
  }

  const advisorStatus: Record<string, unknown> = taskDir ? (workflowCommon.loadWorkflowStatus(taskDir) || state.status || {}) : (state.status || {});
  if (langCtx) {
    advisorStatus.original_prompt = langCtx.originalPrompt;
    advisorStatus.original_prompt_hash = langCtx.originalPromptHash;
    advisorStatus.language_contract = langCtx.contract;
  }
  _preserveStringArrayField(advisorStatus, 'routed_skills', state.routedSkills ?? state.routed_skills);
  _preserveStringArrayField(advisorStatus, 'selected_skills', state.selectedSkills ?? state.selected_skills);
  _preserveStringArrayField(advisorStatus, 'active_skills', state.activeSkills ?? state.active_skills);

  const resolvedIntent = isFastTrack ? 'fast_track' : (isPentest ? 'pentest' : 'full_sdlc');
  const existingAgent = [advisorStatus.selected_agent, advisorStatus.assigned_agent]
    .find((a): a is string => typeof a === 'string' && Boolean(a.trim()) && !['sannin', 'auto'].includes(a.trim().toLowerCase()));
  let triageLeadAgent = existingAgent || (isPentest ? 'akatsuki' : (isFastTrack ? 'sannin' : ''));
  if (!triageLeadAgent && typeof routeByKeywordsWithPrompt === 'function' && prompt) {
    try {
      const routed = routeByKeywordsWithPrompt(taskDir || null, prompt);
      triageLeadAgent = routed.startsWith('mcp_') ? routed.substring(4) : routed;
    } catch {
      triageLeadAgent = 'anbu';
    }
  }
  if (!triageLeadAgent) triageLeadAgent = 'anbu';

  advisorStatus.triage = {
    intent: resolvedIntent,
    track,
    risk: isPentest ? 'high' : (isFastTrack ? 'low' : 'medium'),
    lead_agent: triageLeadAgent,
    scope: parsedCmd.cleanPrompt ? parsedCmd.cleanPrompt.slice(0, 140) : track,
    dor_ready: typeof advisorStatus.dor_ready === 'boolean' ? advisorStatus.dor_ready : true,
    recorded_at: new Date().toISOString()
  };

  if (!isFastTrack) {
    const projectPath = String(state.projectPath || advisorStatus.project_path || '').trim();
    const explorationDisabled = advisorStatus.exploration_required === false || state.skipExploration === true;
    if (explorationDisabled) {
      advisorStatus.exploration = {
        status: 'not_required',
        rationale: 'Marked unnecessary by triage.',
        findings: [],
        files_inspected: [],
        recorded_at: new Date().toISOString()
      };
    } else if (!projectPath || !fs.existsSync(projectPath) || !fs.statSync(projectPath).isDirectory()) {
      advisorStatus.exploration = {
        status: 'not_required',
        rationale: 'No valid workspace directory available for exploration.',
        findings: [],
        files_inspected: [],
        recorded_at: new Date().toISOString()
      };
    } else {
      advisorStatus.exploration = _exploreWorkspaceReadOnly(projectPath);
    }
  }

  const advisorSupervisor = advisorMonitor.initAdvisorSessionSupervisor({
    client: state.client || (advisorStatus.client as string), status: advisorStatus, goal: prompt, todos: ((advisorStatus.tasks as AdvisorSteeringMod.TodoItemLike[]) || [])
  });
  if (taskDir) {
    fs.mkdirSync(taskDir, { recursive: true });
    workflowCommon.saveWorkflowStatus(taskDir, advisorStatus);
  }
  const advisorSpawnDirective = buildAdvisorStartupDirective({
    client: state.client || advisorStatus.client, projectPath: state.projectPath || advisorStatus.project_path, prompt, taskDir
  });

  const payload = {
    threadId,
    status: advisorStatus,
    intent: resolvedIntent,
    invocationMode: parsedCmd.invocationMode,
    isFastTrack,
    phase: isFastTrack ? 'fast_track' : 'plan',
    flowHash,
    ...langFields,
    advisor_supervisor: advisorSupervisor,
    advisor_spawn_directive: advisorSpawnDirective,
  };

  const nextNode = isFastTrack ? 'node_complete' : 'node_plan';
  return budget.finalizeNodeResult(state, payload, nextNode) as Record<string, unknown>;
}
