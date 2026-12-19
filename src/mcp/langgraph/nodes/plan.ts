'use strict';

const fs = require('fs');
const path = require('path');
const { resolveWorkflowNodeStatus, saveWorkflowStatus } = require('../../workflow_common') as typeof import('../../workflow_common');

const { applyGate1Choice, buildGate1Prompt, parseGateChoice } = require('../../workflow_gates') as { applyGate1Choice: typeof import('../../workflow_gates').applyGate1Choice; buildGate1Prompt: typeof import('../../workflow_gates').buildGate1Prompt; parseGateChoice: typeof import('../../workflow_gates').parseGateChoice };
const { ensureCompiledGate1Plan } = require('../../gate1_plan_compiler') as typeof import('../../gate1_plan_compiler');
const { buildBriefObject } = require('./brief') as typeof import('./brief');
const { computePromptHash } = require('../../workspace_plan') as typeof import('../../workspace_plan');
const sdlcManager = require('../../../workflow/kage-reviewer/sdlc_manager') as typeof import('../../../workflow/kage-reviewer/sdlc_manager');
const { superviseLifecycleStage } = require('../../../workflow/kage-reviewer/advisor_monitor') as { superviseLifecycleStage: typeof import('../../../workflow/kage-reviewer/advisor_monitor').superviseLifecycleStage };
const { finalizeNodeResult } = require('../budget') as { finalizeNodeResult: typeof import('../budget').finalizeNodeResult };
const { buildLanguageStateFields, enforceOrInitializeTaskLanguageContract } = require('../../language_contract_boundary') as typeof import('../../language_contract_boundary');

type AnyRec = Record<string, any>;

function _markPlanApproved(status: AnyRec, rootTaskId: string, gateVerdict?: AnyRec): void {
  status.plan_approved = true;
  status.hitl_gate = null;
  if (gateVerdict) status.gate_verdict = gateVerdict;
  status.phase = 'brief';
  if (!status.approved_plan_revision) {
    status.approved_plan_revision = {
      revision: (typeof status.plan_rejected_count === 'number' ? status.plan_rejected_count : 0) + 1,
      plan_hash: computePromptHash(status.plan || ''),
      approved_at: new Date().toISOString(),
      task_id: rootTaskId
    };
  }
}

function _pauseAtGate1(
  state: AnyRec,
  status: AnyRec,
  taskDir: string,
  rootTaskId: string,
  options: { clearChoice?: boolean; langFields?: AnyRec } = {}
): AnyRec {
  const clearChoice = options.clearChoice === true;
  const langFields = options.langFields || {};
  const projectPath = String(status.project_path || state.projectPath || '');
  const rawPrompt = String(status.original_prompt || status.prompt || state.prompt || '');
  if (rawPrompt && !status.prompt) status.prompt = rawPrompt;
  if (!status.brief || clearChoice) {
    status.brief = buildBriefObject({
      prompt: rawPrompt,
      plan: status.plan || 'Pending plan compilation.',
      tokenBudget: typeof state.tokenBudget === 'number' ? state.tokenBudget : undefined,
      languageContract: status.language_contract
    });
  }
  const compiledPlan = ensureCompiledGate1Plan(status, taskDir, projectPath, {
    prompt: rawPrompt,
    forceRegenerate: clearChoice
  });
  if (compiledPlan || clearChoice || !status.brief) {
    status.brief = buildBriefObject({
      prompt: rawPrompt,
      plan: compiledPlan || status.plan || 'Standard implementation plan.',
      tokenBudget: typeof state.tokenBudget === 'number' ? state.tokenBudget : undefined,
      languageContract: status.language_contract
    });
  }
  if (taskDir) saveWorkflowStatus(taskDir, status);
  const prompt = buildGate1Prompt(
    status,
    taskDir,
    rootTaskId,
    clearChoice && compiledPlan ? compiledPlan : undefined,
    {
      ...(state.client ? { client: String(state.client) } : {}),
      ...(projectPath ? { projectPath } : {})
    }
  );
  const payload: AnyRec = {
    status,
    plan: status.plan,
    ...langFields,
    phase: 'plan',
    hitlPending: true,
    hitlStage: 'gate1',
    result: prompt
  };
  if (clearChoice) {
    payload.hitlChoice = null;
    payload.hitlRefinement = null;
  }
  return finalizeNodeResult(state, payload, 'node_brief', {
    selfResume: true,
    selfNode: 'node_plan',
    source: prompt
  });
}

