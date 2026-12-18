'use strict';

const fs = require('fs');
const path = require('path');
const { loadWorkflowStatus, saveWorkflowStatus } = require('../../workflow_common') as typeof import('../../workflow_common');
const { runAislopGate } = require('../../workflow_dispatch') as { runAislopGate: typeof import('../../workflow_dispatch').runAislopGate };
const { applyGate2Choice, buildGate2Prompt, parseGateChoice } = require('../../workflow_gates') as typeof import('../../workflow_gates');
const sdlcManager = require('../../../workflow/kage-reviewer/sdlc_manager') as typeof import('../../../workflow/kage-reviewer/sdlc_manager');
const { superviseLifecycleStage } = require('../../../workflow/kage-reviewer/advisor_monitor') as { superviseLifecycleStage: typeof import('../../../workflow/kage-reviewer/advisor_monitor').superviseLifecycleStage };
const { runAkatsukiFinalGate, _evaluateAkatsukiReview } = require('../../../workflow/akatsuki/workflows') as typeof import('../../../workflow/akatsuki/workflows');
const { finalizeNodeResult } = require('../budget') as { finalizeNodeResult: typeof import('../budget').finalizeNodeResult };
const { DEFAULT_LAB_NAME } = require('../../../workflow/akatsuki/lab') as typeof import('../../../workflow/akatsuki/lab');
const { syncTodoAndWalkthrough } = require('../../todo_walkthrough_sync') as { syncTodoAndWalkthrough: typeof import('../../todo_walkthrough_sync').syncTodoAndWalkthrough };
const { inspectStandaloneFrontendUiGate } = require('../../report_deliverable_gates') as typeof import('../../report_deliverable_gates');
const { enforceOrInitializeTaskLanguageContract } = require('../../language_contract_boundary') as typeof import('../../language_contract_boundary');

type AnyRec = Record<string, any>;

function _attachTodoSync(status: AnyRec, state: AnyRec, taskDir: string, payload: AnyRec): AnyRec {
  const todoSync = syncTodoAndWalkthrough(status, { client: state.client || status.client || '', taskDir });
  if (taskDir) saveWorkflowStatus(taskDir, status);
  const langFields = status.language_contract
    ? {
        ...(typeof status.original_prompt === 'string' ? { originalPrompt: status.original_prompt } : {}),
        ...(typeof status.original_prompt_hash === 'string' ? { originalPromptHash: status.original_prompt_hash } : {}),
        languageContract: status.language_contract
      }
    : {};
  return {
    ...payload,
    ...langFields,
    todos: todoSync.todos,
    walkthrough_steps: todoSync.walkthrough_steps,
    client_todo_directive: todoSync.client_todo_directive,
  };
}

function _pauseAtGate2(
  status: AnyRec,
  state: AnyRec,
  taskDir: string,
  rootId: string,
  confidence: number,
  gateError: string | null = null
): AnyRec {
  status.phase = 'review';
  status.hitl_gate = 'pending_human_signoff';
  const prompt = buildGate2Prompt(status, taskDir, rootId, {
    confidence,
    report: status.report,
    ...(state.client ? { client: String(state.client) } : {})
  });
  const payload = _attachTodoSync(status, state, taskDir, {
    status,
    phase: 'review',
    confidence,
    delegationPending: false,
    hitlPending: true,
    hitlStage: 'gate2',
    ...(gateError ? { hitlChoice: null, hitlRefinement: null, gateError } : {}),
    gateVerdict: 'pending_signoff',
    result: prompt,
  });
  return finalizeNodeResult(state, payload, 'node_complete', {
    selfResume: true,
    selfNode: 'node_review',
    source: gateError ? { gate2Error: gateError } : prompt,
  });
}

function createPassResult(status: AnyRec, taskDir: string, state: AnyRec, payload: unknown): AnyRec {
  status.human_signed_off = true;
  status.hitl_gate = null;
  status.phase = 'done';
  status.gateVerdict = 'pass';

  const resPayload = _attachTodoSync(status, state, taskDir, {
    status,
    phase: 'done',
    gateVerdict: 'pass',
    delegationPending: false,
    hitlPending: false,
    hitlStage: null,
    hitlChoice: null,
    hitlRefinement: null,
  });
  return finalizeNodeResult(state, resPayload, 'node_complete', { source: payload });
}

const AKATSUKI_VERDICTS = Object.freeze(['passed', 'blocked', 'failed', 'error', 'skipped_violation', 'not_applicable']);

