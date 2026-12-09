'use strict';

/**
 * Project-memory + report_from_agent pipeline for the konoha MCP server.
 */

import fs = require('fs');
import path = require('path');
import workflowCommon = require('./workflow_common');
import sharedContext = require('./shared_context');
import todoSync = require('./todo_walkthrough_sync');
import store = require('./memory_project_store');
import {
  buildCompactReportReceipt,
  checkJoninDeliverables,
  checkTokubetsuDeliverables,
  persistReportToContractStore,
  type DeliverableRejectionDetail
} from './report_deliverable_gates';

type AnyRec = Record<string, unknown>;
type WorkflowStatus = workflowCommon.WorkflowStatusRecord & AnyRec;

// todo_walkthrough_sync types `tasks` narrowly (TodoItem[]) while the persisted
// record only guarantees `unknown[]`; this is the honest boundary shape.
interface SyncStatusTodoItem {
  id: string;
  content: string;
  task: string;
  status: string;
  priority: string;
  agent: string;
  [key: string]: unknown;
}

interface SyncStatusBoundary {
  prompt?: string;
  plan?: string;
  tasks?: SyncStatusTodoItem[];
  assigned_agent?: string;
  client?: string;
  phase?: string;
  [key: string]: unknown;
}
const db = require('../db');
const personaMemory = require('@konoha/domain').personaMemory;
const { getWorkspaceRoot } = require('@konoha/kernel');
const { logToolCall } = require('./skills');
const { getResolvedTaskDir, loadWorkflowStatus, saveWorkflowStatus, VALIDATION_EVIDENCE_PATTERN } = workflowCommon;
const { applyAgentReportToTodos, syncTodoAndWalkthrough } = todoSync;

export interface ValidationAssessment {
  verified: boolean;
  reason: string;
}

export function assessValidationEvidence(validation: unknown): ValidationAssessment {
  if (!validation || !Array.isArray(validation)) {
    return { verified: false, reason: 'no validation evidence provided' };
  }
  const evidence = validation.filter((v) => typeof v === 'string' && v.trim());
  if (evidence.length === 0) {
    return { verified: false, reason: 'validation evidence is empty' };
  }
  for (const entry of evidence) {
    if ((VALIDATION_EVIDENCE_PATTERN as RegExp).test(entry as string)) {
      return { verified: true, reason: 'validation evidence contains a passing command/exit-code marker' };
    }
  }
  return {
    verified: false,
    reason: "validation entries contain no command/exit-code evidence (expected entries like 'pnpm run build exited 0' or 'pytest: 12 passed')"
  };
}

interface ParsedReportOptions extends AnyRec {
  agentName: string;
  summary: string;
  status: string;
  filesCreated: string[] | null;
  filesModified: string[] | null;
  learnings: string[] | null;
  projectPath: string | null;
  taskDir: string | null;
  dispatchId: string | null;
  validation: unknown[] | null;
  taskId: string | null;
  goal: string | null;
  plan: string | null;
  todos: unknown[] | null;
  agentId: string | null;
  ownedFiles: string[] | null;
  worktree: string | null;
  client: string | null;
  /** Optional UI surface for the Jonin first-pass gate (`marketing` | `application` | `docs`). */
  uiSurface: string | null;
  /** Optional explicit opt-out: every Jonin UI gate becomes advisory instead of blocking. */
  uiOptOut: boolean;
}

