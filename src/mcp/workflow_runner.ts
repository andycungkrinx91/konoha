'use strict';

import fs = require('node:fs');
import path = require('node:path');
import contextBudget = require('@konoha/kernel');
import workflowCommon = require('./workflow_common');
import workflowDispatchMod = require('./workflow_dispatch');
import workflowCompletionMod = require('./workflow_completion');
import workflowGatesMod = require('./workflow_gates');
import skillsMod = require('./skills');
import worktree = require('./worktree_isolation');
import { swallow } from '@konoha/kernel';

const { getResolvedTaskDir, loadWorkflowStatus, saveWorkflowStatus, cleanupTransientScratchFiles } = workflowCommon;
const { workflowDispatch, workflowDispatchCompleted, workflowReviewApproved } = workflowDispatchMod;
const { handleWorkflowCompletion, handleWorkflowSynthesis } = workflowCompletionMod;
const { parseGateChoice, applyGate1Choice, applyGate2Choice } = workflowGatesMod;
const { logToolCall } = skillsMod;

type WorkflowDispatchRecord = workflowDispatchMod.WorkflowDispatchRecord;
type WorkflowStatusLike = workflowDispatchMod.WorkflowStatusLike;
type WorkflowTaskLike = workflowDispatchMod.WorkflowTaskLike;
type GateStatus = workflowGatesMod.GateStatus;
type GateSdlcManager = workflowGatesMod.GateSdlcManager;

export interface RunnerTask extends WorkflowTaskLike {
  id: string;
  agent: string;
  task: string;
  status: string;
  parallel_group?: string | null;
  dispatch_id?: string;
  retry_of_dispatch?: string;
  worktree_merged?: boolean;
  [key: string]: unknown;
}

export interface RunnerStatus extends GateStatus, WorkflowStatusLike {
  schema_version?: number;
  created_at?: string;
  updated_at?: string;
  client?: string;
  invocation_mode?: string;
  direct_subagent?: string;
  plan_approved?: boolean;
  human_signed_off?: boolean;
  completed_dispatches?: string[];
  dispatch_results?: Record<string, unknown>;
  tasks?: RunnerTask[];
  pending_executors?: string[];
  completed_executors?: string[];
  active_dispatches?: Array<WorkflowDispatchRecord & Record<string, unknown>>;
  current_dispatch?: (WorkflowDispatchRecord & Record<string, unknown>) | null;
  active_parallel_group?: string | null;
  active_parallel_group_order?: string[] | null;
  last_group_merge?: unknown;
  worktree_isolations?: Record<string, { status?: string }>;
  skip_akatsuki_blue_mode?: boolean;
  akatsuki_gate?: Record<string, unknown> | null;
  slop_cycles?: number;
  document_gate?: { passed?: boolean; feedback?: string } | null;
  document_attempts?: number;
  executed?: Record<string, Record<string, unknown>>;
  review?: Record<string, unknown> | null;
}

export interface WorkflowRunOptions {
  project_path?: string;
  session_id?: string;
  prompt?: string;
  task?: string;
  choice?: unknown;
  gate_action?: unknown;
  refinement?: unknown;
  feedback?: unknown;
  akatsuki_gate?: unknown;
  [key: string]: unknown;
}

type SdlcManagerMod = typeof import('../workflow/kage-reviewer/sdlc_manager');
type ClientDetectionMod = typeof import('./client_detection');
type RuntimeStateMod = typeof import('@konoha/kernel');
type WorkflowSanninMod = typeof import('./workflow_sannin');
type AkatsukiWorkflowsMod = typeof import('../workflow/akatsuki/workflows');

const SKILL_RETRIEVAL_DIRECTIVE = 'Retrieve skills via SQLite FTS5/RAG: Call konoha.find_skill("<keywords>") and konoha.use_skills(["<skill>"]) or konoha.get_skill("<name>"). Never read raw markdown files directly.';

function _initWorkflowStatus(status: RunnerStatus): void {
  status.schema_version = status.schema_version || 2;
  status.created_at = status.created_at || new Date().toISOString();
  status.updated_at = new Date().toISOString();
  status.history = status.history || [];
  status.completed_dispatches = status.completed_dispatches || [];
  status.dispatch_results = status.dispatch_results || {};
  status.tasks = status.tasks || [];
  status.pending_executors = status.pending_executors || [];
  status.completed_executors = status.completed_executors || [];

  const cd = require('./client_detection') as ClientDetectionMod;
  status.session_id = status.session_id || cd.getActiveSessionId() || undefined;
  status.client = status.client || cd.detectActiveClient() || '';
}

