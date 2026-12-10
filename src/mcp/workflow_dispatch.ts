'use strict';

/**
 * Workflow dispatch bookkeeping and the Zero-AI-Slop / Kage review approval gate.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'crypto';
import { executeAislopScan, executeAislopScanAsync } from './anti_slop';
import type { AislopScanResult } from './anti_slop_types';
import { CircuitBreaker, swallow } from '@konoha/kernel';
import {
  MINIMUM_CONFIDENCE,
  AISLOP_GATE_TIMEOUT_MS,
  readFileSafe,
  isPentestTask,
  isCleanValidation
} from './workflow_common';

const _aislopBreaker = new CircuitBreaker('aislop-gate', 2, 120, 1);

// Sandboxed suites point KONOHA_DB_PATH at a throwaway directory. On POSIX that
// lives under /tmp; on Windows/macOS it lives elsewhere, so a literal '/tmp/'
// substring check silently ran the real scanner and failed the whole gate.
function _isTempPath(candidate: unknown): boolean {
  try {
    const resolved = path.resolve(String(candidate));
    const tempRoot = path.resolve(os.tmpdir());
    if (resolved === tempRoot || resolved.startsWith(tempRoot + path.sep)) return true;
    // Keep honouring an explicit /tmp/ path even when TMPDIR is redirected.
    return /[\\/]tmp[\\/]/.test(resolved);
  } catch (err) {
    swallow(err, 'workflow_dispatch:is_temp_path');
    return false;
  }
}

export interface WorkflowDispatchRecord {
  id: string;
  phase: string;
  agent: string;
  task_id: string | null;
  task: string;
  started_at: string;
  started_at_ns: number;
  [key: string]: unknown;
}

export interface WorkflowStatusLike {
  current_dispatch?: WorkflowDispatchRecord | Record<string, unknown> | null;
  active_dispatches?: Array<WorkflowDispatchRecord & Record<string, unknown>>;
  completed_dispatches?: unknown[];
  dispatch_results?: Record<string, unknown>;
  tasks?: WorkflowTaskLike[];
  executed?: Record<string, unknown>;
  changed_files?: string[];
  aislop_gate?: Record<string, unknown> | null;
  akatsuki_gate?: { passed?: boolean } | null;
  skip_akatsuki_blue_mode?: boolean;
  advisor_approved?: boolean;
  advisor_review?: { approved?: boolean } | null;
  slop_cycles?: number;
  project_path?: string;
  task_id?: string;
  _forceBreakerOpen?: boolean;
  [key: string]: unknown;
}

export interface WorkflowTaskLike {
  id?: string;
  agent?: string;
  task?: string;
  status?: string;
  verified?: boolean;
  validation?: unknown[] | null;
  result?: unknown;
  [key: string]: unknown;
}

/** Reasons the gate must not run or is satisfied without scanning. */
function _aislopGateBypass(status?: WorkflowStatusLike): Record<string, unknown> | null {
  if (status && status._forceBreakerOpen) {
    return { enforced: true, ok: false, pass: false, reason: 'circuit_breaker_open', error: 'circuit_breaker_open' };
  }
  if (!_aislopBreaker.allowRequest()) {
    return {
      enforced: true,
      ok: false,
      pass: false,
      reason: 'circuit_breaker_open',
      error: 'aislop gate circuit breaker tripped after repeated failures'
    };
  }
  if (process.env.KONOHA_DB_PATH && _isTempPath(process.env.KONOHA_DB_PATH) && !process.env.KONOHA_FORCE_AISLOP_GATE) {
    return { enforced: false, ok: true, pass: true, reason: 'test isolation' };
  }
  return null;
}

