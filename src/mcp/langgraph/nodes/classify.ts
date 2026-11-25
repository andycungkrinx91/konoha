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

const { classifyExecutionTrack, computeFlowHash, parseKonohaCommandInvocation } = _requireModule<{
  classifyExecutionTrack: (prompt: string, parsedCmd?: unknown) => string;
  computeFlowHash: (sessionId: string, taskId: string, prompt: string) => string;
  parseKonohaCommandInvocation: (prompt?: string) => ParsedInvocation;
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

export async function classifyNode(state: ClassifyNodeState, config?: ClassifyNodeConfig): Promise<Record<string, unknown>> {
  const taskDir = state.taskDir || '';
  const diskStatus: Record<string, unknown> = taskDir ? (workflowCommon.loadWorkflowStatus(taskDir) || {}) : {};
  const prompt = state.prompt || (typeof diskStatus.prompt === 'string' ? diskStatus.prompt : '') || '';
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
      ...(gate2Waiting ? {} : { hitlChoice: null, hitlRefinement: null, hitlStage: null }),
      advisor_supervisor: advisorSupervisor,
      advisor_spawn_directive: advisorSpawnDirective,
    };
    return budget.finalizeNodeResult(state, payload, 'node_dispatch') as Record<string, unknown>;
  }

  const advisorStatus: Record<string, unknown> = taskDir ? (workflowCommon.loadWorkflowStatus(taskDir) || state.status || {}) : (state.status || {});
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
    intent: isFastTrack ? 'fast_track' : (isPentest ? 'pentest' : 'full_sdlc'),
    invocationMode: parsedCmd.invocationMode,
    isFastTrack,
    phase: isFastTrack ? 'fast_track' : 'plan',
    flowHash,
    advisor_supervisor: advisorSupervisor,
    advisor_spawn_directive: advisorSpawnDirective,
  };

  const nextNode = isFastTrack ? 'node_complete' : 'node_plan';
  return budget.finalizeNodeResult(state, payload, nextNode) as Record<string, unknown>;
}