function _checkPlanApproval(
  status: RunnerStatus,
  resolvedTaskDir: string,
  _sdlcConfig: unknown,
  sdlcManager: SdlcManagerMod
): string | null {
  const rootTaskId = status.task_id || path.basename(resolvedTaskDir);
  const rootTaskRecord = sdlcManager.getTask(rootTaskId);
  const rootEvidence = (rootTaskRecord && rootTaskRecord.evidence && typeof rootTaskRecord.evidence === 'object')
    ? rootTaskRecord.evidence as Record<string, unknown>
    : null;
  // `recordSanninTaskStatusAndFlow` initializes Sannin tasks with status='in_progress'
  // before Gate 1 is answered; require explicit Gate 1 approval or completed status.
  const isApprovedInDb = Boolean(rootTaskRecord && (
    rootTaskRecord.status === 'completed' ||
    (rootEvidence && rootEvidence.gate1_verdict === 'approved')
  ));

  if (status.plan_approved || isApprovedInDb) {
    status.plan_approved = true;
    status.hitl_gate = null;
    status.phase = 'execute';
    try { sdlcManager.updateTask(rootTaskId, { status: 'in_progress' }); } catch (err) { swallow(err, 'workflow_runner.checkPlanApproval.updateTask'); }
    saveWorkflowStatus(resolvedTaskDir, status);
    return null;
  }

  const effProjectPath = typeof status.project_path === 'string' && status.project_path ? status.project_path : '';
  const { ensureCompiledGate1Plan } = require('./gate1_plan_compiler') as typeof import('./gate1_plan_compiler');
  const prevPlan = status.plan;
  const prevTaskCount = Array.isArray(status.tasks) ? status.tasks.length : 0;
  const compiledPlan = ensureCompiledGate1Plan(status as Record<string, unknown>, resolvedTaskDir, effProjectPath);
  if (compiledPlan || status.plan !== prevPlan || (Array.isArray(status.tasks) ? status.tasks.length : 0) !== prevTaskCount) {
    saveWorkflowStatus(resolvedTaskDir, status);
  }
  const clientOpt = (typeof status.client === 'string' && status.client) || effProjectPath
    ? {
      ...(typeof status.client === 'string' && status.client ? { client: status.client } : {}),
      ...(effProjectPath ? { projectPath: effProjectPath } : {})
    }
    : undefined;
  const res = workflowGatesMod.buildGate1Prompt(status, resolvedTaskDir, rootTaskId, undefined, clientOpt);
  logToolCall('sannin', `task_dir=${resolvedTaskDir}`, res, 'sannin');
  return res;
}

function _checkDeliverySignoff(
  status: RunnerStatus,
  resolvedTaskDir: string,
  _sdlcConfig: unknown,
  sdlcManager: SdlcManagerMod
): string {
  const rootId = status.task_id || path.basename(resolvedTaskDir) || process.env.KONOHA_TASK_ID || '';
  const rootTaskRecord = sdlcManager.getTask(rootId);
  const rootEvidence = (rootTaskRecord && rootTaskRecord.evidence && typeof rootTaskRecord.evidence === 'object')
    ? rootTaskRecord.evidence as Record<string, unknown>
    : null;
  const isSignedOffInDb = Boolean(rootTaskRecord && rootTaskRecord.status === 'completed' && rootEvidence && rootEvidence.gate2_verdict === 'signed_off');

  if (status.human_signed_off || isSignedOffInDb) {
    status.human_signed_off = true;
    status.hitl_gate = null;
    status.phase = 'done';
    try { sdlcManager.updateTask(rootId, { status: 'completed' }); } catch (err) { swallow(err, 'workflow_runner.checkDeliverySignoff.updateTask'); }
    cleanupTransientScratchFiles(resolvedTaskDir, status);
    saveWorkflowStatus(resolvedTaskDir, status);
    const res = JSON.stringify({ status: 'completed', phase: 'done', task_id: rootId, task_dir: resolvedTaskDir });
    logToolCall('sannin', `task_dir=${resolvedTaskDir}`, res, 'sannin');
    return res;
  }

  const res = workflowGatesMod.buildGate2Prompt(status, resolvedTaskDir, rootId, {
    confidence: status.confidence || 100,
    report: status.report,
    ...(typeof status.client === 'string' && status.client ? { client: status.client } : {})
  });
  logToolCall('sannin', `task_dir=${resolvedTaskDir}`, res, 'sannin');
  return res;
}