export async function planNode(state: AnyRec): Promise<AnyRec> {
  const taskDir = state.taskDir || '';
  if (taskDir) fs.mkdirSync(taskDir, { recursive: true });
  const status = resolveWorkflowNodeStatus(taskDir, state.status, { phase: 'plan' }) as AnyRec;
  const langCtx = enforceOrInitializeTaskLanguageContract({ status, state, contextLabel: 'planNode', allowAutoInit: true });
  const langFields = buildLanguageStateFields(langCtx);
  const rootTaskId = (typeof status.task_id === 'string' && status.task_id) || path.basename(taskDir) || state.threadId;

  if (state.hitlChoice && (state.hitlStage === 'gate1' || !status.plan_approved)) {
    const choiceObj = parseGateChoice(state.hitlChoice, state.hitlRefinement);
    if (choiceObj) {
      const choiceResult = applyGate1Choice(choiceObj, status, taskDir, sdlcManager);
      if (choiceResult && choiceResult.approved) {
        status.plan_approved = true;
        status.hitl_gate = null;
        status.phase = 'brief';
        const compactionAudit = superviseLifecycleStage('compaction', {
          status,
          taskDir,
          goal: status.prompt || state.prompt || '',
          todos: choiceResult.todos || status.tasks || state.todos || [],
          client: status.client || state.client,
          compaction: choiceResult.compaction || status.compaction
        });
        if (taskDir) saveWorkflowStatus(taskDir, status);

        const payload = {
          status,
          plan: status.plan,
          ...langFields,
          compaction: choiceResult.compaction || status.compaction,
          advisor_compaction_audit: compactionAudit,
          todos: choiceResult.todos || status.tasks || [],
          walkthrough_steps: choiceResult.walkthrough_steps,
          client_todo_directive: choiceResult.client_todo_directive,
          phase: 'brief',
          hitlPending: false,
          hitlStage: null,
          hitlChoice: null,
          hitlRefinement: null,
        };
        return finalizeNodeResult(state, payload, 'node_brief', { source: choiceObj });
      }

      status.plan_approved = false;
      status.hitl_gate = 'pending_plan_approval';
      return _pauseAtGate1(state, status, taskDir, rootTaskId, { clearChoice: true, langFields });
    }
  }

  const rootRecord = sdlcManager.getTask(rootTaskId);
  // `in_progress` is stamped by runSannin on every dispatch, before any gate is
  // answered, so it can never prove the plan was approved. Only the verdict
  // applyGate1Choice writes into the task evidence is authoritative.
  const isApprovedInDb = Boolean(rootRecord && (
    rootRecord.status === 'completed' || rootRecord.evidence?.gate1_verdict === 'approved'
  ));

  if (status.plan_approved || isApprovedInDb) {
    _markPlanApproved(status, rootTaskId);
    if (taskDir) saveWorkflowStatus(taskDir, status);

    const planData = status.plan || 'Plan approved.';
    const payload = {
      status,
      plan: planData,
      ...langFields,
      phase: 'brief',
      hitlPending: false,
      hitlStage: null,
      hitlChoice: null,
      hitlRefinement: null,
    };
    return finalizeNodeResult(state, payload, 'node_brief', { source: planData });
  }

  // YOLO (hitl_mode=disabled) skips Gate 1 outright; KONOHA_HITL_MODE=enabled
  // still forces the gate, and the auto-approval is recorded for audit.
  const projectPath = String(status.project_path || state.projectPath || '');
  let yoloActive = false;
  try {
    const cfg = sdlcManager.getProjectSdlcConfig(projectPath) as { hitl_mode?: string };
    yoloActive = cfg.hitl_mode === 'disabled';
  } catch { yoloActive = false; }
  if (yoloActive && String(process.env.KONOHA_HITL_MODE || '').trim().toLowerCase() !== 'enabled') {
    _markPlanApproved(status, rootTaskId, { gate: 'gate_1', action: 'approve', choice: 'YOLO auto-approval', auto: true });
    if (taskDir) saveWorkflowStatus(taskDir, status);
    return finalizeNodeResult(state, {
      status,
      plan: status.plan || 'Plan approved under YOLO mode.',
      ...langFields,
      phase: 'brief',
      hitlPending: false,
      hitlStage: null,
      hitlChoice: null,
      hitlRefinement: null
    }, 'node_brief', { source: { yolo: true, gate: 'gate_1' } });
  }

  status.phase = 'plan';
  status.hitl_gate = 'pending_plan_approval';
  return _pauseAtGate1(state, status, taskDir, rootTaskId, { clearChoice: false, langFields });
}

module.exports = { planNode };