/** A cached gate is only meaningful when it names a verdict this gate understands. */
function isRecognizedAkatsukiGate(gate: unknown): boolean {
  if (!gate || typeof gate !== 'object') return false;
  if (!AKATSUKI_VERDICTS.includes((gate as AnyRec).decision)) return false;
  if (typeof (gate as AnyRec).passed !== 'boolean') return false;
  return true;
}

function _evaluateAkatsukiPreGate(state: AnyRec, status: AnyRec, projectPath: string, taskDir: string): { akatsukiGate: AnyRec; akatsukiPassed: boolean } {
  // A cached review may arrive in either shape: the raw blue-team report
  // (`akatsuki_review`, uses `gate_decision`) or the normalized gate
  // (`akatsuki_gate`, uses `decision`). Reading either verbatim and then testing
  // `decision` silently treated a BLOCKED review as a pass (fail-open). Keep the
  // presence info but always normalize through _evaluateAkatsukiReview.
  const cachedReview = state.akatsukiReview || status.akatsuki_review || null;
  // `akatsuki_gate` is what execute persists as the authoritative normalized verdict;
  // `akatsuki_final_gate` is the same shape under a different key. Both outrank a raw report.
  const cachedGate = state.akatsukiGate || status.akatsuki_gate || status.akatsuki_final_gate || null;
  let akatsukiGate: AnyRec | null = null;
  if (cachedGate) {
    // A cached object is only trusted when it carries a recognizable verdict. An
    // empty/partial object would otherwise satisfy the permissive pass check below
    // (`undefined !== false`), turning missing security evidence into a pass.
    akatsukiGate = isRecognizedAkatsukiGate(cachedGate)
      ? cachedGate as AnyRec
      : {
          decision: 'error',
          mode: 'blue',
          passed: false,
          error: `Unrecognized cached Akatsuki gate shape: ${JSON.stringify(cachedGate).slice(0, 200)}`,
        };
  } else if (cachedReview) {
    try {
      akatsukiGate = _evaluateAkatsukiReview(cachedReview, DEFAULT_LAB_NAME);
    } catch (err) {
      // Unreadable security evidence must not authorize delivery.
      akatsukiGate = {
        decision: 'error',
        mode: 'blue',
        passed: false,
        error: `Malformed cached Akatsuki review: ${(err as Error).message}`,
      };
    }
  }
  if (!akatsukiGate && taskDir) {
    const reviewFile = path.join(taskDir, 'akatsuki_review.json');
    if (fs.existsSync(reviewFile)) {
      try {
        akatsukiGate = _evaluateAkatsukiReview(JSON.parse(fs.readFileSync(reviewFile, 'utf8')), DEFAULT_LAB_NAME);
      } catch (err) {
        akatsukiGate = {
          decision: 'error',
          mode: 'blue',
          passed: false,
          error: `Malformed Akatsuki review artifact: ${(err as Error).message}`,
        };
      }
    }
  }
  const skipRequested = Boolean(
    state.skipAkatsukiGate ||
    status.skip_akatsuki_gate ||
    status.skip_akatsuki_blue_mode === true ||
    status.akatsuki_skipped === true
  );
  if (skipRequested) {
    akatsukiGate = {
      decision: 'skipped_violation',
      mode: 'blue',
      passed: false,
      error: 'Akatsuki Blue Mode was explicitly skipped before Kage Review Gate (fail-closed violation).',
    };
    status.akatsuki_final_gate = akatsukiGate;
    status.blue_mode_before_kage_verified = false;
  } else if (!akatsukiGate) {
    try {
      akatsukiGate = runAkatsukiFinalGate(projectPath, status, { taskDir });
    } catch (err) {
      akatsukiGate = {
        decision: 'error',
        mode: 'blue',
        passed: false,
        error: (err as Error).message,
      };
      status.akatsuki_final_gate = akatsukiGate;
    }
  }
  const akatsukiPassed = Boolean(
    !skipRequested &&
    akatsukiGate &&
    isRecognizedAkatsukiGate(akatsukiGate) &&
    akatsukiGate.passed === true &&
    (akatsukiGate.decision === 'passed' || akatsukiGate.decision === 'not_applicable')
  );
  if (akatsukiPassed) {
    status.blue_mode_before_kage_verified = true;
  }
  return { akatsukiGate, akatsukiPassed };
}

/**
 * Delegation integrity: review may only judge work that subagents actually
 * reported. Without this guard the graph raised Gate 2 "Delivery Sign-Off" on
 * tasks that were still `pending` with `completed_dispatches: []` — the main
 * agent had executed nothing, yet the task looked ready to ship.
 * @returns {object|null} the dispatch result when work is still pending
 */