function _dispatchPlanPhase(status: RunnerStatus, resolvedTaskDir: string): string {
  const dispatch = workflowDispatch(resolvedTaskDir, status, 'plan', 'kage');
  let findingsRaw = status.findings || status.exploration_evidence || 'No findings available.';
  if (status.plan_refinement) {
    findingsRaw += `\n\n### Plan Refinement Feedback\n${status.plan_refinement}`;
  }
  const findingsSummary = contextBudget.slicePreservingHeadMiddleTail(findingsRaw, 500, { markerLabel: 'findings-anchor' });
  status.assigned_agent = 'kage';
  saveWorkflowStatus(resolvedTaskDir, status);
  return JSON.stringify({ status: 'ready', phase: 'plan', agent: 'kage', dispatch_id: dispatch.id, task_dir: resolvedTaskDir, findings: findingsSummary, skill_directive: SKILL_RETRIEVAL_DIRECTIVE });
}

function _isolationInputs(status: RunnerStatus, resolvedTaskDir: string) {
  const projectPath = status.project_path || resolvedTaskDir;
  return { projectPath, state: worktree.getIsolationState(projectPath) };
}

/**
 * Attach the worktree instruction channel to an execute dispatch payload.
 */
function _applyWorktreePayload(
  target: Record<string, unknown>,
  workspace: { worktree_path?: string; branch?: string; base_sha?: string } | null | undefined,
  fallbackReason?: string | null
): Record<string, unknown> {
  if (workspace) {
    target.worktree_path = workspace.worktree_path;
    target.branch = workspace.branch;
    target.base_sha = workspace.base_sha;
    target.worktree_isolated = true;
    const directive = worktree.buildWorktreeDirective(workspace);
    target.worktree_directive = directive;
    target.constraints = [target.constraints, directive].filter(Boolean).join('\n\n');
  } else {
    target.worktree_isolated = false;
    target.worktree_fallback_reason = fallbackReason || 'unknown';
    if (target.constraints) target.constraints = String(target.constraints) + `\n\n${worktree.buildFallbackDirective(String(target.worktree_fallback_reason))}`;
  }
  return target;
}

function _dispatchParallelGroup(
  groupTasks: RunnerTask[],
  groupName: string,
  status: RunnerStatus,
  resolvedTaskDir: string
): string {
  status.active_dispatches = status.active_dispatches || [];
  const { state } = _isolationInputs(status, resolvedTaskDir);
  const groupBase = state.enabled && state.repo_root ? worktree.captureBaseSha(state.repo_root) : null;
  const dispatches: Array<Record<string, unknown>> = [];
  const members: Array<{ dispatch: WorkflowDispatchRecord; agent: string; taskId: string }> = [];
  for (const t of groupTasks) {
    const d = workflowDispatch(resolvedTaskDir, status, 'execute', t.agent, t.id, t.task);
    t.dispatch_id = d.id;
    if (!status.active_dispatches.some((ad) => ad.id === d.id)) {
      status.active_dispatches.push(d);
    }
    dispatches.push({
      status: 'ready',
      phase: 'execute',
      agent: t.agent,
      task_id: t.id,
      task: t.task,
      parallel_group: groupName,
      dispatch_id: d.id,
      task_dir: resolvedTaskDir,
      skill_directive: SKILL_RETRIEVAL_DIRECTIVE
    });
    members.push({ dispatch: d, agent: t.agent, taskId: t.id });
  }
  status.active_parallel_group = groupName;
  status.active_parallel_group_order = groupTasks.map((t) => t.id);
  status.pending_executors = groupTasks.map((t) => t.id);
  status.assigned_agent = groupTasks[0].agent;

  const prepared = worktree.prepareDispatchesWorktrees({
    status,
    repoRoot: state.enabled ? state.repo_root : null,
    groupBaseSha: groupBase,
    items: members
  });
  prepared.forEach((p: { workspace?: { worktree_path?: string; branch?: string; base_sha?: string } | null; reason?: string | null }, idx: number) => {
    _applyWorktreePayload(dispatches[idx], p.workspace, p.reason);
  });

  saveWorkflowStatus(resolvedTaskDir, status);
  return JSON.stringify(dispatches);
}