function _parseReportOptions(agentName: unknown, summary: unknown, status: unknown, filesCreated: unknown, rest: unknown[]): ParsedReportOptions {
  const [filesModified = null, learnings = null, projectPath = null, taskDir = null, dispatchId = null, validation = null, taskId = null] = rest;
  if (agentName && typeof agentName === 'object') {
    const opts = agentName as AnyRec;
    return {
      // `??` not `||`: an empty agent is a legitimate "unresolved" value that the
      // positional path already passes through; collapsing it to undefined makes
      // _updateWorkflowStatus call .replace on nothing.
      agentName: (opts.agent ?? opts.agentName ?? opts.agent_name ?? '') as string,
      summary: (opts.summary || opts.task || '') as string,
      status: (opts.status || 'completed') as string,
      filesCreated: (opts.filesCreated || opts.files_created || opts.deliverables || null) as string[] | null,
      filesModified: (opts.filesModified || opts.files_modified || null) as string[] | null,
      learnings: (opts.learnings || null) as string[] | null,
      projectPath: (opts.projectPath || opts.project_path || null) as string | null,
      taskDir: (opts.taskDir || opts.task_dir || null) as string | null,
      dispatchId: (opts.dispatchId || opts.dispatch_id || null) as string | null,
      validation: (opts.validation || null) as unknown[] | null,
      taskId: (opts.taskId || opts.task_id || null) as string | null,
      goal: (opts.goal || null) as string | null,
      plan: (opts.plan || null) as string | null,
      todos: (opts.todos || null) as unknown[] | null,
      agentId: (opts.agentId || opts.agent_id || null) as string | null,
      ownedFiles: (opts.ownedFiles || opts.owned_files || null) as string[] | null,
      worktree: (opts.worktree || opts.worktree_path || null) as string | null,
      client: (opts.client || null) as string | null,
      uiSurface: (opts.uiSurface || opts.ui_surface || opts.surface || null) as string | null,
      uiOptOut: opts.uiOptOut === true || opts.ui_opt_out === true || opts.optOut === true
    };
  }
  return {
    agentName: agentName as string, summary: summary as string, status: (status as string) || 'completed',
    filesCreated: filesCreated as string[] | null, filesModified: filesModified as string[] | null,
    learnings: learnings as string[] | null, projectPath: projectPath as string | null,
    taskDir: taskDir as string | null, dispatchId: dispatchId as string | null,
    validation: validation as unknown[] | null, taskId: taskId as string | null,
    goal: null, plan: null, todos: null, agentId: null, ownedFiles: null, worktree: null, client: null,
    uiSurface: null, uiOptOut: false
  };
}

function _clearResolvedTaskSteers(workflowStatus: WorkflowStatus, tasksList: AnyRec[], reportedTaskId: string): void {
  const steers = Array.isArray(workflowStatus.advisor_steers) ? (workflowStatus.advisor_steers as AnyRec[]) : [];
  for (const st of steers) {
    if (st && String(st.task_id || '') === reportedTaskId && st.status === 'pending') {
      st.status = 'resolved';
    }
  }
  for (const t of tasksList) {
    if (t && String(t.id || '') === reportedTaskId) {
      t.advisor_interrupted = false;
    }
  }
}

function _updateWorkflowStatus(taskDir: string | null, dispatchId: string | null, agentName: string, finalStatus: string, updateData: AnyRec): { error: string | null; workflowStatus: WorkflowStatus | null } {
  if (!taskDir || !fs.existsSync(taskDir) || !fs.statSync(taskDir).isDirectory()) {
    return { error: null, workflowStatus: null };
  }
  const workflowStatus = loadWorkflowStatus(taskDir) as WorkflowStatus;
  let dispatch = (workflowStatus.current_dispatch || {}) as AnyRec;
  const active = workflowStatus.active_dispatches as AnyRec[] | undefined;
  const reportedTaskId = typeof (updateData.taskId ?? updateData.task_id) === 'string' && String(updateData.taskId ?? updateData.task_id).trim()
    ? String(updateData.taskId ?? updateData.task_id).trim()
    : null;
  const normalizedAgent = agentName ? agentName.replace(/_/g, '-').toLowerCase() : '';
  if (Array.isArray(active) && active.length > 0) {
    const found =
      (dispatchId ? active.find((d) => d.id === dispatchId) : undefined) ||
      (reportedTaskId ? active.find((d) => d.task_id === reportedTaskId || d.taskId === reportedTaskId) : undefined) ||
      (normalizedAgent ? active.find((d) => String(d.agent || '').replace(/_/g, '-').toLowerCase() === normalizedAgent) : undefined);
    if (found) dispatch = found;
  }
  const tasksList = Array.isArray(workflowStatus.tasks) ? (workflowStatus.tasks as AnyRec[]) : [];
  const matchingPlannedTask = reportedTaskId
    ? tasksList.find((t) => String(t.id || '') === reportedTaskId && (!normalizedAgent || String(t.agent || '').replace(/_/g, '-').toLowerCase() === normalizedAgent))
    : undefined;
  if (dispatchId && dispatch.id && dispatch.id !== dispatchId) {
    return { error: 'dispatch_id does not match the active workflow dispatch', workflowStatus };
  }
  // Only a supplied name can mismatch; an unattributed report is accepted and
  // stays attributed to the dispatch that produced it.
  if (!matchingPlannedTask && (dispatch as AnyRec).agent && agentName && (dispatch as AnyRec).agent !== agentName.replace(/_/g, '-')) {
    return { error: 'agent_name does not match the active workflow dispatch', workflowStatus };
  }

  // Completion arrives ONLY via report_from_agent — never result.md polling.
  // Phase-level dispatches (explore/research/plan/document/review, no task_id)
  // also complete here so the workflow engine can advance without any file IPC.
  const cleanAgent = agentName.replace(/_/g, '-').toLowerCase();
  const todoUpdated = applyAgentReportToTodos(workflowStatus as SyncStatusBoundary, cleanAgent, dispatchId, finalStatus, updateData);
  if (finalStatus === 'completed' && reportedTaskId) {
    _clearResolvedTaskSteers(workflowStatus, tasksList, reportedTaskId);
  }
  const dispatchIdValue = (dispatch as AnyRec).id;
  if (finalStatus === 'completed' && dispatchIdValue) {
    workflowStatus.completed_dispatches = workflowStatus.completed_dispatches || [];
    if (!(workflowStatus.completed_dispatches as string[]).includes(dispatchIdValue as string)) {
      (workflowStatus.completed_dispatches as string[]).push(dispatchIdValue as string);
    }
  }
  if ((finalStatus === 'completed' || finalStatus === 'unverified') && dispatchIdValue) {
    workflowStatus.dispatch_results = workflowStatus.dispatch_results || {};
    (workflowStatus.dispatch_results as AnyRec)[dispatchIdValue as string] = updateData.summary;
    saveWorkflowStatus(taskDir, workflowStatus);
  } else if (todoUpdated) {
    saveWorkflowStatus(taskDir, workflowStatus);
  }
  return { error: null, workflowStatus };
}