function _delegationGuard(state: AnyRec, status: AnyRec, taskDir: string): AnyRec | null {
  const pendingTasks = (status.tasks || []).filter((t: AnyRec) => t.status !== 'completed');
  if (pendingTasks.length === 0) return null;
  status.phase = 'execute';
  status.hitl_gate = null;
  if (taskDir) saveWorkflowStatus(taskDir, status);

  const pendingSpawns = pendingTasks
    .filter((t: AnyRec) => t.status === 'spawn_pending' && (t.spawn_directive || t.result?.cli_fallback || t.spawn_error || t.result?.spawn_error))
    .map((t: AnyRec) => ({
      task_id: t.id,
      agent: t.agent || null,
      spawn_state: t.spawn_state || 'directive_only',
      spawn_directive: t.spawn_directive || null,
      cli_fallback: t.result?.cli_fallback || t.result?.spawn_error?.cli_fallback || null,
      spawn_error: t.spawn_error || t.result?.spawn_error || null,
      ...(t.result?.reason ? { rejection_reason: t.result.reason } : {})
    }));
  const payload = {
    status,
    phase: 'execute',
    hitlPending: false,
    hitlStage: null,
    delegationPending: true,
    pending_task_ids: pendingTasks.map((t: AnyRec) => t.id),
    // A slice the MCP runner only prepared a directive for has to be spawned by
    // the client. Without handing the directive back here the run bounced
    // dispatch -> review with no way to see what was waiting on it.
    spawn_pending: pendingSpawns.length > 0 ? pendingSpawns : undefined,
    error: null,
  };
  return finalizeNodeResult(state, payload, 'node_dispatch', {
    resumeNode: 'node_dispatch',
    source: { delegationPending: true, pending: payload.pending_task_ids, spawnPending: pendingSpawns.length },
  });
}

/**
 * Re-run the slop gate on every review pass. Confidence must reflect the code
 * as it is now; caching it meant a run that started below 98% remediated 7 times
 * against a frozen score and could never recover, even after the code was fixed.
 * @returns {boolean} true when the gate ran enforced-but-bypassed for a test run
 */
async function _applySlopGate(projectPath: string, status: AnyRec): Promise<boolean> {
  let aislopTestBypass = false;
  try {
    const gateRes = await runAislopGate(projectPath, status, { async: true, gateStage: 'final' });
    if (gateRes && gateRes.enforced === false && gateRes.ok === true) {
      aislopTestBypass = true;
    }
    if (gateRes && gateRes.score !== undefined) {
      // The score just measured IS the confidence; leaving a stale value here made
      // a run that started below 98% remediate against a frozen number.
      status.confidence = gateRes.score;
      status.ai_slop_findings = (Array.isArray(gateRes.findings) ? gateRes.findings : []).length;
      status.ai_slop_clean = gateRes.pass;
    } else if (gateRes && gateRes.pass === false) {
      status.ai_slop_clean = false;
      status.confidence = 0;
      status.ai_slop_findings = Math.max(1, (Array.isArray(gateRes.findings) ? gateRes.findings : []).length);
    }
  } catch (err) {
    // Fail closed if the AI-slop gate crashes: an unscored/errored audit cannot pass review.
    status.ai_slop_clean = false;
    status.confidence = 0;
    status.ai_slop_findings = Math.max(1, status.ai_slop_findings || 0);
    status.ai_slop_error = err && (err as Error).message ? (err as Error).message : String(err);
  }
  return aislopTestBypass;
}

function _recordReviewCircuitOpen(rootId: string, status: AnyRec): void {
  if (!rootId) return;
  try {
    if (!sdlcManager.getTask(rootId)) return;
    sdlcManager.updateTask(rootId, {
      status: 'circuit_open',
      remediation_count: Number(status.remediation_cycles || status.slop_cycles || 0),
      evidence: { circuit_breaker_tripped: true, gate2_blocked: true }
    });
  } catch (err) {
    require('@konoha/kernel').swallow(err, 'langgraph:review:circuitOpenUpdate');
  }
}