function _aislopGateResult(
  status: WorkflowStatusLike | undefined,
  scanResult: AislopScanResult
): Record<string, unknown> {
  const scopeMeta = {
    ...(scanResult.gate_stage ? { gate_stage: scanResult.gate_stage } : {}),
    ...(scanResult.scan_mode ? { scan_mode: scanResult.scan_mode } : {})
  };
  if (!scanResult.ok) {
    _aislopBreaker.recordFailure();
    const failureGate: Record<string, unknown> = {
      enforced: true,
      ok: false,
      pass: false,
      score: scanResult.score,
      errors: scanResult.errors,
      warnings: scanResult.warnings,
      findings: scanResult.findings,
      ...scopeMeta,
      reason: scanResult.error || 'Zero-AI-Slop gate failed: findings > 0 or score < 100'
    };
    if (status) status.aislop_gate = failureGate;
    return failureGate;
  }

  _aislopBreaker.recordSuccess();
  const passGate: Record<string, unknown> = {
    enforced: true,
    ok: true,
    pass: true,
    score: 100,
    findings: [],
    errors: 0,
    warnings: 0,
    ...scopeMeta,
    cached_at: Date.now()
  };
  if (status) status.aislop_gate = passGate;
  return passGate;
}

/**
 * Shared AI-slop gate for the review node and CLI callers.
 *
 * `options.async` keeps the single export (and one stub point) while letting the
 * review node await the scanner: a blocking spawnSync there froze the MCP event
 * loop and starved every other in-flight JSON-RPC response.
 */
export function runAislopGate(
  projectPath: string,
  status?: WorkflowStatusLike,
  options: { async?: boolean; gateStage?: 'intermediate' | 'final' } = {}
): Record<string, unknown> | Promise<Record<string, unknown>> {
  const bypass = _aislopGateBypass(status);
  if (bypass) return options.async ? Promise.resolve(bypass) : bypass;
  const gateStage = options.gateStage;
  const changedFiles: string[] = gateStage === 'final'
    ? []
    : ((status && Array.isArray(status.changed_files)) ? status.changed_files : []);
  const scanOpts = gateStage === 'final'
    ? { gateStage: 'final' as const, changes: false, timeoutMs: AISLOP_GATE_TIMEOUT_MS }
    : (gateStage === 'intermediate'
        ? { changedFiles, gateStage: 'intermediate' as const, timeoutMs: AISLOP_GATE_TIMEOUT_MS }
        : { changedFiles, timeoutMs: AISLOP_GATE_TIMEOUT_MS });
  if (options.async) {
    return executeAislopScanAsync(projectPath, scanOpts).then((scanResult) => _aislopGateResult(status, scanResult));
  }
  return _aislopGateResult(status, executeAislopScan(projectPath, scanOpts));
}

export function workflowDispatch(
  _taskDir: unknown,
  status: WorkflowStatusLike,
  phase: string,
  agent: string,
  ...rest: unknown[]
): WorkflowDispatchRecord {
  const [taskId = null, task = null] = rest as [string | null, string | null];
  const current = (status.current_dispatch || {}) as WorkflowDispatchRecord;
  if (current.phase === phase && current.agent === agent && current.task_id === taskId) {
    return current;
  }
  if (Array.isArray(status.active_dispatches)) {
    const existing = status.active_dispatches.find(d => d.phase === phase && d.agent === agent && d.task_id === taskId);
    if (existing) return existing;
  }
  const dispatch: WorkflowDispatchRecord = {
    id: crypto.createHash('sha256').update(`${phase}:${agent}:${taskId}:${Date.now()}:${Math.random()}`).digest('hex')
      .substring(0, 16),
    phase,
    agent,
    task_id: taskId,
    task: task || '',
    started_at: new Date().toISOString(),
    started_at_ns: Date.now() * 1e6
  };
  status.current_dispatch = dispatch;
  return dispatch;
}

export function workflowDispatchCompleted(
  _taskDir: unknown,
  status: WorkflowStatusLike
): { dispatch: WorkflowDispatchRecord; result: unknown } | null {
  if (Array.isArray(status.active_dispatches) && status.active_dispatches.length > 0) {
    for (let i = 0; i < status.active_dispatches.length; i++) {
      const d = status.active_dispatches[i];
      if ((status.completed_dispatches || []).includes(d.id)) {
        status.active_dispatches.splice(i, 1);
        return { dispatch: d, result: (status.dispatch_results || {})[d.id] || '' };
      }
    }
  }
  const dispatch = (status.current_dispatch || {}) as WorkflowDispatchRecord;
  if (!dispatch || !dispatch.id) return null;
  if ((status.completed_dispatches || []).includes(dispatch.id)) {
    return { dispatch, result: (status.dispatch_results || {})[dispatch.id] || '' };
  }
  return null;
}