function _dispatchExecutePhase(status: RunnerStatus, resolvedTaskDir: string): string | null {
  const tasks = status.tasks || [];
  const nextTask = tasks.find((t) => t.status !== 'completed');
  const isDirectSubagent = status.invocation_mode === 'direct_subagent';
  if (!nextTask && !status.active_parallel_group) {
    status.phase = (isDirectSubagent || (status.slop_cycles && status.slop_cycles > 0)) ? 'review' : 'document';
    status.assigned_agent = (status.phase === 'review') ? 'kage' : 'tokubetsu-jonin';
    status.current_dispatch = null;
    status.active_dispatches = [];
    saveWorkflowStatus(resolvedTaskDir, status);
    return null;
  }

  if (status.active_parallel_group) {
    const groupTasks = tasks.filter((t) => t.parallel_group === status.active_parallel_group);
    const allDone = groupTasks.every((t) =>
      t.status === 'completed' &&
      Boolean(t.dispatch_id && (status.completed_dispatches || []).includes(t.dispatch_id))
    );
    if (!allDone) {
      const pendingMembers = groupTasks.filter((t) => t.status !== 'completed').map((t) => t.id);
      return JSON.stringify({
        status: 'in_progress',
        phase: 'execute',
        parallel_group: status.active_parallel_group,
        pending_executors: pendingMembers,
        message: `Waiting for parallel group "${status.active_parallel_group}" barrier (${pendingMembers.length} remaining).`
      });
    }
    const mergeBack = worktree.mergeBackParallelGroup({ status, groupName: status.active_parallel_group });
    saveWorkflowStatus(resolvedTaskDir, status);
    if (!mergeBack.ok) {
      return JSON.stringify({
        status: 'merge_blocked',
        phase: 'execute',
        parallel_group: status.active_parallel_group,
        reason: mergeBack.reason,
        failures: mergeBack.failed.map((f) => ({ task_id: f.task_id, reason: f.reason, blocked_by: f.blocked_by, conflicting_paths: f.conflicting_paths })),
        results: mergeBack.results.map((r) => ({ task_id: r.task_id, ok: r.ok, merged: r.merged, reason: r.reason })),
        task_dir: resolvedTaskDir
      });
    }
    groupTasks.forEach((t) => { t.worktree_merged = true; });
    status.active_parallel_group = null;
    status.active_parallel_group_order = null;
    status.last_group_merge = { group: mergeBack.group, results: mergeBack.results.map((r) => ({ task_id: r.task_id, merged: r.merged, reason: r.reason })) };
    if (!nextTask) {
      status.phase = (status.slop_cycles && status.slop_cycles > 0) ? 'review' : 'document';
      status.assigned_agent = (status.phase === 'review') ? 'kage' : 'tokubetsu-jonin';
      status.current_dispatch = null;
      status.active_dispatches = [];
      saveWorkflowStatus(resolvedTaskDir, status);
      return null;
    }
  }

  const nextIdx = tasks.findIndex((t) => t.status !== 'completed');
  if (nextIdx === -1) {
    status.phase = (isDirectSubagent || (status.slop_cycles && status.slop_cycles > 0)) ? 'review' : 'document';
    status.assigned_agent = (status.phase === 'review') ? 'kage' : 'tokubetsu-jonin';
    status.current_dispatch = null;
    status.active_dispatches = [];
    saveWorkflowStatus(resolvedTaskDir, status);
    return null;
  }

  const firstTask = tasks[nextIdx];
  if (firstTask.parallel_group) {
    const groupName = firstTask.parallel_group;
    const groupTasks: RunnerTask[] = [];
    for (let i = nextIdx; i < tasks.length && groupTasks.length < 8; i++) {
      const t = tasks[i];
      if (t.parallel_group !== groupName || t.status === 'completed') break;
      groupTasks.push(t);
    }
    if (groupTasks.length >= 2) {
      return _dispatchParallelGroup(groupTasks, groupName, status, resolvedTaskDir);
    }
  }
  const dispatch = workflowDispatch(resolvedTaskDir, status, 'execute', firstTask.agent, firstTask.id, firstTask.task);
  firstTask.dispatch_id = dispatch.id;
  status.assigned_agent = firstTask.agent;
  status.pending_executors = [firstTask.id];

  const prevDispatch = status.current_dispatch && status.current_dispatch.id !== dispatch.id ? status.current_dispatch.id : null;
  if (firstTask.retry_of_dispatch) {
    worktree.resetDispatchWorkspace(status, firstTask.retry_of_dispatch);
  } else if (prevDispatch) {
    const prevRec = status.worktree_isolations && status.worktree_isolations[prevDispatch];
    if (prevRec && prevRec.status === 'failed') worktree.resetDispatchWorkspace(status, prevDispatch);
  }

  const { state } = _isolationInputs(status, resolvedTaskDir);
  const groupBase = state.enabled && state.repo_root ? worktree.captureBaseSha(state.repo_root) : null;
  const [prepared] = worktree.prepareDispatchesWorktrees({
    status,
    repoRoot: state.enabled ? state.repo_root : null,
    groupBaseSha: groupBase,
    items: [{ dispatch, agent: firstTask.agent, taskId: firstTask.id }]
  }) as Array<{ workspace?: { worktree_path?: string; branch?: string; base_sha?: string } | null; reason?: string | null }>;

  saveWorkflowStatus(resolvedTaskDir, status);
  const payload: Record<string, unknown> = {
    status: 'ready',
    phase: 'execute',
    agent: firstTask.agent,
    task_id: firstTask.id,
    task: firstTask.task,
    brief: status.brief || null,
    dispatch_id: dispatch.id,
    task_dir: resolvedTaskDir,
    skill_directive: SKILL_RETRIEVAL_DIRECTIVE
  };
  return JSON.stringify(_applyWorktreePayload(payload, prepared.workspace, prepared.reason));
}