function _buildRemediateOutcome(
  state: AnyRec,
  status: AnyRec,
  taskDir: string,
  diag: { confidence: number; slopFindings: number; akatsukiGate: AnyRec; akatsukiPassed: boolean; uiPassed: boolean }
): AnyRec {
  status.phase = 'remediate';
  status.gateVerdict = 'remediate';
  if (!diag.akatsukiPassed) {
    status.remediation_reason = diag.akatsukiGate?.decision === 'skipped_violation'
      ? 'akatsuki_blue_mode_skipped'
      : 'akatsuki_blue_mode_failed';
  } else if (!diag.uiPassed) {
    status.remediation_reason = 'jonin_ui_gate_failed';
  }
  const payload = _attachTodoSync(status, state, taskDir, {
    status,
    phase: 'remediate',
    confidence: diag.confidence,
    akatsukiPassed: diag.akatsukiPassed,
    uiPassed: diag.uiPassed,
    gateVerdict: 'remediate',
    delegationPending: false,
    hitlPending: false,
    hitlStage: null,
  });
  return finalizeNodeResult(state, payload, 'node_remediate', {
    source: {
      verdict: 'remediate',
      confidence: diag.confidence,
      slopFindings: diag.slopFindings,
      akatsukiPassed: diag.akatsukiPassed,
      uiPassed: diag.uiPassed
    },
  });
}

function _resolveGate2ChoiceResult(
  state: AnyRec,
  status: AnyRec,
  taskDir: string,
  rootId: string,
  confidence: number
): AnyRec {
  const choiceObj = parseGateChoice(state.hitlChoice, state.hitlRefinement);
  const g2Res = applyGate2Choice(choiceObj, status, taskDir, sdlcManager);
  if (g2Res && g2Res.signed_off) {
    return createPassResult(status, taskDir, state, g2Res);
  }
  if (g2Res && g2Res.blocked) {
    const blockErr = (typeof g2Res.error === 'string' && g2Res.error) || 'Advisor remediation limit exceeded (7 cycles). Manual developer intervention required.';
    status.phase = 'error';
    status.gateVerdict = 'circuit_open';
    status.hitl_gate = null;
    _recordReviewCircuitOpen(rootId, status);
    const payload = _attachTodoSync(status, state, taskDir, {
      status,
      phase: 'error',
      gateVerdict: 'circuit_open',
      circuitOpen: true,
      circuitState: 'OPEN',
      delegationPending: false,
      hitlPending: false,
      hitlStage: null,
      hitlChoice: null,
      hitlRefinement: null,
      error: blockErr,
    });
    return finalizeNodeResult(state, payload, 'node_error', {
      source: { verdict: 'blocked', choiceObj, g2Res },
    });
  }
  if (g2Res && g2Res.remediation) {
    status.phase = 'remediate';
    status.gateVerdict = 'remediate';
    status.hitl_gate = null;
    const payload = _attachTodoSync(status, state, taskDir, {
      status,
      phase: 'remediate',
      gateVerdict: 'remediate',
      delegationPending: false,
      hitlPending: false,
      hitlStage: null,
      hitlChoice: null,
      hitlRefinement: null,
    });
    return finalizeNodeResult(state, payload, 'node_remediate', {
      source: { verdict: 'remediate', choiceObj, g2Res },
    });
  }
  const g2Err = (g2Res && typeof g2Res.error === 'string' && g2Res.error) || 'Invalid Gate 2 Delivery Sign-Off choice.';
  return _pauseAtGate2(status, state, taskDir, rootId, confidence, g2Err);
}

function _resolveAutoSignoffVerdict(
  state: AnyRec,
  status: AnyRec,
  rootRecord: AnyRec | null,
  rootEvidence: AnyRec | null
): { passed: boolean; autoSignoffActive: boolean } {
  const isSignedOffInDb = Boolean(rootRecord && rootRecord.status === 'completed' && rootEvidence && rootEvidence.gate2_verdict === 'signed_off');
  const envHitl = String(process.env.KONOHA_HITL_MODE || '').trim().toLowerCase();
  const isDirectSubagent = status.invocation_mode === 'direct_subagent' || state.invocationMode === 'direct_subagent';
  const explicitProjectPath = state.projectPath || status.project_path || null;
  if (!status.hitl_mode && explicitProjectPath && !isDirectSubagent) {
    try {
      const cfg = sdlcManager.getProjectSdlcConfig(String(explicitProjectPath)) as { hitl_mode?: string };
      if (cfg.hitl_mode) status.hitl_mode = cfg.hitl_mode;
    } catch (err) {
      require('@konoha/kernel').swallow(err, 'langgraph:review:projectSdlcConfig');
    }
  }
  const hitlEnforced = Boolean(
    envHitl === 'enabled' ||
    status.hitl_mode === 'enabled' ||
    (!isDirectSubagent && explicitProjectPath && sdlcManager.hasExplicitHitlEnabled(explicitProjectPath))
  );
  // YOLO (hitl_mode=disabled) skips Gate 2; KONOHA_HITL_MODE=enabled above still
  // forces it, and direct-subagent dispatch keeps its existing behaviour.
  const yoloActive = !hitlEnforced && String(status.hitl_mode || '').trim().toLowerCase() === 'disabled';
  const autoSignoffActive = hitlEnforced
    ? false
    : Boolean(state.autoSignoff || status.auto_signoff || isDirectSubagent || yoloActive);
  return {
    passed: Boolean(status.human_signed_off || isSignedOffInDb || autoSignoffActive),
    autoSignoffActive
  };
}