function _ensureStatusTasks(status: WorkflowStatusLike): WorkflowTaskLike[] {
  let tasks = (status.tasks || []) as WorkflowTaskLike[];
  if (tasks.length === 0 && status.executed) {
    tasks = [];
    let idx = 1;
    for (const [taskId, item] of Object.entries(status.executed || {})) {
      const it = typeof item === 'object' && item !== null ? (item as Record<string, unknown>) : { result: item };
      tasks.push({
        id: taskId || `task-${idx++}`,
        agent: String(it.agent || taskId),
        task: String(it.task || ''),
        status: 'completed',
        result: it.result || '',
        validation: Array.isArray(it.validation) ? it.validation : []
      });
    }
    status.tasks = tasks;
  }
  return tasks;
}

function _checkTasksClean(tasks: WorkflowTaskLike[]): boolean {
  if (tasks.length === 0 || tasks.some(t => t.status !== 'completed')) return false;
  for (const t of tasks) {
    if (t.verified === false) return false;
    const isPentest = isPentestTask(t);
    if (!isCleanValidation(t.validation || [], isPentest)) return false;
  }
  return true;
}

function _checkCategoriesPass(categories: unknown): boolean {
  if (!categories || typeof categories !== 'object') return true;
  for (const val of Object.values(categories as Record<string, unknown>)) {
    const score = typeof val === 'number' ? val : (val && typeof (val as { confidence?: unknown }).confidence === 'number' ? (val as { confidence: number }).confidence : null);
    if (typeof score === 'number' && score < 98) return false;
  }
  return true;
}

function _checkAdvisorPass(review: Record<string, unknown>, status: WorkflowStatusLike): boolean {
  return review.advisor_approved !== false &&
    ((review.advisor as Record<string, unknown> | undefined)
      ? (review.advisor as Record<string, unknown>).approved !== false
      : true) &&
    status.advisor_approved !== false &&
    ((status.advisor_review as Record<string, unknown> | null | undefined)
      ? (status.advisor_review as Record<string, unknown>).approved !== false
      : true);
}

const AKATSUKI_PASSING_DECISIONS = new Set(['passed', 'not_applicable']);

function _isRecognizedPassingAkatsukiGate(gate: unknown): boolean {
  if (!gate || typeof gate !== 'object') return false;
  const g = gate as { passed?: unknown; decision?: unknown };
  return g.passed === true && typeof g.decision === 'string' && AKATSUKI_PASSING_DECISIONS.has(g.decision);
}

function _isAkatsukiSkipped(status: WorkflowStatusLike | null | undefined): boolean {
  if (!status || typeof status !== 'object') return false;
  return status.skip_akatsuki_blue_mode === true
    || status.skip_akatsuki_gate === true
    || status.akatsuki_skipped === true;
}

function _checkAkatsukiGatePass(taskDir: string, review: Record<string, unknown>, status: WorkflowStatusLike): boolean {
  if (_isAkatsukiSkipped(status)) {
    return false;
  }
  const akatsukiPath = path.join(taskDir, 'akatsuki_review.json');
  if (fs.existsSync(akatsukiPath)) {
    try {
      const akReview = JSON.parse(readFileSafe(akatsukiPath) || '{}') as Record<string, unknown>;
      if (akReview.gate_decision === 'blocked' || akReview.gate_decision === 'failed' || akReview.status === 'blocked') {
        return false;
      }
      if ((Number(akReview.critical_count) || 0) > 0 || (Number(akReview.high_count) || 0) > 0) {
        return false;
      }
      return true;
    } catch (err) {
      swallow(err, 'workflow_dispatch:read_akatsuki_review');
      return false;
    }
  }
  if (review.akatsuki_reviewed !== undefined) return review.akatsuki_reviewed === true;
  if (status.akatsuki_gate) return _isRecognizedPassingAkatsukiGate(status.akatsuki_gate);
  if (status.akatsuki_final_gate) return _isRecognizedPassingAkatsukiGate(status.akatsuki_final_gate);
  try {
    const { runAkatsukiFinalGate } = require('../workflow/akatsuki/workflows') as typeof import('../workflow/akatsuki/workflows');
    const gateRes = runAkatsukiFinalGate((status && status.project_path) || process.cwd(), status, {
      taskDir,
      skip_if_not_applicable: false
    });
    return _isRecognizedPassingAkatsukiGate(gateRes);
  } catch (err) {
    swallow(err, 'workflow_dispatch:run_akatsuki_final_gate');
    return false;
  }
}

