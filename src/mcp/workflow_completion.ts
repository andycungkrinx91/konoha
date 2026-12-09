'use strict';

/**
 * src/mcp/workflow_completion.ts — Workflow Phase Completion & Synthesis Handlers.
 *
 * Implements completion routing for explore, research, plan, execute, document, and review phases,
 * calculating confidence ratings and orchestrating remediation loops.
 */

import * as path from 'node:path';
import {
  checkAiSlopGate,
  checkSecurityReview,
  calculateMechanicalConfidence,
  buildReviewGateBlock,
  evaluateTaskEvidence,
  writeFinalReport,
  extractModifiedFiles,
  formatTaskSummary,
  sendTelegramCompletion,
} from './workflow_completion_helpers';
import { workflowParseTasks, saveWorkflowStatus, cleanupTransientScratchFiles } from './workflow_common';
import type { GateWorkflowStatus } from './doc_quality_gate';
import { buildGate1Prompt, buildGate2Prompt } from './workflow_gates';
import { swallow } from '@konoha/kernel';

type AnyRec = Record<string, unknown>;

interface WorkflowTask {
  id?: unknown;
  agent?: unknown;
  task?: unknown;
  status?: unknown;
  result?: unknown;
  validation?: unknown;
  files_created?: unknown;
  files_modified?: unknown;
  completed_dispatch_id?: unknown;
  retry_of_dispatch?: unknown;
  syntax_gate_failed?: unknown;
  worktree_merge?: unknown;
  worktree_merged?: unknown;
  verified?: unknown;
  parallel_group?: unknown;
  [key: string]: unknown;
}

interface WorkflowStatus extends AnyRec {
  phase?: string;
  status?: string;
  error?: string;
  assigned_agent?: string;
  session_id?: string;
  client?: string;
  task_id?: string;
  prompt?: string;
  plan?: string;
  findings?: string;
  exploration_evidence?: string;
  report?: string;
  confidence?: number;
  hitl_gate?: string | null;
  plan_approved?: boolean;
  human_signed_off?: boolean;
  research_completed?: boolean;
  replanned?: boolean;
  remediation_loop?: boolean;
  advisor_cycles?: number;
  slop_cycles?: number;
  document_attempts?: number;
  tasks?: WorkflowTask[];
  history?: AnyRec[];
  completed_dispatches?: unknown[];
  completed_executors?: unknown[];
  pending_executors?: unknown[];
  dispatch_results?: Record<string, unknown>;
  deliverables?: string[];
  executed?: Record<string, AnyRec>;
  slop_result?: AnyRec | null;
  akatsuki_gate?: AnyRec | null;
  advisor_approved?: boolean;
  advisor_feedback?: unknown;
  advisor_review?: AnyRec | null;
  review?: AnyRec | null;
  active_parallel_group?: string | null;
  document_gate?: { passed?: boolean; feedback?: string; attempts?: number; gate_status?: string; error?: string | null } | null;
}

interface SdlcTaskPatch {
  id?: string;
  description?: string;
  status?: string;
  evidence?: unknown;
  project_path?: string;
  session_id?: string;
  client?: string;
  slop_result?: unknown;
  slop_cycles?: number;
  [key: string]: unknown;
}

interface SlopFindingLike {
  rule: string;
  description: string;
}

interface SdlcManagerLike {
  createTask: (data: SdlcTaskPatch) => unknown;
  updateTask: (id: string | null | undefined, updates: SdlcTaskPatch) => unknown;
  getTask: (id: string | null | undefined) => { evidence?: unknown; status?: string } | null;
  generateSlopFixTask?: (deliveryGateReport?: { findings?: SlopFindingLike[] } | null) => string;
}