export async function reviewNode(state: AnyRec): Promise<AnyRec> {
  const taskDir = state.taskDir || '';
  if (taskDir) fs.mkdirSync(taskDir, { recursive: true });
  const status = (loadWorkflowStatus(taskDir) || state.status || {}) as AnyRec;
  enforceOrInitializeTaskLanguageContract({ status, state, contextLabel: 'reviewNode', allowAutoInit: true });
  const rootId = (typeof status.task_id === 'string' && status.task_id) || path.basename(taskDir) || process.env.KONOHA_TASK_ID || state.threadId;
  const projectPath = state.projectPath || status.project_path || process.cwd();

  const delegationBlocked = _delegationGuard(state, status, taskDir);
  if (delegationBlocked) return delegationBlocked;

  const aislopTestBypass = await _applySlopGate(projectPath, status);
  const rootRecord = sdlcManager.getTask(rootId);
  const rootEvidence = (rootRecord && rootRecord.evidence && typeof rootRecord.evidence === 'object') ? rootRecord.evidence : null;
  const storedConfidence = rootEvidence && typeof rootEvidence.confidence === 'number' ? rootEvidence.confidence : undefined;
  if (status.confidence === undefined && storedConfidence !== undefined) {
    status.confidence = storedConfidence;
  }

  const { akatsukiGate, akatsukiPassed } = _evaluateAkatsukiPreGate(state, status, projectPath, taskDir);
  const uiAudit = projectPath ? inspectStandaloneFrontendUiGate(projectPath) : null;
  const uiPassed = uiAudit ? Boolean(uiAudit.passed) : true;
  if (uiAudit) status.ui_gate = uiAudit;

  const confidence = status.confidence !== undefined ? status.confidence : (aislopTestBypass ? 100 : 0);
  // Persist the number the gate actually judged: the sign-off response reads it
  // back from the saved status, and an unscored run must not report `undefined`.
  status.confidence = confidence;
  const slopFindings = status.ai_slop_findings || 0;
  const isSlopClean = status.ai_slop_clean !== false && slopFindings === 0;
  const activeSlice = Array.isArray(status.tasks)
    ? ((status.tasks as AnyRec[]).find((t) => t && (t.advisor_interrupted === true || t.status !== 'completed'))
      || (status.tasks as AnyRec[])[status.tasks.length - 1]
      || null)
    : null;
  const advisorReview = superviseLifecycleStage('review', {
    status, taskDir, projectPath, client: state.client || status.client,
    goal: status.prompt || state.prompt || '', plan: status.plan || state.plan || '', todos: status.tasks || [],
    ...(activeSlice && activeSlice.agent ? { targetAgent: String(activeSlice.agent) } : {})
  });

  if (confidence < 98 || !isSlopClean || !advisorReview.approved || !akatsukiPassed || !uiPassed) {
    return _buildRemediateOutcome(state, status, taskDir, { confidence, slopFindings, akatsukiGate, akatsukiPassed, uiPassed });
  }

  const isGate2Pending = Boolean(
    !status.human_signed_off && (
      state.hitlStage === 'gate2' || status.hitl_gate === 'pending_human_signoff' ||
      status.hitl_gate === 'delivery_signoff' || status.hitl_gate === 'Gate 2 (Delivery Sign-Off)' ||
      status.phase === 'delivery_signoff'
    )
  );
  if (state.hitlChoice && isGate2Pending) {
    return _resolveGate2ChoiceResult(state, status, taskDir, rootId, confidence);
  }

  const signoff = _resolveAutoSignoffVerdict(state, status, rootRecord, rootEvidence);
  if (signoff.passed) {
    return createPassResult(status, taskDir, state, { verdict: 'pass', auto_signoff: signoff.autoSignoffActive });
  }
  return _pauseAtGate2(status, state, taskDir, rootId, confidence);
}

module.exports = { reviewNode };