function _dispatchDocumentPhase(status: RunnerStatus, resolvedTaskDir: string): string {
  const isRegen = Boolean(status.document_gate && !status.document_gate.passed);
  const attempt = (status.document_attempts || 0) + 1;
  const taskTitle = isRegen
    ? `## TASK: REGENERATE DELIVERABLE (< 3.0% AI DETECTION QUALITY GATE FAILED)\n\nPrevious attempt failed the strict < 3.0% threshold.\n\n${status.document_gate?.feedback || ''}\n\n`
    : '## TASK\n\nDocument the completed work and validation evidence and return it via report_from_agent summary with files_created/files_modified/validation fields.\n';

  const fontDirectives = (
    '\n### Mandatory Tokubetsu-Jonin Document Engineering Directives:\n' +
    '- Official Native Tools: Use document_create (DOCX/PDF), spreadsheet_create (XLSX), presentation_create (PPTX), diagram_create (SVG), animation_export (WebP) in src/workflow/tokubetsu-scribe/document_engine.js.\n' +
    '- Skill Retrieval via FTS5/RAG: Query konoha.find_skill("<keywords>") and konoha.get_skill("<name>"). Never read raw markdown files directly.\n' +
    '- Cover / Main Titles: Inter Display / Inter Bold (32pt, high impact, -0.02em letter spacing)\n' +
    '- Headings (H1–H3, Table Headers): Inter SemiBold / Bold\n' +
    '- Content / Body: Inter Regular (~10.5–11 pt for A4, line spacing 1.5–1.6)\n' +
    '- Footer / Metadata: Inter Regular / Medium (8–9 pt, neutral slate #64748B)\n' +
    '- Technical / Code Snippets: JetBrains Mono (9–9.5 pt, neutral tint #F8FAFC)\n' +
    '\n### Reference Cover Design Directives (assets/cover-reference.jpg):\n' +
    '- Canvas: Pure white / soft pearl (#FFFFFF / #F8FAFC), 0 dark fills\n' +
    '- Chromatic Mesh Gradient: Multi-stop soft transitions (lavender #DBCCD0 -> periwinkle #C2C0D6 -> blue-slate #AAC2D8 -> turquoise #B0D5D8 -> mint #C5D7C2)\n' +
    '- Konoha Brand Accents: Hokage Purple #8A4FD0, Electric Violet #7C5CE0, Orange #F08A24, Red #E8453C\n' +
    '- Clear, varied prose with no formulaic clichés (heuristic penalty < 3.0, flagged paragraph ratio < 3.0%; not proof of authorship).\n'
  );

  const dispatch = workflowDispatch(resolvedTaskDir, status, 'document', 'tokubetsu-jonin');
  status.assigned_agent = 'tokubetsu-jonin';
  saveWorkflowStatus(resolvedTaskDir, status);
  return JSON.stringify({
    status: isRegen ? 'regenerate' : 'ready',
    phase: 'document',
    agent: 'tokubetsu-jonin',
    attempt,
    dispatch_id: dispatch.id,
    task_dir: resolvedTaskDir,
    task: taskTitle + fontDirectives,
    skill_directive: SKILL_RETRIEVAL_DIRECTIVE
  });
}