function enqueueRemediationTask(options: AnyRec): void {
  const { status, resolvedTaskDir, sdlcManager, fixTaskId, fixTaskText, agent } = options as {
    status: WorkflowStatus; resolvedTaskDir: string; sdlcManager: SdlcManagerLike;
    fixTaskId: string; fixTaskText: string; agent: string;
  };
  const remediationTask: WorkflowTask = {
    id: fixTaskId,
    agent,
    task: fixTaskText,
    line: 0,
    status: 'pending',
    result: '',
    validation: []
  };

  try {
    sdlcManager.createTask({
      id: fixTaskId,
      description: fixTaskText,
      status: 'in_progress',
      project_path: resolvedTaskDir,
      session_id: status.session_id || '',
      client: status.client || ''
    });
  } catch (_) { /* intentional best-effort fallback */ }

  status.tasks = status.tasks || [];
  status.tasks.push(remediationTask);
  status.pending_executors = [fixTaskId];
}

function handleExploreCompletion(dispatch: AnyRec, status: WorkflowStatus, dispatchId: unknown): AnyRec {
  const exploreResult = ((status.dispatch_results as AnyRec)[dispatchId as string]) || dispatch.summary || '';
  status.findings = String(exploreResult);
  status.exploration_evidence = String(exploreResult);
  status.phase = 'plan';
  (status.history as AnyRec[]).push({ phase: 'explore', agent: dispatch.agent, dispatch_id: dispatchId });
  status.assigned_agent = 'kage';
  return { nextPhase: 'plan' };
}

function handleResearchCompletion(status: WorkflowStatus, dispatchId: unknown): AnyRec {
  status.phase = 'plan';
  status.research_completed = true;
  (status.history as AnyRec[]).push({ phase: 'research', agent: 'chunin', dispatch_id: dispatchId });
  status.assigned_agent = 'kage';
  return { nextPhase: 'plan' };
}

function handlePlanCompletion(completion: AnyRec, status: WorkflowStatus, context: AnyRec): AnyRec {
  const { resolvedTaskDir, sdlcManager } = context as { resolvedTaskDir: string; sdlcManager: SdlcManagerLike };
  const planContent = String((completion && completion.result) || '');
  status.plan = planContent;
  const planLower = planContent.toLowerCase();

  if (planLower.includes('needs_research:') && !status.research_completed) {
    status.phase = 'research';
    status.assigned_agent = 'chunin';
    status.research_completed = false;
    return { nextPhase: 'research' };
  }
  if (planLower.includes('needs_replan:') && !status.replanned) {
    status.phase = 'plan';
    status.assigned_agent = 'kage';
    status.replanned = true;
    return { nextPhase: 'plan' };
  }

  status.tasks = workflowParseTasks(planContent).map((task) => ({ ...task }));
  if (status.tasks.length === 0) {
    status.tasks = [{ id: 'task-1', agent: 'anbu', task: 'Execute the approved implementation plan.', status: 'pending', result: '', validation: [] }];
  }
  const rootTaskId = status.task_id || path.basename(resolvedTaskDir as string);

  try {
    for (const t of status.tasks) {
      sdlcManager.createTask({
        id: t.id as string,
        description: t.task as string,
        status: 'pending',
        project_path: resolvedTaskDir,
        session_id: status.session_id || '',
        client: status.client || ''
      });
    }
  } catch (err) { swallow(err, 'workflow_completion.handlePlanCompletion.createTasks'); }
  status.pending_executors = status.tasks.map((t) => t.id);
  status.completed_executors = [];

  if (!status.plan_approved) {
    status.hitl_gate = 'plan_approval';
    status.assigned_agent = 'sannin';
    try {
      sdlcManager.updateTask(rootTaskId, {
        status: 'pending_plan_approval',
        evidence: {
          todo_plan: planContent,
          tasks: status.tasks
        }
      });
    } catch (err) { swallow(err, 'workflow_completion.handlePlanCompletion.updateTask'); }
    saveWorkflowStatus(resolvedTaskDir as string, status);

    try {
      const notifier = require('../telegram/notifier') as typeof import('../telegram/notifier');
      notifier.sendInteractiveApproval({
        taskId: String(rootTaskId),
        gate: 'Gate 1 (Plan Approval)',
        title: `Action Plan for ${rootTaskId}`,
        planText: planContent,
        client: status.client || 'Konoha Agent'
      });
    } catch (err) { swallow(err, 'workflow_completion.handlePlanCompletion.notify'); }

    const projPath = typeof status.project_path === 'string' && status.project_path ? status.project_path : undefined;
    const clientOpts = (typeof status.client === 'string' && status.client) || projPath
      ? { ...(typeof status.client === 'string' && status.client ? { client: status.client } : {}), ...(projPath ? { projectPath: projPath } : {}) }
      : undefined;
    return {
      response: buildGate1Prompt(status, resolvedTaskDir as string, rootTaskId, planContent, clientOpts)
    };
  }

  status.phase = 'execute';
  return { nextPhase: 'execute' };
}