function classifyLearningMemoryType(content: string): 'rule' | 'fact' | 'preference' | 'episodic' {
  const trimmed = content.trim();
  if (/^(?:strict[\s_-]?rules?|rules?|invariant|policy|guardrail)\s*:/i.test(trimmed)) return 'rule';
  if (/^(?:preferences?|user[\s_-]?preference|style[\s_-]?preference)\s*:/i.test(trimmed)) return 'preference';
  if (/^(?:facts?|verified[\s_-]?fact|architecture[\s_-]?fact)\s*:/i.test(trimmed)) return 'fact';
  if (/^(?:episodic|episodic[\s_-]?learning|learning|incident)\s*:/i.test(trimmed)) return 'episodic';
  if (/\b(?:must never|never\s+(?:use|run|push|commit|bypass|hide|skip)|always\s+(?:use|prefix|verify|run|enforce))\b/i.test(trimmed)) return 'rule';
  if (/\b(?:user prefers|prefer(?:s|red)?\s+(?:to|using|concise|english|short|dark|light))\b/i.test(trimmed)) return 'preference';
  return 'episodic';
}

function saveSingleLearning(l: unknown, cleanAgent: string, pPath: string): string | null {
  let rawContent = '';
  let explicitType: string | null = null;
  let explicitTitle = '';
  if (typeof l === 'string') {
    rawContent = l;
  } else if (l && typeof l === 'object') {
    const rec = l as AnyRec;
    rawContent = typeof rec.content === 'string' ? rec.content : '';
    explicitType = typeof (rec.memory_type || rec.memoryType) === 'string' ? String(rec.memory_type || rec.memoryType) : null;
    explicitTitle = typeof rec.title === 'string' ? rec.title.trim() : '';
  }
  const content = rawContent.trim();
  if (!content) return null;
  try {
    if (personaMemory.memoryContentExists({ content, agentName: cleanAgent, projectPath: pPath, dbPath: db.DB_PATH })) {
      return null;
    }
    const cd = require('./client_detection');
    const sessId = cd.getActiveSessionId(pPath);
    const memoryType = explicitType || classifyLearningMemoryType(content);
    const domain = memoryType === 'episodic' ? 'session' : 'persona';
    const title = explicitTitle || `${cleanAgent} ${memoryType}`;
    return personaMemory.saveMemory({
      agentName: cleanAgent, content, title,
      memoryType, domain,
      sourceType: 'agent_report', creatorAgent: cleanAgent,
      verificationStatus: 'confirmed', confidence: 0.95,
      importance: memoryType === 'rule' ? 3 : 2, projectPath: pPath, sessionId: sessId, dbPath: db.DB_PATH
    });
  } catch (e) {
    process.stderr.write(`[mcp report_from_agent] Error saving learning: ${(e as Error).message}\n`);
    return null;
  }
}