function _dispatchReviewPhase(status: RunnerStatus, resolvedTaskDir: string): string {
  if (!status.skip_akatsuki_blue_mode && !status.akatsuki_gate) {
    try {
      const { runAkatsukiFinalGate } = require('../workflow/akatsuki/workflows') as AkatsukiWorkflowsMod;
      runAkatsukiFinalGate(status.project_path || process.cwd(), status, {
        taskDir: resolvedTaskDir,
        skip_if_not_applicable: false
      });
    } catch (_) { /* best-effort Blue Mode pre-gate */ }
  }
  const isSlopRegen = Boolean(status.slop_cycles && status.slop_cycles > 0);
  const dispatch = workflowDispatch(resolvedTaskDir, status, 'review', 'kage');
  status.assigned_agent = 'kage';
  saveWorkflowStatus(resolvedTaskDir, status);
  return JSON.stringify({
    status: isSlopRegen ? 're-review' : 'ready',
    phase: 'review',
    agent: 'kage',
    cycle: status.slop_cycles || 0,
    dispatch_id: dispatch.id,
    task_dir: resolvedTaskDir,
    task: 'Verify every task in status.json is completed, required files exist, validation evidence has no errors or warnings, security/rollback checks are documented. Verify Akatsuki Security Final Gate pass (akatsuki_reviewed: true in kage_review.json or akatsuki_review.json with 0 critical/high findings). Run the TWO-STEP Zero-AI-Slop review: Step 1 aislop_scan (scanner), Step 2 call konoha.anti_slop tool (final verify zero slop across all changes & enforce antislop skill Delivery Gate) — TARGET 100%: zero findings of any severity (ai_slop_findings: 0) and ai_slop_clean: true.',
    skill_directive: SKILL_RETRIEVAL_DIRECTIVE
  });
}

function _processCompletion(
  resolvedTaskDir: string,
  status: RunnerStatus,
  phase: string,
  sdlcConfig: unknown,
  sdlcManager: SdlcManagerMod
): { response?: string; phase: string } {
  let latestResponse: string | null = null;
  let currentPhase = phase;
  let comp = workflowDispatchCompleted(resolvedTaskDir, status) as { dispatch?: { phase?: string }; [key: string]: unknown } | null;
  while (comp && comp.dispatch && comp.dispatch.phase === currentPhase) {
    const outcome = handleWorkflowCompletion(comp, currentPhase, status, resolvedTaskDir, { sdlcConfig, sdlcManager }) as { response?: string; nextPhase?: string };
    if (outcome.response) latestResponse = outcome.response;
    currentPhase = outcome.nextPhase || currentPhase;
    comp = workflowDispatchCompleted(resolvedTaskDir, status) as { dispatch?: { phase?: string }; [key: string]: unknown } | null;
  }
  if (latestResponse) return { response: latestResponse, phase: currentPhase };
  saveWorkflowStatus(resolvedTaskDir, status);
  return { phase: currentPhase };
}

function _handleGateOptions(
  options: WorkflowRunOptions,
  status: RunnerStatus,
  phase: string,
  resolvedTaskDir: string,
  sdlcManager: GateSdlcManager
): { response?: string; phase: string } {
  if (!options || (options.choice === undefined && !options.gate_action && !options.refinement && !options.feedback)) {
    return { phase };
  }
  const choiceObj = parseGateChoice(options.choice ?? options.gate_action, options.refinement ?? options.feedback);
  if (!choiceObj) return { phase };

  const isGate1 = (status.hitl_gate === 'Gate 1 (Plan Approval)' || status.hitl_gate === 'plan_approval' || status.hitl_gate === 'pending_plan_approval' || phase === 'plan_approval' || phase === 'plan') && !status.plan_approved;
  const isGate2 = (status.hitl_gate === 'Gate 2 (Delivery Sign-Off)' || status.hitl_gate === 'delivery_signoff' || status.hitl_gate === 'pending_human_signoff' || phase === 'delivery_signoff' || phase === 'synthesize' || phase === 'review') && !status.human_signed_off;

  if (isGate1) {
    const g1Outcome = applyGate1Choice(choiceObj, status, resolvedTaskDir, sdlcManager);
    if (g1Outcome.ok && g1Outcome.nextPhase) return { phase: g1Outcome.nextPhase };
  } else if (isGate2) {
    const g2Outcome = applyGate2Choice(choiceObj, status, resolvedTaskDir, sdlcManager);
    if (g2Outcome.ok) {
      if (g2Outcome.nextPhase === 'done') {
        const finalRep = status.report || '';
        return {
          response: JSON.stringify({ status: 'completed', phase: 'done', final_report_path: finalRep, task_dir: resolvedTaskDir }),
          phase: 'done'
        };
      }
      if (g2Outcome.nextPhase) return { phase: g2Outcome.nextPhase };
    }
  }
  return { phase };
}