function handleExecuteCompletion(completion: AnyRec, dispatch: AnyRec, status: WorkflowStatus, context: AnyRec): AnyRec {
  const { sdlcManager, resolvedTaskDir } = context as { sdlcManager: SdlcManagerLike; resolvedTaskDir: string };
  const taskId = dispatch.task_id as string;
  const task = status.tasks ? status.tasks.find((t) => t.id === taskId) : null;

  // Worktree isolation: a member of an active parallel group is merged later,
  // at the barrier, so every sibling still branches from the group base. A
  // solo dispatch is merged as soon as it reports, and a failed merge blocks.
  const worktree = require('./worktree_isolation') as typeof import('./worktree_isolation');
  const workspace = worktree.findWorkspaceForDispatch(status as Record<string, any>, dispatch.id as string);
  const inActiveGroup = Boolean(task && task.parallel_group && status.active_parallel_group === task.parallel_group);
  let worktreeMerge: AnyRec | null = null;
  if (workspace && !inActiveGroup) {
    worktreeMerge = worktree.integrateDispatchWorktree({
      status: status as Record<string, any>,
      dispatchId: dispatch.id as string,
      message: `konoha: ${dispatch.agent} work for ${taskId || dispatch.id}`
    });
    if (task) {
      task.worktree_merge = { ok: worktreeMerge.ok, merged: Boolean(worktreeMerge.merged), reason: worktreeMerge.reason || null };
      if (worktreeMerge.ok && worktreeMerge.merged) task.worktree_merged = true;
    }
    if (!worktreeMerge.ok) {
      if (workspace.last_reason === 'syntax_gate_failed' && task) {
        task.retry_of_dispatch = dispatch.id;
        task.syntax_gate_failed = true;
      }
      saveWorkflowStatus(resolvedTaskDir as string, status);
      return {
        response: JSON.stringify({
          status: 'merge_blocked',
          phase: 'execute',
          reason: workspace.last_reason || worktreeMerge.reason,
          task_id: taskId,
          dispatch_id: dispatch.id,
          branch: workspace.branch,
          worktree_path: workspace.worktree_path,
          conflicting_paths: worktreeMerge.conflicting_paths || [],
          syntax_gate: worktreeMerge.syntax_gate || null,
          task_dir: resolvedTaskDir,
          message: 'Worktree merge-back was refused; the branch and worktree were preserved. Nothing was stashed, checked out or reset.'
        })
      };
    }
  }

  if (task) {
    if (task.status !== 'completed' && task.status !== 'unverified') {
      task.status = 'completed';
    }
    task.result = completion.result;
    task.completed_dispatch_id = dispatch.id;
    if (task.status === 'completed') {
      (status.completed_executors as unknown[]).push(taskId);
    }
    try {
      const existingTask = sdlcManager.getTask(taskId);
      const prevEv = existingTask?.evidence || {};
      sdlcManager.updateTask(taskId, {
        status: task.status as string,
        session_id: status.session_id || '',
        client: status.client || '',
        project_path: resolvedTaskDir,
        evidence: {
          ...prevEv,
          result: task.result,
          validation: task.validation,
          verified: task.verified
        }
      });
    } catch (_) { /* best effort */ }
  }
  return worktreeMerge ? { nextPhase: 'execute', worktree_merge: worktreeMerge } : { nextPhase: 'execute' };
}