function _checkSdlcTasksComplete(taskDir: string, status: WorkflowStatusLike, tasks: WorkflowTaskLike[]): boolean {
  try {
    const sdlcMgr = require('../workflow/kage-reviewer/sdlc_manager') as typeof import('../workflow/kage-reviewer/sdlc_manager');
    const rootTaskId = status.task_id || path.basename(taskDir);
    if (rootTaskId) {
      const rootTask = sdlcMgr.getTask(rootTaskId);
      if (rootTask && (rootTask.status === 'blocked' || rootTask.status === 'failed')) return false;
    }
    for (const t of tasks) {
      if (t.id && t.id !== rootTaskId) {
        if (t.status !== 'completed') return false;
        const st = sdlcMgr.getTask(t.id);
        if (st && st.status !== 'completed') return false;
      }
    }
    return true;
  } catch (err) {
    require('@konoha/kernel').swallow(err, 'workflow_dispatch#checkSdlcTasksComplete', { fatal: true });
    status.sdlc_task_check_error = err instanceof Error ? err.message : String(err);
    return false;
  }
}

function _syncTaskSdlcStatus(taskDir: string, status: WorkflowStatusLike, tasks: WorkflowTaskLike[], slopGate: unknown): void {
  try {
    const sdlcManager = require('../workflow/kage-reviewer/sdlc_manager') as typeof import('../workflow/kage-reviewer/sdlc_manager');
    const rootTaskId = path.basename(taskDir || '');
    if (rootTaskId) sdlcManager.recordSlopResult(rootTaskId, slopGate, status.slop_cycles || 0);
    for (const t of tasks) {
      const implAgent = t.agent || 'anbu';
      const independence = sdlcManager.detectReviewIndependence(implAgent, 'kage');
      sdlcManager.updateTask(t.id, {
        status: t.status === 'completed' ? 'completed' : (t.status || 'in_progress'),
        review_mode: independence.reviewMode,
        project_path: taskDir
      });
      sdlcManager.recordSlopResult(t.id, slopGate, status.slop_cycles || 0);
    }
  } catch (err) {
    require('@konoha/kernel').swallow(err, 'workflow_dispatch#syncTaskSdlcStatus');
    status.sdlc_sync_error = err instanceof Error ? err.message : String(err);
  }
}

function _verifyTaskCoverage(tasks: WorkflowTaskLike[], verifiedTasks: Set<string>, aiSlopPass: boolean, advisorPass: boolean): boolean {
  for (const t of tasks) {
    if (t.id && t.id.startsWith('slop-fix-') && aiSlopPass) verifiedTasks.add(t.id);
    if (t.id && t.id.startsWith('advisor-fix-') && advisorPass) verifiedTasks.add(t.id);
  }
  const expectedTasks = new Set(tasks.map(t => t.id));
  return Array.from(expectedTasks).every(id => verifiedTasks.has(id as string));
}