function runMcpWorkflow(taskDir: string | null = null, options: WorkflowRunOptions = {}): string {
  const cd = require('./client_detection') as ClientDetectionMod;
  const { getWorkspaceRoot } = require('@konoha/kernel') as RuntimeStateMod;
  const projPath = options.project_path || getWorkspaceRoot() || process.cwd();
  const sessionId = options.session_id || cd.getActiveSessionId(projPath);
  const resolvedTaskDir = getResolvedTaskDir(taskDir, projPath, sessionId);
  fs.mkdirSync(resolvedTaskDir, { recursive: true });
  const status = loadWorkflowStatus(resolvedTaskDir) as RunnerStatus;
  _initWorkflowStatus(status);

  const sdlcManager = require('../workflow/kage-reviewer/sdlc_manager') as SdlcManagerMod;
  const resolvedProjPath = status.project_path || projPath;
  const sdlcConfig = sdlcManager.getProjectSdlcConfig(resolvedProjPath);
  const prompt = options.prompt || options.task;
  if (prompt && !status.prompt) {
    status.prompt = prompt;
    status.task_id = path.basename(resolvedTaskDir);
    saveWorkflowStatus(resolvedTaskDir, status);
  }
  const effPrompt = status.prompt || '';

  let phase = status.phase || 'route';
  const earlyTaskId = status.task_id || path.basename(resolvedTaskDir) || process.env.KONOHA_TASK_ID || '';
  const earlyDbRecord = sdlcManager.getTask(earlyTaskId);
  const earlyDbEvidence = (earlyDbRecord?.evidence && typeof earlyDbRecord.evidence === 'object')
    ? (earlyDbRecord.evidence as Record<string, unknown>) : null;
  const earlyDbSignedOff = Boolean(earlyDbRecord && earlyDbRecord.status === 'completed' && earlyDbEvidence && earlyDbEvidence.gate2_verdict === 'signed_off');
  if (phase === 'done' && (status.human_signed_off || earlyDbSignedOff)) {
    return JSON.stringify({ status: 'completed', phase: 'done', task_id: earlyTaskId, task_dir: resolvedTaskDir });
  }

  const gateResult = _handleGateOptions(options, status, phase, resolvedTaskDir, sdlcManager);
  if (gateResult.response) return gateResult.response;
  phase = gateResult.phase;

  if (phase === 'plan_approval' || (phase === 'plan' && (status.hitl_gate === 'plan_approval' || status.hitl_gate === 'Gate 1 (Plan Approval)' || status.hitl_gate === 'pending_plan_approval') && !status.plan_approved)) {
    const approvalPrompt = _checkPlanApproval(status, resolvedTaskDir, sdlcConfig, sdlcManager);
    if (approvalPrompt) return approvalPrompt;
    phase = status.phase || phase;
  }

  if (phase === 'delivery_signoff' || (phase === 'review' && (status.hitl_gate === 'delivery_signoff' || status.hitl_gate === 'Gate 2 (Delivery Sign-Off)' || status.hitl_gate === 'pending_human_signoff') && !status.human_signed_off)) {
    const deliveryGateRes = _checkDeliverySignoff(status, resolvedTaskDir, sdlcConfig, sdlcManager);
    if (deliveryGateRes) return deliveryGateRes;
    phase = status.phase || phase;
  }

  if (phase === 'route') {
    if (!effPrompt) return JSON.stringify({ status: 'error', message: 'No task prompt found in workflow context.', phase: 'route' });
    const { parseKonohaCommandInvocation } = require('./workflow_sannin') as WorkflowSanninMod;
    const parsedCmd = parseKonohaCommandInvocation(effPrompt);
    if (parsedCmd.invocationMode === 'direct_subagent' && parsedCmd.targetAgent) {
      const directAgent = parsedCmd.targetAgent.replace(/_/g, '-');
      status.invocation_mode = 'direct_subagent';
      status.direct_subagent = directAgent;
      status.plan_approved = true;
      status.phase = 'execute';
      status.assigned_agent = directAgent;
      status.tasks = [{
        id: 'direct-subagent-1',
        agent: directAgent,
        task: parsedCmd.cleanPrompt || effPrompt,
        status: 'pending'
      }];
      status.history = status.history || [];
      status.history.push({ phase: 'route', agent: directAgent, invocation_mode: 'direct_subagent' });
      status.current_dispatch = null;
      saveWorkflowStatus(resolvedTaskDir, status);
      phase = 'execute';
    } else {
      status.invocation_mode = status.invocation_mode || 'konoha_orchestrator';
      status.phase = 'explore';
      status.assigned_agent = 'genin';
      status.history = status.history || [];
      status.history.push({ phase: 'route', agent: 'genin' });
      status.current_dispatch = null;
      saveWorkflowStatus(resolvedTaskDir, status);
      phase = 'explore';
    }
  }
  const compRes = _processCompletion(resolvedTaskDir, status, phase, sdlcConfig, sdlcManager);
  if (compRes.response) return compRes.response;
  phase = compRes.phase;

  if (phase === 'explore') {
    const dispatch = workflowDispatch(resolvedTaskDir, status, 'explore', 'genin');
    status.assigned_agent = 'genin';
    saveWorkflowStatus(resolvedTaskDir, status);
    return JSON.stringify({ status: 'ready', phase: 'explore', agent: 'genin', dispatch_id: dispatch.id, task_dir: resolvedTaskDir, task: effPrompt, skill_directive: SKILL_RETRIEVAL_DIRECTIVE });
  }

  if (phase === 'plan') return _dispatchPlanPhase(status, resolvedTaskDir);

  if (phase === 'research') {
    const dispatch = workflowDispatch(resolvedTaskDir, status, 'research', 'chunin');
    const planContext = status.plan || '';
    const qLine = planContext.split(/\r?\n/).find((l) => l.startsWith('research_query:'));
    status.assigned_agent = 'chunin';
    saveWorkflowStatus(resolvedTaskDir, status);
    return JSON.stringify({ status: 'ready', phase: 'research', agent: 'chunin', dispatch_id: dispatch.id, task_dir: resolvedTaskDir, query: qLine ? qLine.slice('research_query:'.length).trim() : 'plan requirements', skill_directive: SKILL_RETRIEVAL_DIRECTIVE });
  }

  if (phase === 'execute') {
    const execRes = _dispatchExecutePhase(status, resolvedTaskDir);
    if (execRes) return execRes;
    phase = status.phase || phase;
  }

  if (phase === 'document') return _dispatchDocumentPhase(status, resolvedTaskDir);

  if (phase === 'review' && workflowReviewApproved(resolvedTaskDir, status)) {
    status.phase = 'synthesize';
    status.assigned_agent = 'sannin';
    status.review = status.review || { approved: true };
    saveWorkflowStatus(resolvedTaskDir, status);
    phase = 'synthesize';
  }

  if (phase === 'review') return _dispatchReviewPhase(status, resolvedTaskDir);

  if (phase === 'synthesize') {
    const akatsukiGateData = options.akatsuki_gate || (status.review && status.review.akatsuki_gate) || null;
    const synthOutcome = handleWorkflowSynthesis({
      status, resolvedTaskDir, sdlcConfig, sdlcManager, prompt: effPrompt, akatsukiGateData
    }) as { response?: string };
    if (synthOutcome.response) return synthOutcome.response;
  }

  if (phase === 'delivery_signoff' || status.hitl_gate === 'delivery_signoff' || (phase === 'done' && !status.human_signed_off)) {
    return _checkDeliverySignoff(status, resolvedTaskDir, sdlcConfig, sdlcManager);
  }

  if (phase === 'done') {
    cleanupTransientScratchFiles(resolvedTaskDir, status);
    const rootId = status.task_id || path.basename(resolvedTaskDir) || process.env.KONOHA_TASK_ID || '';
    const finalReport = status.report || '';
    const res = JSON.stringify({ status: 'completed', phase: 'done', task_id: rootId, task_dir: resolvedTaskDir, final_report_path: finalReport });
    logToolCall('sannin', `task_dir=${resolvedTaskDir}`, res, 'sannin');
    return res;
  }

  return JSON.stringify({ status: 'in_progress', phase, task_dir: resolvedTaskDir, current_dispatch: status.current_dispatch });
}

export {
  runMcpWorkflow,
  _initWorkflowStatus,
  _checkPlanApproval,
  _checkDeliverySignoff,
  _dispatchPlanPhase,
  _dispatchExecutePhase,
  _dispatchParallelGroup,
  _isolationInputs,
  _applyWorktreePayload,
  _dispatchDocumentPhase,
  _dispatchReviewPhase,
  _processCompletion,
  _handleGateOptions
};