function handleDocumentCompletion(status: WorkflowStatus, context: AnyRec, dispatchId: unknown): AnyRec {
  const { resolvedTaskDir } = context as { resolvedTaskDir: string };
  const { evaluateDeliverablesGate } = require('./doc_quality_gate') as typeof import('./doc_quality_gate');
  const docResult = (dispatchId && (status.dispatch_results as AnyRec)?.[dispatchId as string] as string) || '';
  const taskFiles: string[] = [];
  for (const t of (status.tasks || [])) {
    if (Array.isArray(t.files_created)) taskFiles.push(...(t.files_created as string[]));
    if (Array.isArray(t.files_modified)) taskFiles.push(...(t.files_modified as string[]));
  }
  const filesList = (Array.isArray(status.deliverables) && (status.deliverables as unknown[]).length > 0) ? status.deliverables : (taskFiles.length > 0 ? taskFiles : null);
  const gateResult = evaluateDeliverablesGate(resolvedTaskDir, status as GateWorkflowStatus, filesList as string[] | null, docResult as string);
  status.document_gate = gateResult;
  if (gateResult.passed) {
    status.phase = 'review';
    status.assigned_agent = 'kage';
    return { nextPhase: 'review' };
  }
  if (gateResult.gate_status === 'regenerate') {
    status.document_attempts = gateResult.attempts;
    status.phase = 'document';
    status.assigned_agent = 'tokubetsu-jonin';
    return { nextPhase: 'document' };
  }
  status.phase = 'document';
  status.status = 'failed';
  status.error = gateResult.error ?? undefined;
  (require('./worktree_cleanup') as typeof import('./worktree_cleanup')).cleanupWorkflowWorktrees({ status, taskDir: resolvedTaskDir });
  saveWorkflowStatus(resolvedTaskDir as string, status);
  return {
    response: JSON.stringify({
      status: 'failed',
      phase: 'document',
      error: gateResult.error,
      feedback: gateResult.feedback,
      task_dir: resolvedTaskDir,
      gate: gateResult
    })
  };
}

function resolveRemediationAgent(reason: unknown, status: WorkflowStatus): string {
  let agent = 'anbu';
  const executedAgents = Object.values(status.executed || {}).map((e) => e.agent).filter(Boolean);
  const taskAgents = (status.tasks || []).map((t) => t.agent).filter(Boolean);
  const isUi = /ui|css|frontend|style|tailwind|component|html|layout|vue|svelte|react|next|angular|design/i.test(String(reason));

  if (isUi && (executedAgents.includes('jonin') || taskAgents.includes('jonin'))) {
    agent = 'jonin';
  } else if (executedAgents.length > 0) {
    agent = String(executedAgents[executedAgents.length - 1]) || 'anbu';
  } else if (taskAgents.length > 0) {
    agent = String(taskAgents[0]);
  }
  return agent;
}

export function handleAdvisorRemediation(options: AnyRec): AnyRec {
  const { status, resolvedTaskDir, sdlcManager, reason } = options as {
    status: WorkflowStatus; resolvedTaskDir: string; sdlcManager: SdlcManagerLike; reason: unknown;
  };
  status.advisor_cycles = (status.advisor_cycles || 0) + 1;
  if (status.advisor_cycles > 7) {
    status.status = 'blocked';
    saveWorkflowStatus(resolvedTaskDir as string, status);
    return {
      response: JSON.stringify({
        status: 'blocked',
        phase: 'review',
        gate: 'advisor',
        cycles: status.advisor_cycles,
        advisor_cycles: status.advisor_cycles,
        task_dir: resolvedTaskDir,
        message: 'Advisor remediation limit exceeded (7 cycles). Manual developer intervention required.'
      })
    };
  }

  const fixTaskId = `advisor-fix-${status.advisor_cycles}`;
  const fixAgent = resolveRemediationAgent(reason, status);
  const fixTaskText = `Remediate advisor findings: ${reason}. Ensure all functional and architectural invariants pass cleanly.`;

  enqueueRemediationTask({
    status, resolvedTaskDir, sdlcManager, fixTaskId, fixTaskText, agent: fixAgent
  });

  status.phase = 'execute';
  status.assigned_agent = fixAgent;
  saveWorkflowStatus(resolvedTaskDir as string, status);
  const { workflowDispatch } = require('./workflow_dispatch') as typeof import('./workflow_dispatch');
  const disp = workflowDispatch(resolvedTaskDir, status as Parameters<typeof workflowDispatch>[1], 'execute', fixAgent, fixTaskId, fixTaskText);
  return {
    response: JSON.stringify({
      status: 'remediation',
      phase: 'execute',
      gate: 'advisor',
      agent: fixAgent,
      dispatch_id: (disp as AnyRec).id,
      task_id: fixTaskId,
      task: fixTaskText,
      task_dir: resolvedTaskDir,
      advisor_cycles: status.advisor_cycles,
      feedback: reason
    })
  };
}