function _saveLearnings(cleanAgent: string, pPath: string, verified: boolean, allLearnings: string[], extra: AnyRec): string[] {
  const savedIds: string[] = [];
  if (!verified) return savedIds;

  for (const l of allLearnings) {
    const mid = saveSingleLearning(l, cleanAgent, pPath);
    if (mid) savedIds.push(mid);
  }

  if (cleanAgent === 'chunin') {
    try {
      const chuninKnowledge = require('../workflow/chunin-intel/chunin_knowledge');
      const cd = require('./client_detection');
      const chuninSaved = chuninKnowledge.recordChuninReport({
        summary: extra.summary, learnings: allLearnings, validation: extra.validation,
        filesCreated: extra.filesCreated, filesModified: extra.filesModified,
        projectPath: pPath, sessionId: cd.getActiveSessionId(pPath), dbPath: db.DB_PATH
      });
      savedIds.push(...chuninSaved);
    } catch (e) {
      process.stderr.write(`[mcp report_from_agent] Error recording chunin knowledge: ${(e as Error).message}\n`);
    }
  }
  return savedIds;
}

interface KageNotifyDetails {
  summary: string;
  effTaskId: string;
  filesModified: string[] | null;
  actClient: string;
}

function _notifyKageReview(cleanAgent: string, finalStatus: string, verified: boolean, details: KageNotifyDetails): void {
  if (cleanAgent !== 'kage' || finalStatus !== 'completed' || !verified) return;
  try {
    const notifier = require('../telegram/notifier');
    const scoreMatch = (details.summary || '').match(/(?:confidence\s*score|overall\s*confidence)[:\s*]+(\d+)%/i);
    const evaluatedScore = scoreMatch ? parseInt(scoreMatch[1], 10) : 100;
    notifier.notifyKageReviewPassed({
      title: `Kage Gate Review: ${evaluatedScore >= 98 ? 'APPROVED' : 'FAILED'}`,
      taskId: details.effTaskId,
      summary: (require('@konoha/kernel') as typeof import('@konoha/kernel')).sliceBytesPreservingHeadMiddleTail(
        details.summary || '',
        800,
        { markerLabel: 'summary-cap' }
      ),
      kageScore: evaluatedScore,
      slopFindings: 0,
      filesModified: details.filesModified || [],
      client: details.actClient || 'Laptop Session'
    }).catch((err: Error) => {
      // Losing this write means the completion never reaches the notifier.
      require('@konoha/kernel').swallow(err, 'memory_project_context#telegramNotify');
    });
  } catch (err) {
    require('@konoha/kernel').swallow(err, 'memory_project_context#telegramNotifySync');
  }
}

interface ReportResult extends AnyRec {
  advisor_status?: string;
  advisor_tokens_used?: number;
  advisor_interrupted?: boolean;
  advisor_directive?: string;
  advisor_violations?: unknown;
  advisor_steer_call?: unknown;
  advisor_target_agent?: string;
  advisor_judge_tokens?: number;
}

interface AdvisorVerdictLike extends AnyRec {
  interrupted?: boolean;
  status?: string;
  tokens_used?: number;
  directive?: string;
  violations?: unknown;
  steer_call?: unknown;
  judge_usage?: { total_tokens?: number };
}

function _applyAdvisorVerdict({ advisorVerdict, finalStatus, result, workflowStatus, opts, cleanAgent }: {
  advisorVerdict: AdvisorVerdictLike | null | undefined;
  finalStatus: string;
  result: ReportResult;
  workflowStatus: WorkflowStatus | null;
  opts: ParsedReportOptions;
  cleanAgent: string;
}): string {
  if (!advisorVerdict) return finalStatus;
  if (!advisorVerdict.interrupted) {
    result.advisor_status = advisorVerdict.status;
    result.advisor_tokens_used = advisorVerdict.tokens_used;
    return finalStatus;
  }
  result.advisor_status = advisorVerdict.status;
  result.advisor_interrupted = true;
  result.advisor_tokens_used = advisorVerdict.tokens_used;
  result.advisor_directive = advisorVerdict.directive;
  result.advisor_violations = advisorVerdict.violations;
  result.advisor_steer_call = advisorVerdict.steer_call;
  result.advisor_target_agent = cleanAgent;
  if (opts.taskDir && workflowStatus) {
    try { saveWorkflowStatus(opts.taskDir, workflowStatus); } catch (_) { /* non-fatal */ }
  }
  if (finalStatus !== 'completed') return finalStatus;
  result.task_status = 'unverified';
  return 'unverified';
}

interface EvalContext {
  cleanAgent: string;
  effTaskId: string;
  pPath: string;
  opts: ParsedReportOptions;
  workflowStatus: WorkflowStatus | null;
  reportSummary: string;
  finalStatus: string;
  verified: boolean;
  verificationReason: string;
  result: ReportResult;
}