function _evaluateReviewFile(taskDir: string, status: WorkflowStatusLike, tasks: WorkflowTaskLike[]): boolean | null {
  const reviewPath = path.join(taskDir, 'kage_review.json');
  if (!fs.existsSync(reviewPath)) return null;

  try {
    const review = JSON.parse(readFileSafe(reviewPath) || '{}') as Record<string, unknown>;
    const reviewValidation = (review.validation || review.validation_evidence || []) as unknown[];
    const verifiedTasks = new Set<string>((review.verified_task_ids || []) as string[]);
    const securityVerified = review.security_reviewed === true;
    const rollbackVerified = review.rollback_reviewed === true;
    const categoriesPass = _checkCategoriesPass(review.categories);

    const isPentestReview = tasks.some(t => isPentestTask(t))
      || reviewValidation.some(item => String(item).toLowerCase().includes('pentest'));
    const cleanValidation = reviewValidation.length > 0 && isCleanValidation(reviewValidation, isPentestReview, false);

    const aiSlopFindings = review.ai_slop_findings;
    const aiSlopPass = review.ai_slop_clean === true
      && typeof aiSlopFindings === 'number' && !isNaN(aiSlopFindings) && aiSlopFindings === 0;
    const advisorPass = _checkAdvisorPass(review, status);

    const mechanicalConfidence = (aiSlopPass && advisorPass && cleanValidation && securityVerified && rollbackVerified && categoriesPass && (Array.isArray(review.findings) ? review.findings.length : 0) === 0)
      ? (typeof review.confidence === 'number' && review.confidence >= MINIMUM_CONFIDENCE ? Math.min(100, Math.max(MINIMUM_CONFIDENCE, review.confidence)) : 99)
      : 0;
    const confidencePass = mechanicalConfidence >= MINIMUM_CONFIDENCE;

    status.review = review;
    try {
      const sdlcManager = require('../workflow/kage-reviewer/sdlc_manager') as typeof import('../workflow/kage-reviewer/sdlc_manager');
      const slopGate = sdlcManager.evaluateAntiSlopDeliveryGate(review);
      status.slop_result = slopGate;
      _syncTaskSdlcStatus(taskDir, status, tasks, slopGate);
    } catch (err) {
      require('@konoha/kernel').swallow(err, 'workflow_dispatch#evaluateAntiSlopDeliveryGate');
      status.slop_sync_error = err instanceof Error ? err.message : String(err);
    }

    const tasksMatch = _verifyTaskCoverage(tasks, verifiedTasks, aiSlopPass, advisorPass);
    const sdlcTasksComplete = _checkSdlcTasksComplete(taskDir, status, tasks);
    const akatsukiGatePass = _checkAkatsukiGatePass(taskDir, review, status);

    return Boolean(
      review.approved === true && advisorPass && cleanValidation && tasksMatch &&
      sdlcTasksComplete && securityVerified && rollbackVerified && confidencePass &&
      aiSlopPass && categoriesPass && akatsukiGatePass
    );
  } catch (err) {
    require('@konoha/kernel').swallow(err, 'workflow_dispatch#evaluateReviewFile', { fatal: true });
    status.review_evaluation_error = err instanceof Error ? err.message : String(err);
    return false;
  }
}

function _evaluateFallbackReview(status: WorkflowStatusLike): boolean {
  if (_isAkatsukiSkipped(status)) return false;
  const review = (status.review || {}) as Record<string, unknown>;
  const confidence = review.confidence !== undefined ? review.confidence : (review.confidence_score !== undefined ? review.confidence_score : 0);
  const confidencePass = typeof confidence === 'number' && !isNaN(confidence) && confidence >= MINIMUM_CONFIDENCE;
  const categoriesPass = _checkCategoriesPass(review.categories);
  const aiSlopFindings = review.ai_slop_findings;
  const aiSlopPass = review.ai_slop_clean === true
    && typeof aiSlopFindings === 'number' && !isNaN(aiSlopFindings) && aiSlopFindings === 0;
  const advisorPass = _checkAdvisorPass(review, status);
  const akatsukiGate = status.akatsuki_gate || status.akatsuki_final_gate;
  const akatsukiGatePass = _isRecognizedPassingAkatsukiGate(akatsukiGate);

  return Boolean(
    review.approved === true && advisorPass && confidencePass && aiSlopPass &&
    categoriesPass && akatsukiGatePass && ((status.tasks || []) as WorkflowTaskLike[]).every(t => t.status === 'completed')
  );
}

export function workflowReviewApproved(taskDir: string, status: WorkflowStatusLike): boolean {
  const tasks = _ensureStatusTasks(status);
  if (!_checkTasksClean(tasks)) return false;

  const fileApproval = _evaluateReviewFile(taskDir, status, tasks);
  if (fileApproval !== null) return fileApproval;

  return _evaluateFallbackReview(status);
}

module.exports = {
  runAislopGate,
  workflowDispatch,
  workflowDispatchCompleted,
  workflowReviewApproved
};