export function handleSlopRemediation(options: AnyRec): AnyRec {
  const { status, resolvedTaskDir, sdlcManager, slopResult, reviewObj, reason } = options as {
    status: WorkflowStatus; resolvedTaskDir: string; sdlcManager: SdlcManagerLike;
    slopResult?: AnyRec | null; reviewObj?: AnyRec | null; reason?: string;
  };
  status.slop_cycles = (status.slop_cycles || 0) + 1;
  if (status.slop_cycles > 7) {
    status.status = 'blocked';
    saveWorkflowStatus(resolvedTaskDir, status);
    return {
      response: JSON.stringify({
        status: 'blocked', phase: 'review', gate: 'anti-slop', slop_cycles: status.slop_cycles, task_dir: resolvedTaskDir,
        message: `Delegation depth circuit breaker tripped (> 7 slop remediation cycles). Slop findings: ${reason}`,
        findings: reviewObj?.findings || []
      })
    };
  }

  const fixTaskId = `slop-fix-${status.slop_cycles}`;
  const slopFindings = slopResult && Array.isArray(slopResult.findings) ? (slopResult.findings as string[]) : [];
  const effectiveReason = reason || slopFindings.join('; ');
  const remediationAgent = resolveRemediationAgent(effectiveReason, status);
  const reviewFindings = reviewObj && Array.isArray(reviewObj.findings) ? reviewObj.findings : [effectiveReason];
  const fixTaskText = typeof sdlcManager.generateSlopFixTask === 'function'
    ? sdlcManager.generateSlopFixTask((status.slop_result || { findings: reviewFindings }) as { findings?: SlopFindingLike[] })
    : `Remediate anti-slop violations: ${effectiveReason}`;

  enqueueRemediationTask({ status, resolvedTaskDir, sdlcManager, fixTaskId, fixTaskText, agent: remediationAgent });
  status.phase = 'execute';
  status.assigned_agent = remediationAgent;
  saveWorkflowStatus(resolvedTaskDir, status);
  const { workflowDispatch } = require('./workflow_dispatch') as typeof import('./workflow_dispatch');
  const disp = workflowDispatch(resolvedTaskDir, status as Parameters<typeof workflowDispatch>[1], 'execute', remediationAgent, fixTaskId, fixTaskText);
  const agentUpper = remediationAgent.charAt(0).toUpperCase() + remediationAgent.slice(1);
  return {
    response: JSON.stringify({
      status: 'remediation', phase: 'execute', gate: 'anti-slop', agent: remediationAgent,
      dispatch_id: (disp as AnyRec).id, task_id: fixTaskId, task: fixTaskText, task_dir: resolvedTaskDir,
      slop_cycles: status.slop_cycles, slop_result: slopResult,
      message: `Dispatched remediation task to ${agentUpper} (cycle ${status.slop_cycles})`
    })
  };
}