interface EvalOutcome {
  finalStatus: string;
  actClient: string;
}

function _evaluateAndRecordEvidence(ctx: EvalContext, useModelJudge = false): EvalOutcome | Promise<EvalOutcome> {
  const { cleanAgent, effTaskId, pPath, opts, workflowStatus, reportSummary, finalStatus, verified, verificationReason, result } = ctx;
  let actClient: string = opts.client || (workflowStatus?.client as string) || '';
  try {
    const sdlcManager = require('../workflow/kage-reviewer/sdlc_manager');
    const advisorMonitor = require('../workflow/kage-reviewer/advisor_monitor');
    const cd = require('./client_detection');
    actClient = actClient || (typeof cd.getActiveClient === 'function' ? cd.getActiveClient() : null) || cd.detectActiveClient() || process.env.KONOHA_CLIENT || '';
    const sdlcConf = sdlcManager.getProjectSdlcConfig(pPath);
    const activeDispatchObj = ((workflowStatus?.current_dispatch || {}) as AnyRec);
    const advisorInput = {
      agent: cleanAgent,
      taskId: effTaskId,
      sessionId: cd.getActiveSessionId(pPath),
      delegatedTodo: activeDispatchObj.task || '',
      goal: workflowStatus?.prompt || opts.goal || '',
      plan: workflowStatus?.plan || opts.plan || null,
      todos: workflowStatus?.tasks || opts.todos || [],
      summary: reportSummary,
      status: finalStatus,
      filesCreated: opts.filesCreated || [],
      filesModified: opts.filesModified || [],
      ownedFiles: opts.ownedFiles || opts.owned_files || activeDispatchObj.owned_files || [],
      worktreePath: opts.worktree || opts.worktree_path || activeDispatchObj.worktree_path || null,
      projectPath: pPath,
      taskDir: opts.taskDir || workflowStatus?.task_dir || null,
      client: actClient,
      agentId: opts.agentId || activeDispatchObj.agent_id || null,
      workflowStatus,
      validation: opts.validation || []
    };

    const settle = (advisorVerdict: AdvisorVerdictLike | null): EvalOutcome => {
      const nextStatus = _applyAdvisorVerdict({ advisorVerdict, finalStatus, result, workflowStatus, opts, cleanAgent });
      const isPhaseDispatch = !opts.taskId && !activeDispatchObj.task_id;
      const evidenceData = {
        verified, verification_reason: verificationReason, validation: opts.validation || [], agent: cleanAgent,
        status: isPhaseDispatch ? (workflowStatus?.phase === 'synthesize' ? 'in_progress' : nextStatus) : nextStatus,
        summary: reportSummary, files_created: opts.filesCreated || [], files_modified: opts.filesModified || [],
        advisor: advisorVerdict ? {
          status: advisorVerdict.status,
          interrupted: advisorVerdict.interrupted,
          tokens_used: advisorVerdict.tokens_used,
          violations: advisorVerdict.violations
        } : undefined,
        is_phase_dispatch: isPhaseDispatch,
        recorded_at: new Date().toISOString(), project_path: pPath, session_id: cd.getActiveSessionId(pPath), client: actClient
      };
      sdlcManager.recordEvidence(effTaskId, evidenceData);
      result.task_id = effTaskId;
      result.evidence = evidenceData;
      if (advisorVerdict && advisorVerdict.judge_usage) result.advisor_judge_tokens = advisorVerdict.judge_usage.total_tokens || 0;
      return { finalStatus: nextStatus, actClient };
    };

    if (!useModelJudge || typeof advisorMonitor.evaluateWorkerTurnAsync !== 'function') {
      return settle(advisorMonitor.evaluateWorkerTurn(advisorInput, sdlcConf));
    }
    return advisorMonitor.evaluateWorkerTurnAsync(advisorInput, sdlcConf)
      .then(settle)
      .catch(() => ({ finalStatus, actClient }));
  } catch (_) { /* non-fatal */ }
  return { finalStatus, actClient };
}