function handleReviewCompletion(status: WorkflowStatus, context: AnyRec): AnyRec {
  const { resolvedTaskDir, sdlcManager } = context as { resolvedTaskDir: string; sdlcManager: SdlcManagerLike };
  const { workflowReviewApproved } = require('./workflow_dispatch') as typeof import('./workflow_dispatch');
  if (workflowReviewApproved(resolvedTaskDir, status as Parameters<typeof workflowReviewApproved>[1])) {
    status.phase = 'synthesize';
    status.assigned_agent = 'sannin';
    return { nextPhase: 'synthesize' };
  }

  const reviewObj = (status.review as AnyRec) || {};
  let reason = '';
  const isSlopFail = !(reviewObj.ai_slop_clean === true && reviewObj.ai_slop_findings === 0);
  const isAdvisorFail = (
    reviewObj.advisor_approved === false ||
    (reviewObj.advisor && (reviewObj.advisor as AnyRec).approved === false) ||
    status.advisor_approved === false ||
    (status.advisor_review && (status.advisor_review as AnyRec).approved === false)
  );

  if (isAdvisorFail) {
    const advisorFeedback = reviewObj.advisor_feedback ||
      (reviewObj.advisor && ((reviewObj.advisor as AnyRec).feedback || (reviewObj.advisor as AnyRec).reason || (reviewObj.advisor as AnyRec).findings)) ||
      status.advisor_feedback ||
      (status.advisor_review && ((status.advisor_review as AnyRec).feedback || (status.advisor_review as AnyRec).reason)) ||
      'Advisor review requested changes prior to delivery.';
    reason = typeof advisorFeedback === 'string' ? advisorFeedback : JSON.stringify(advisorFeedback);
  } else if (isSlopFail) {
    reason = 'Zero-AI-Slop gate failed or was not executed (ai_slop_findings must be 0 and ai_slop_clean must be true).';
  } else {
    reason = 'Kage review did not approve all completed tasks.';
  }

  status.review = { ...reviewObj, approved: false, reason, findings: reviewObj.findings || [] };

  if (isAdvisorFail && status.remediation_loop !== false) {
    return handleAdvisorRemediation({ status, resolvedTaskDir, sdlcManager, reason });
  }

  const slopFindingsCount = typeof reviewObj.ai_slop_findings === 'number'
    ? reviewObj.ai_slop_findings
    : (Array.isArray(reviewObj.findings) ? (reviewObj.findings as unknown[]).length : 0);

  if (isSlopFail && slopFindingsCount > 0 && status.remediation_loop !== false) {
    const slopReason = Array.isArray(reviewObj.findings) && (reviewObj.findings as unknown[]).length > 0 ? (reviewObj.findings as string[]).join('; ') : reason;
    return handleSlopRemediation({
      status, resolvedTaskDir, sdlcManager, reviewObj, reason: slopReason,
      slopResult: status.slop_result || { score: 70, findingsCount: slopFindingsCount, passed: false, findings: reviewObj.findings }
    });
  }

  saveWorkflowStatus(resolvedTaskDir as string, status);
  return {
    response: JSON.stringify({ status: 'blocked', phase: 'review', message: `Kage review must approve every completed task before delivery: ${reason}` })
  };
}

export function handleWorkflowCompletion(
  completion: AnyRec,
  phase: string,
  status: WorkflowStatus,
  env: unknown,
  sdlc: { sdlcConfig?: unknown; sdlcManager?: unknown } = {}
): AnyRec {
  const dispatch = (completion.dispatch || {}) as AnyRec;
  const dispatchId = dispatch.id;
  status.completed_dispatches = status.completed_dispatches || [];
  if (!status.completed_dispatches.includes(dispatchId)) {
    status.completed_dispatches.push(dispatchId);
  }
  status.dispatch_results = status.dispatch_results || {};
  status.dispatch_results[dispatchId as string] = completion.result;
  status.current_dispatch = null;

  const context = (env && typeof env === 'object') ? env as AnyRec : {
    resolvedTaskDir: env,
    sdlcConfig: sdlc.sdlcConfig,
    sdlcManager: sdlc.sdlcManager
  };

  switch (phase) {
    case 'explore':
      return handleExploreCompletion(dispatch, status, dispatchId);
    case 'research':
      return handleResearchCompletion(status, dispatchId);
    case 'plan':
      return handlePlanCompletion(completion, status, context);
    case 'execute':
      return handleExecuteCompletion(completion, dispatch, status, context);
    case 'document':
      return handleDocumentCompletion(status, context, dispatchId);
    case 'review':
      return handleReviewCompletion(status, context);
    default:
      return { nextPhase: phase };
  }
}

function handleDeliverySignoffOrFinish(options: AnyRec): AnyRec {
  const { status, resolvedTaskDir, _sdlcConfig, sdlcManager, rootId, confidenceVal, reportPath } = options as {
    status: WorkflowStatus; resolvedTaskDir: string; _sdlcConfig?: unknown; sdlcManager: SdlcManagerLike;
    rootId: string; confidenceVal: number; reportPath: string;
  };
  const rootTaskRecord = sdlcManager.getTask(rootId);
  const rootEvidence = (rootTaskRecord?.evidence && typeof rootTaskRecord.evidence === 'object')
    ? (rootTaskRecord.evidence as Record<string, unknown>) : null;
  const isSignedOffInDb = Boolean(rootTaskRecord && rootTaskRecord.status === 'completed' && rootEvidence && rootEvidence.gate2_verdict === 'signed_off');

  if (!status.human_signed_off && !isSignedOffInDb) {
    status.hitl_gate = 'pending_human_signoff';
    status.phase = 'synthesize';
    status.assigned_agent = 'sannin';
    status.report = reportPath;
    status.confidence = confidenceVal;
    try {
      sdlcManager.updateTask(rootId, { status: 'pending_human_signoff', evidence: { confidence: confidenceVal, report_path: reportPath } });
    } catch (err) { swallow(err, 'workflow_completion.handleDeliverySignoff.updateTask'); }
    saveWorkflowStatus(resolvedTaskDir as string, status);

    try {
      const notifier = require('../telegram/notifier') as typeof import('../telegram/notifier');
      notifier.sendInteractiveApproval({
        taskId: rootId,
        gate: 'Gate 2 (Delivery Sign-Off)',
        title: `Delivery Sign-Off (${confidenceVal}% Confidence)`,
        planText: `Kage Review Gate approved with ${confidenceVal}% confidence.\nFinal report: ${path.basename(reportPath as string)}\nAwaiting human delivery sign-off.`,
        client: status.client || 'Konoha Agent'
      });
    } catch (err) { swallow(err, 'workflow_completion.handleDeliverySignoff.notify'); }

    const gate2Opts = {
      confidence: confidenceVal,
      report: reportPath,
      ...(typeof status.client === 'string' && status.client ? { client: status.client } : {})
    };
    return { response: buildGate2Prompt(status, resolvedTaskDir as string, rootId, gate2Opts) };
  }

  status.hitl_gate = null;
  status.phase = 'done';
  status.report = reportPath;
  status.confidence = confidenceVal;
  cleanupTransientScratchFiles(resolvedTaskDir, status);

  const uniqueFiles = extractModifiedFiles(status.tasks as import('./workflow_completion_helpers').WorkflowTaskLike[]);
  const taskSummaryText = formatTaskSummary(status.tasks as import('./workflow_completion_helpers').WorkflowTaskLike[]);
  sendTelegramCompletion({ rootId, confidenceVal, uniqueFiles, taskSummaryText });

  try {
    sdlcManager.updateTask(rootId, {
      status: 'completed',
      evidence: { confidence: confidenceVal, report_path: reportPath, files_modified: uniqueFiles }
    });
  } catch (err) { swallow(err, 'workflow_completion.handleDeliverySignoff.completeTask'); }

  saveWorkflowStatus(resolvedTaskDir as string, status);
  return {
    response: JSON.stringify({
      status: 'completed',
      phase: 'done',
      task_id: rootId,
      task_dir: resolvedTaskDir,
      final_report_path: reportPath,
      confidence: confidenceVal
    })
  };
}