function _reportFromAgent(delivery: { agentName: unknown; summary: unknown; status: unknown; filesCreated: unknown }, rest: unknown[], useModelJudge: boolean): string | Promise<string> {
  const opts = _parseReportOptions(delivery.agentName, delivery.summary, delivery.status, delivery.filesCreated, rest);
  const rawAgent = (opts.agentName || '').toLowerCase().trim();
  if (rawAgent.startsWith('delegate_to_') || rawAgent.startsWith('delegated_to_')) {
    const msg = `Legacy delegate_to_* name rejected: "${opts.agentName}". Direct specialist names (e.g. "kage", "jonin") must be used without delegate_to_ prefix.`;
    return JSON.stringify({ status: 'error', error: msg, message: msg });
  }

  const pPath = opts.projectPath || getWorkspaceRoot() || process.cwd();
  let cleanAgent = (opts.agentName || '').toLowerCase().trim();
  if (cleanAgent.startsWith('mcp_')) cleanAgent = cleanAgent.substring(4);
  cleanAgent = cleanAgent.replace(/_/g, '-');

  const { verified, reason: verificationReason } = assessValidationEvidence(opts.validation);
  let finalStatus = opts.status;
  if (finalStatus === 'completed' && !verified) finalStatus = 'unverified';

  let reportSummary = opts.summary;
  let joninUiGate: AnyRec | undefined;
  let gateRejections: DeliverableRejectionDetail[] | undefined;
  if (cleanAgent === 'tokubetsu-jonin') {
    const docRes = checkTokubetsuDeliverables(opts.filesCreated, opts.filesModified, reportSummary, finalStatus);
    finalStatus = docRes.finalStatus;
    reportSummary = docRes.summary;
    gateRejections = docRes.rejections;
  } else if (cleanAgent === 'jonin') {
    const uiRes = checkJoninDeliverables(opts.filesCreated, opts.filesModified, pPath, reportSummary, finalStatus, {
      surface: opts.uiSurface,
      optOut: opts.uiOptOut
    });
    finalStatus = uiRes.finalStatus;
    reportSummary = uiRes.summary;
    joninUiGate = uiRes.uiGate;
    gateRejections = uiRes.rejections;
  }

  let safeTaskDir = '';
  if (opts.taskDir) {
    try {
      safeTaskDir = getResolvedTaskDir(opts.taskDir, pPath);
    } catch (err) {
      return JSON.stringify({ status: 'error', message: (err as Error).message });
    }
  }
  const safeOpts = safeTaskDir ? { ...opts, taskDir: safeTaskDir } : opts;

  if (finalStatus === 'completed' && !['genin', 'chunin', 'kage', 'advisor'].includes(cleanAgent)) {
    const candidateDir = safeTaskDir || opts.taskDir;
    const preStatus = (candidateDir && fs.existsSync(candidateDir) && fs.statSync(candidateDir).isDirectory())
      ? (loadWorkflowStatus(candidateDir) as WorkflowStatus)
      : null;
    const { evaluateSurgicalBugFixGuard, hasExplicitRefactorIntent } = require('../workflow/kage-reviewer/sdlc_readiness') as typeof import('../workflow/kage-reviewer/sdlc_readiness');
    const surgicalGuard = evaluateSurgicalBugFixGuard({
      editDiscipline: (preStatus as AnyRec | null)?.edit_discipline as string | undefined,
      projectPath: pPath,
      filesModified: opts.filesModified,
      explicitRefactorRequested: hasExplicitRefactorIntent(`${preStatus?.prompt || ''} ${preStatus?.plan || ''} ${opts.goal || ''} ${reportSummary || ''}`)
    });
    if (!surgicalGuard.ok && surgicalGuard.reason) {
      finalStatus = 'rejected';
      const firstOffender = surgicalGuard.offenders[0];
      gateRejections = [
        ...(gateRejections || []),
        {
          check: 'surgical_bugfix_guard',
          pattern: `${firstOffender.deletedLines}/${firstOffender.originalLines} lines (${Math.round(firstOffender.ratio * 100)}%)`,
          expected: surgicalGuard.reason,
          file: firstOffender.file,
          line: 1,
          location: firstOffender.file
        }
      ];
    }
  }

  // `cleanAgent`, not `opts.agentName`: the dispatch guard below compares against
  // the normalized name, so `mcp_kage` and `Anbu` were rejected as mismatches.
  const { error: wfError, workflowStatus } = _updateWorkflowStatus(safeTaskDir || opts.taskDir, opts.dispatchId, cleanAgent, finalStatus, {
    summary: reportSummary, validation: opts.validation, verified, filesCreated: opts.filesCreated, filesModified: opts.filesModified,
    // A report may name the slice it belongs to; without it a parallel workflow
    // attributes every child's result to whichever task happens to be open.
    taskId: opts.taskId
  });
  if (wfError) return JSON.stringify({ status: 'error', message: wfError });

  const allLearnings = Array.isArray(opts.learnings) ? [...opts.learnings] : [];
  // Verification still gates learning capture, but a gate rejection must not drop
  // them: the rejection reason is the most useful learning the next attempt can get.
  const savedIds = _saveLearnings(cleanAgent, pPath, verified, allLearnings, {
    summary: reportSummary, validation: opts.validation, filesCreated: opts.filesCreated, filesModified: opts.filesModified
  });

  const effTaskId = opts.taskId || (workflowStatus?.current_dispatch as AnyRec)?.task_id as string || (safeTaskDir ? path.basename(safeTaskDir) : null) || 'task_active';
  const firstRejection = Array.isArray(gateRejections) && gateRejections.length > 0 ? gateRejections[0] : null;
  const rejectedReason = firstRejection
    ? `[${firstRejection.check} @ ${firstRejection.location}] ${firstRejection.expected} (pattern: ${firstRejection.pattern})`
    : (joninUiGate && !joninUiGate.passed
        ? (Array.isArray(joninUiGate.issues) ? String(joninUiGate.issues[0] || reportSummary) : reportSummary)
        : `Score exceeds 3.0% threshold: ${reportSummary}`);
  const result: ReportResult = {
    status: 'recorded', agent: cleanAgent, task_status: finalStatus, summary: reportSummary, verified,
    files_created: opts.filesCreated || [], files_modified: opts.filesModified || [], learnings_saved_count: savedIds.length,
    project_path: pPath, reason: (finalStatus === 'rejected') ? rejectedReason : null,
    ui_gate: joninUiGate
  };

  const finalizeCtx = { cleanAgent, effTaskId, pPath, opts: safeOpts, workflowStatus, reportSummary, verified, verificationReason, result, safeTaskDir, allLearnings, gateRejections };
  const evalOutcome = _evaluateAndRecordEvidence(
    { cleanAgent, effTaskId, pPath, opts: safeOpts, workflowStatus, reportSummary, finalStatus, verified, verificationReason, result },
    useModelJudge
  );
  if (evalOutcome && typeof (evalOutcome as Promise<EvalOutcome>).then === 'function') {
    return (evalOutcome as Promise<EvalOutcome>).then((outcome) => _finalizeReport(finalizeCtx, outcome));
  }
  return _finalizeReport(finalizeCtx, evalOutcome as EvalOutcome);
}