/** Options required to synthesize completed task results. */
export interface WorkflowSynthesisOptions {
  status: WorkflowStatus;
  resolvedTaskDir: string;
  sdlcConfig: unknown;
  sdlcManager: SdlcManagerLike;
  prompt: unknown;
  akatsukiGateData?: unknown;
}

export function handleWorkflowSynthesis(options: WorkflowSynthesisOptions): AnyRec {
  const { status, resolvedTaskDir, sdlcConfig, sdlcManager, prompt, akatsukiGateData } = options;
  let tasks: WorkflowTask[] = status.tasks || [];
  if (tasks.length === 0 && status.executed) {
    tasks = Object.entries(status.executed).map(([k, v]) => ({
      id: k,
      agent: (v && v.agent) || k,
      task: (v && v.task) || '',
      status: 'completed',
      result: (v && typeof v === 'object') ? (v.result || '') : String(v || '')
    }));
    status.tasks = tasks;
  }
  const evalOutcome = evaluateTaskEvidence(tasks as import('./workflow_completion_helpers').WorkflowTaskLike[]);
  if (!evalOutcome.ok) return evalOutcome;

  const { totalTasks, verifiedCount, evidencePct, validationEntries } = evalOutcome;
  const slopResult = status.slop_result;
  const reviewData = (status.review as AnyRec) || {};

  const { aiSlopOk, aiSlopConf, aiSlopEval } = checkAiSlopGate({ slopResult, reviewData, status: status as import('./workflow_completion_helpers').CompletionStatusLike });
  const { securityVerified, rollbackVerified, reviewFindings, socketOk } = checkSecurityReview({
    reviewData
  });

  const akatsukiGateResult = akatsukiGateData || status.akatsuki_gate || (reviewData.akatsuki_gate || null);
  const akatsukiOk = akatsukiGateResult
    ? ((akatsukiGateResult as AnyRec).passed !== false && (akatsukiGateResult as AnyRec).decision !== 'failed' && (akatsukiGateResult as AnyRec).decision !== 'blocked' && ((akatsukiGateResult as AnyRec).critical_count || 0) === 0 && ((akatsukiGateResult as AnyRec).high_count || 0) === 0)
    : true;

  const confidenceVal = calculateMechanicalConfidence({
    aiSlopOk, socketOk, akatsukiOk, evidencePct, securityVerified, rollbackVerified, reviewFindings, reviewData
  });

  const socketRow = reviewData.socket_reviewed !== undefined
    ? `| **Socket Security Gate** | Clean from High & Medium (exclude Low) | 0 High, 0 Medium | **${socketOk ? 100 : 0}%** | ${socketOk ? 'Passed' : 'Needs Attention'} |\n`
    : '';
  const akatsukiRow = `| **Akatsuki Security Final Gate** | 0 Critical, 0 High findings | ${akatsukiGateResult ? ((akatsukiGateResult as AnyRec).decision || (akatsukiOk ? 'passed' : 'blocked')) : 'verified clean'} | **${akatsukiOk ? 100 : 0}%** | ${akatsukiOk ? 'Passed' : 'Needs Attention'} |\n`;

  const reviewGateBlock = buildReviewGateBlock({
    confidenceVal, aiSlopEval, aiSlopConf, aiSlopOk, socketRow, akatsukiRow, totalTasks, verifiedCount, validationEntries, evidencePct, reviewFindings, securityVerified, rollbackVerified
  });

  const reportPath = writeFinalReport({ resolvedTaskDir, reviewGateBlock, prompt: String(prompt ?? ''), tasks: status.tasks as import('./workflow_completion_helpers').WorkflowTaskLike[], status: status as import('./workflow_completion_helpers').CompletionStatusLike });
  const rootId = status.task_id || path.basename(resolvedTaskDir as string) || process.env.KONOHA_TASK_ID || '';

  return handleDeliverySignoffOrFinish({
    status, resolvedTaskDir, _sdlcConfig: sdlcConfig, sdlcManager, rootId, confidenceVal, reportPath
  });
}

module.exports = {
  handleWorkflowCompletion,
  handleWorkflowSynthesis,
  handleAdvisorRemediation,
  handleSlopRemediation
};