function _finalizeReport(ctx: AnyRec, evalOutcome: EvalOutcome): string {
  const { cleanAgent, effTaskId, pPath, opts, workflowStatus, reportSummary, verified, verificationReason, result, safeTaskDir, allLearnings, gateRejections } = ctx as {
    cleanAgent: string; effTaskId: string; pPath: string; opts: ParsedReportOptions; workflowStatus: WorkflowStatus | null;
    reportSummary: string; verified: boolean; verificationReason: string; result: ReportResult;
    safeTaskDir: string; allLearnings: string[]; gateRejections?: DeliverableRejectionDetail[];
  };
  const finalStatus = evalOutcome.finalStatus;
  const actClient = evalOutcome.actClient;

  const syncTarget = (workflowStatus || { prompt: reportSummary, client: actClient, assigned_agent: cleanAgent }) as SyncStatusBoundary;
  syncTodoAndWalkthrough(syncTarget, {
    client: actClient,
    taskDir: safeTaskDir,
    taskId: effTaskId
  });
  if (safeTaskDir && workflowStatus) {
    try { saveWorkflowStatus(safeTaskDir, workflowStatus); } catch (_) { /* best-effort save */ }
  }

  let receiptReason: string | null = (typeof result.reason === 'string' ? result.reason : null);
  let receiptRemediation: string | null = null;
  const firstRejection = Array.isArray(gateRejections) && gateRejections.length > 0 ? gateRejections[0] : null;
  if (finalStatus === 'rejected') {
    if (firstRejection) {
      receiptReason = `[${firstRejection.check} @ ${firstRejection.location}] ${firstRejection.expected} (pattern: ${firstRejection.pattern})`;
      receiptRemediation = `Fix ${firstRejection.check} at ${firstRejection.location}: ${firstRejection.expected}`;
    } else {
      receiptReason = receiptReason || reportSummary;
      receiptRemediation = reportSummary;
    }
  } else if (!verified) {
    receiptReason = verificationReason;
    receiptRemediation = "Task recorded as UNVERIFIED. Re-run validation commands, then re-report with entries like 'pnpm run build exited 0'.";
  } else if (result.advisor_interrupted) {
    const firstViolation = Array.isArray(result.advisor_violations) && result.advisor_violations.length > 0
      ? (result.advisor_violations[0] as AnyRec)
      : null;
    receiptReason = String(firstViolation?.detail || firstViolation?.type || result.advisor_directive || 'Advisor interrupted report');
    receiptRemediation = String(result.advisor_directive || 'Address advisor violations and re-report with verified evidence.');
  }

  // Cross-agent context: publish this finding so sibling specialists dispatched
  // later in the same task start from it instead of re-deriving it.
  try {
    sharedContext.recordFinding({
      agent: cleanAgent,
      taskId: sharedContext.resolveTaskId({ taskDir: safeTaskDir || opts.taskDir || undefined, workflowStatus }),
      status: finalStatus,
      summary: reportSummary,
      learnings: allLearnings,
      filesCreated: opts.filesCreated || [],
      filesModified: opts.filesModified || [],
      verified,
      projectPath: pPath,
      sessionId: (opts.sessionId || (workflowStatus as SyncStatusBoundary | null)?.session_id || undefined) as string | undefined
    });
  } catch (e) {
    process.stderr.write(`[mcp report_from_agent] shared context skipped: ${(e as Error).message}\n`);
  }

  let recordId: string | null = null;
  try {
    if (safeTaskDir) {
      const rootTaskId = String((workflowStatus as AnyRec)?.task_id || path.basename(safeTaskDir) || effTaskId);
      const sessionId = String(opts.sessionId || (workflowStatus as SyncStatusBoundary | null)?.session_id || '');
      recordId = persistReportToContractStore({
        safeTaskDir,
        cleanAgent,
        effTaskId,
        finalStatus,
        reportSummary,
        validation: opts.validation || [],
        filesModified: opts.filesModified || [],
        filesCreated: opts.filesCreated || [],
        verified,
        rootTaskId,
        sessionId,
        actClient
      });
    }
  } catch (e) {
    process.stderr.write(`[mcp report_from_agent] contract record skipped: ${(e as Error).message}\n`);
  }

  _notifyKageReview(cleanAgent, finalStatus, verified, { summary: reportSummary, effTaskId, filesModified: opts.filesModified, actClient });
  try {
    void (require('./langgraph/agent_graphs') as typeof import('./langgraph/agent_graphs')).recordAgentGraphReport({ agentName: cleanAgent, taskDir: safeTaskDir || opts.taskDir || null, taskId: effTaskId, verdict: finalStatus, summary: reportSummary, verified });
  } catch (_) { /* best-effort child graph sync */ }
  const advisorFields: AnyRec = {};
  if (result.advisor_interrupted) {
    advisorFields.advisor_status = result.advisor_status;
    advisorFields.advisor_interrupted = true;
    advisorFields.advisor_tokens_used = result.advisor_tokens_used;
    advisorFields.advisor_directive = result.advisor_directive;
    advisorFields.advisor_violations = result.advisor_violations;
    advisorFields.advisor_steer_call = result.advisor_steer_call;
    advisorFields.advisor_target_agent = result.advisor_target_agent;
  }
  if (typeof result.advisor_judge_tokens === 'number' && result.advisor_judge_tokens > 0) {
    advisorFields.advisor_judge_tokens = result.advisor_judge_tokens;
  }
  const receipt = buildCompactReportReceipt({
    status: result.status,
    cleanAgent,
    finalStatus,
    verified,
    reason: receiptReason,
    remediation: receiptRemediation,
    uiGate: result.ui_gate,
    rejections: gateRejections,
    learningsSavedCount: typeof result.learnings_saved_count === 'number' ? result.learnings_saved_count : 0,
    recordId,
    effTaskId,
    advisorFields
  });
  const res = JSON.stringify(receipt);
  logToolCall('report_from_agent', `agent=${cleanAgent} status=${finalStatus}`, res, cleanAgent);
  return res;
}

export function reportFromAgent(agentName: unknown, summary: unknown, status = 'completed', filesCreated: unknown = null, ...rest: unknown[]): string | Promise<string> {
  return _reportFromAgent({ agentName, summary, status, filesCreated }, rest, false);
}

export async function reportFromAgentAsync(agentName: unknown, summary: unknown, status = 'completed', filesCreated: unknown = null, ...rest: unknown[]): Promise<string> {
  return _reportFromAgent({ agentName, summary, status, filesCreated }, rest, true) as Promise<string>;
}

export const getProjectContext: typeof store.getProjectContext = store.getProjectContext;
export const saveProjectContext: typeof store.saveProjectContext = store.saveProjectContext;
export const queryProjectMemory: typeof store.queryProjectMemory = store.queryProjectMemory;
