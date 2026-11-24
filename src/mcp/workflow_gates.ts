// @ts-nocheck — recovered verbatim from the last committed JS implementation after the
// aislop auto-fix corrupted this module. Re-type it in a dedicated batch; do not extend it.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { saveWorkflowStatus, cleanupTransientScratchFiles, loadWorkflowStatus } = require('./workflow_common');
const { extractModifiedFiles, formatTaskSummary } = require('./workflow_completion_helpers');
const { syncTodoAndWalkthrough } = require('./todo_walkthrough_sync');
const { buildPickerBinding } = require('./hitl_picker');
const { slicePreservingHeadMiddleTail } = require('../context_budget');
const { resolveDynamicInputQuota, captureLangGraphCompactionState } = require('../context_compaction');
const {
  PLAN_ARTIFACT_NAME,
  resolveGate1Plan,
  buildPlanSections,
  taskSummaryLine: _taskSummaryLine,
  collectValidationEvidence,
  buildDeliveryRisks
} = require('./gate_payload');
// Layout-invariant: `src/mcp` is mirrored flat into `~/.konoha/mcp`, where
// `../../bin` escapes to `~/bin` and does not exist.
const { getConfigValue } = require('../config_access');
const UI_PORT = getConfigValue('ui_port');

/**
 * Loopback base for the picker page. The page lives under `/api/v1/`, so it
 * inherits the API's token check instead of being an unauthenticated page
 * that can approve work.
 */
function options_baseUrl() {
  return `http://127.0.0.1:${UI_PORT}`;
}

function compactPostApprovalContext(resolvedTaskDir, status = {}, options = {}) {
  const preBytes = Buffer.byteLength(JSON.stringify({
    plan: status.plan || '',
    findings: status.findings || '',
    exploration_evidence: status.exploration_evidence || '',
    history: status.history || []
  }), 'utf8');

  const rawPlan = String(status.plan || '').trim();
  const compactPlanSummary = slicePreservingHeadMiddleTail(rawPlan, 1800, { markerLabel: 'compacted after Gate 1 approval' });

  if (rawPlan.length > 1800) {
    status.plan_full_length = rawPlan.length;
    status.plan = compactPlanSummary;
  }
  if (status.findings && String(status.findings).length > 600) {
    status.findings = slicePreservingHeadMiddleTail(String(status.findings), 600, { markerLabel: 'compacted' });
  }
  if (status.exploration_evidence && String(status.exploration_evidence).length > 600) {
    status.exploration_evidence = slicePreservingHeadMiddleTail(String(status.exploration_evidence), 600, { markerLabel: 'compacted' });
  }

  const projPath = options.projectPath || status.project_path || process.cwd();
  const sessId = options.sessionId || status.session_id || 'default';
  const quotaTokens = resolveDynamicInputQuota({ explicitQuota: options.agentInputTokenQuota });

  const postBytes = Buffer.byteLength(JSON.stringify({
    plan: status.plan || '',
    findings: status.findings || '',
    exploration_evidence: status.exploration_evidence || '',
    history: status.history || []
  }), 'utf8');

  const observedInputTokens = Math.ceil(preBytes / 3.5);
  const capture = captureLangGraphCompactionState({
    taskDir: resolvedTaskDir || '',
    projectPath: projPath,
    sessionId: sessId,
    agent: status.assigned_agent || 'sannin',
    task: status.prompt || '',
    taskId: status.task_id || (resolvedTaskDir ? path.basename(resolvedTaskDir) : ''),
    todos: status.tasks || [],
    work: status.plan || '',
    latestCondition: compactPlanSummary,
    quotaTokens,
    observedInputTokens,
    trigger: 'gate1_approval',
    status
  });

  const summary = {
    compacted: true,
    compacted_at: new Date().toISOString(),
    backend: 'langgraph_state',
    bytes_before: preBytes,
    bytes_after: postBytes,
    bytes_saved: Math.max(0, preBytes - postBytes),
    compact_trigger: 'gate1_approval',
    agent_input_token_quota: quotaTokens,
    auto_continue: true,
    thread_id: capture.thread_id,
    checkpoint_ns: capture.checkpoint_ns,
    checkpoint_id: capture.checkpoint_id || null,
    preserved_anchors: ['head', 'middle', 'tail'],
    client_compact_directive: 'Context compacted after Gate 1 approval. Proceed directly with TodoWrite/task_boundary execution.'
  };
  status.compaction = summary;
  if (resolvedTaskDir) {
    saveWorkflowStatus(resolvedTaskDir, status);
  }
  return summary;
}

const GATE1_CHOICES = [
  'Compact and approve',
  'Reject and Regenerate PLAN'
];

const GATE1_REFINE_LABEL = 'Input Refine PLAN';

const GATE2_CHOICES = [
  'Compact and approve',
  'Remediation'
];

// Universal escape hatch rendered on EVERY HITL gate so a human is never boxed
// into the numbered options. Submitting this option returns free-text that is
// routed to the matching verdict (refine at Gate 1, remediation at Gate 2).
const CUSTOM_CHOICE_LABEL = 'Input your own choice';

/**
 * Render gate options as a pick-one list where the label IS the input — a human
 * replies with the option text (or its number) instead of counting options.
 */
function renderChoiceList(labels) {
  return labels.map((label, i) => `${i + 1}. ${label}`).join('\n');
}

/**
 * Single source of truth for the structured payload both HITL gates return as
 * `interactive_prompt`; each gate supplies its own label, question, choices and
 * options. Key order here IS the emitted JSON key order.
 */
const OPTIONAL_PAYLOAD_KEYS = [
  'plan', 'plan_path', 'plan_sections', 'plan_source',
  'implemented', 'modified_files', 'completed_work',
  'validation_evidence', 'risks', 'report_path'
];

function buildPromptPayload({
  gate,
  gateName,
  title,
  question,
  choices,
  options,
  ...extras
}) {
  const payload = {
    gate,
    gate_name: gateName,
    title,
    question,
    input_mode: 'reply_with_option_label',
    choices,
    refinement_option: CUSTOM_CHOICE_LABEL
  };
  for (const key of OPTIONAL_PAYLOAD_KEYS) {
    if (extras[key] !== undefined) payload[key] = extras[key];
  }
  payload.options = options;
  return payload;
}

function _resolvePickerClient(options = {}) {
  if (options.client) return options.client;
  try {
    const { getActiveClient } = require('./runtime_state');
    const active = typeof getActiveClient === 'function' ? getActiveClient() : null;
    if (active) return active;
  } catch (_) { /* detection is best-effort; the binding falls back to web_picker */ }
  return null;
}

function _serializeHitlPromptEnvelope(baseFields, { stage, gateName, choices, status, resolvedTaskDir, taskId, message, promptPayload, client }) {
  const syncBundle = syncTodoAndWalkthrough(status, { taskDir: resolvedTaskDir });
  const picker = buildPickerBinding(promptPayload, {
    client: _resolvePickerClient({ client }),
    taskDir: resolvedTaskDir,
    baseUrl: options_baseUrl()
  });
  return JSON.stringify({
    ...baseFields,
    hitl_gate: gateName,
    hitl_gate_meta: {
      stage,
      gate_name: gateName,
      required: true,
      choices,
      resume_tool: 'sannin',
      resume_example: { task_dir: resolvedTaskDir, choice: '1. Compact and approve' }
    },
    task_id: taskId,
    message,
    interactive_prompt: promptPayload,
    picker,
    todos: syncBundle.todos,
    walkthrough_steps: syncBundle.walkthrough_steps,
    client_todo_directive: syncBundle.client_todo_directive,
    task_dir: resolvedTaskDir
  });
}

/**
 * Gate 1 is the only moment the approved plan exists as text before execution.
 * Persist the compiled plan as the authoritative plan.md artifact next to
 * `final_report.md` so it survives compaction and the approver can open it.
 *
 * Task dirs are shared with clients, so `plan.md` may be pre-created by someone
 * else — possibly as a symlink or a hard link to a file outside the task dir.
 * Validation-by-path alone is racy, so two rules apply: an existing artifact is
 * only accepted after the opened descriptor proves it is the same regular,
 * singly linked file that was inspected, and the new text is written to a fresh
 * inode that is then renamed over `plan.md`. A rename replaces the directory
 * entry without following it, so even a link that slipped past inspection can
 * never carry the bytes into another file.
 * Write failures must never block the gate itself.
 */

/** True when `plan.md` is absent or a regular, singly linked file we may replace. */
function _isReplaceableArtifact(planPath, nofollow) {
  let before;
  try {
    before = fs.lstatSync(planPath);
  } catch (err) {
    if (err.code === 'ENOENT') return true;
    throw err;
  }
  // lstat does not follow the final component, so a symlink — dangling or not —
  // and a directory or device all fail here instead of being written through.
  if (!before.isFile()) return false;
  const fd = fs.openSync(planPath, fs.constants.O_WRONLY | nofollow);
  try {
    const opened = fs.fstatSync(fd);
    // Opening by path can land on a different inode than lstat inspected (a
    // swap in between), so the descriptor has to prove its identity. O_NOFOLLOW
    // makes the open itself refuse a link where the platform supports it; the
    // inode comparison covers platforms that do not.
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) return false;
    // A reported inode of 0 is not an identity, and without O_NOFOLLOW nothing
    // else proves the descriptor is the inspected file.
    if (!nofollow && (before.ino === 0 || opened.ino === 0)) return false;
    // A hard link shares the inode, so every check above still passes while a
    // truncate would land in a file outside the task dir. The artifact is only
    // ever created singly linked, so a second name belongs to someone else.
    // Refusing is the conservative choice; the rename below would be safe even
    // where a filesystem under-reports this count.
    return opened.nlink === 1;
  } finally {
    fs.closeSync(fd);
  }
}

/** Write `text` to a fresh inode and rename it over `planPath`. */
function _replacePlanArtifact(planPath, text) {
  const tmpPath = `${planPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const fd = fs.openSync(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o644);
  try {
    fs.writeFileSync(fd, text, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmpPath, planPath);
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch (_) { /* temp file already gone */ }
    throw err;
  }
}

function writePlanArtifact(resolvedTaskDir, planText) {
  const text = String(planText === undefined || planText === null ? '' : planText);
  if (!resolvedTaskDir || !text.trim()) return null;
  const nofollow = fs.constants.O_NOFOLLOW || 0;
  try {
    fs.mkdirSync(resolvedTaskDir, { recursive: true });
    // Canonicalize after creation so a directory symlink resolves to the real
    // task dir and the artifact can never be placed relative to a link.
    const taskDir = fs.realpathSync(resolvedTaskDir);
    const planPath = path.join(taskDir, PLAN_ARTIFACT_NAME);
    if (!_isReplaceableArtifact(planPath, nofollow)) return null;
    _replacePlanArtifact(planPath, text);
    return planPath;
  } catch (_) {
    return null;
  }
}

function buildGate1Prompt(status, resolvedTaskDir, rootTaskId, planContent, options = {}) {
  const resolved = resolveGate1Plan(status, resolvedTaskDir, planContent);
  const planText = resolved.content;
  const planPath = writePlanArtifact(resolvedTaskDir, planText) || (resolved.source === PLAN_ARTIFACT_NAME ? path.join(fs.realpathSync(resolvedTaskDir), PLAN_ARTIFACT_NAME) : null);
  const planSections = buildPlanSections(planText);
  const choices = [...GATE1_CHOICES, CUSTOM_CHOICE_LABEL];
  const promptPayload = buildPromptPayload({
    gate: 'gate_1',
    gateName: 'Gate 1 (Plan Approval)',
    title: 'Gate 1: Action Plan Approval Required',
    question: 'Action plan compiled. Execution paused awaiting human plan approval (Gate 1). How would you like to proceed?',
    choices,
    plan: planText,
    plan_path: planPath,
    plan_sections: planSections,
    plan_source: resolved.source,
    options: [
      {
        id: '1',
        label: GATE1_CHOICES[0],
        action: 'approve',
        description: 'Approve the action plan and advance directly to Phase 2 (Foundation & Tooling).'
      },
      {
        id: '2',
        label: GATE1_CHOICES[1],
        action: 'regenerate',
        description: 'Reject the action plan and instruct Kage to regenerate the Phase 1 action plan.'
      },
      {
        id: CUSTOM_CHOICE_LABEL,
        label: CUSTOM_CHOICE_LABEL,
        action: 'refine',
        accepts_text: true,
        description: 'Type any custom instruction (e.g. "use Postgres instead of SQLite"). It is applied as refinement guidance and the plan is regenerated.'
      }
    ]
  });

  const message = 'Action plan compiled. Execution paused awaiting human plan approval (Gate 1).\n' +
    (planPath ? `\nFull plan written to ${planPath}\n\n${String(planText).trim()}\n` : '\n' + String(planText).trim() + '\n') +
    '\nReply with the option label (or its number):\n' +
    renderChoiceList(choices) +
    '\n\nChoosing "' + CUSTOM_CHOICE_LABEL + '" lets you type any instruction, e.g.: ' +
    CUSTOM_CHOICE_LABEL + ': use Postgres instead of SQLite';

  return _serializeHitlPromptEnvelope(
    { status: 'pending_plan_approval', phase: 'plan_approval', gate: 'gate_1', plan: planText, plan_path: planPath, plan_sections: planSections, plan_source: resolved.source, tasks: status.tasks || [] },
    { stage: 'gate1', gateName: 'Gate 1 (Plan Approval)', choices, status, resolvedTaskDir, taskId: rootTaskId, message, promptPayload, client: options.client }
  );
}

function buildGate2Prompt(status, resolvedTaskDir, rootId, options = {}) {
  const confidenceVal = options.confidence !== undefined ? options.confidence : 100;
  const reportPath = options.report;
  const finalReport = reportPath || status?.report || '';
  // Gate 2 asks a human to accept shipped work. Enumerate what actually landed
  // so the approval is about the delivery, not only the confidence number.
  const tasks = Array.isArray(status && status.tasks) ? status.tasks : [];
  const doneTasks = tasks.filter(t => {
    const s = String((t && t.status) || '').toLowerCase();
    return s === 'completed' || s === 'done';
  });
  const implemented = formatTaskSummary(doneTasks) || 'No completed tasks recorded.';
  const modifiedFiles = extractModifiedFiles(doneTasks);
  const fileList = modifiedFiles.length > 0 ? modifiedFiles.map(f => `- ${f}`).join('\n') : '- none reported';
  const completedWork = doneTasks.map((t) => ({
    id: t.id || 'unknown',
    agent: t.agent || 'agent',
    task: t.task || '',
    summary: _taskSummaryLine(t),
    files_modified: Array.isArray(t.files_modified) ? t.files_modified : []
  }));
  const validationEvidence = collectValidationEvidence(doneTasks);
  const risks = buildDeliveryRisks({ tasks, review: status && status.review, confidence: confidenceVal });
  const evidenceLines = validationEvidence
    .filter((e) => e.checks.length > 0)
    .map((e) => `- ${e.task_id} (${e.agent}): ${e.checks.join('; ')}`);
  const riskLines = risks.map((r) => `- ${r}`).join('\n');
  const choices = [...GATE2_CHOICES, CUSTOM_CHOICE_LABEL];
  const promptPayload = buildPromptPayload({
    gate: 'gate_2',
    gateName: 'Gate 2 (Delivery Sign-Off)',
    title: 'Gate 2: Delivery Sign-Off Required',
    question: `Kage review completed (${confidenceVal}% Confidence). Delivery paused awaiting human sign-off (Gate 2). How would you like to proceed?`,
    choices,
    implemented,
    modified_files: modifiedFiles,
    completed_work: completedWork,
    validation_evidence: validationEvidence,
    risks,
    report_path: finalReport || null,
    options: [
      {
        id: '1',
        label: GATE2_CHOICES[0],
        action: 'approve',
        description: 'Sign off on delivery and conclude task execution.'
      },
      {
        id: '2',
        label: GATE2_CHOICES[1],
        action: 'remediation',
        description: 'Reject delivery and dispatch remediation task to Anbu/Jonin with Kage findings.'
      },
      {
        id: CUSTOM_CHOICE_LABEL,
        label: CUSTOM_CHOICE_LABEL,
        action: 'remediation',
        accepts_text: true,
        description: 'Type any custom remediation instruction (e.g. "add integration tests for the upload path"). It is dispatched to Anbu/Jonin as the fix brief.'
      }
    ]
  });

  const message = `Kage review completed (${confidenceVal}% Confidence). Delivery paused awaiting human sign-off (Gate 2).\n\n` +
    `Implemented:\n${implemented}\n\n` +
    `Modified files:\n${fileList}\n\n` +
    `Validation evidence:\n${evidenceLines.length > 0 ? evidenceLines.join('\n') : '- none recorded'}\n\n` +
    `Risks:\n${riskLines}\n\n` +
    'Reply with the option label (or its number):\n' +
    renderChoiceList(choices) +
    '\n\nChoosing "' + CUSTOM_CHOICE_LABEL + '" lets you type the exact fix you want, e.g.: ' +
    CUSTOM_CHOICE_LABEL + ': add integration tests for the upload path';

  return _serializeHitlPromptEnvelope(
    { status: 'pending_human_signoff', phase: 'delivery_signoff', gate: 'gate_2', confidence: confidenceVal, report: finalReport, report_path: finalReport || null, implemented, modified_files: modifiedFiles, completed_work: completedWork, validation_evidence: validationEvidence, risks },
    { stage: 'gate2', gateName: 'Gate 2 (Delivery Sign-Off)', choices, status, resolvedTaskDir, taskId: rootId, message, promptPayload, client: options.client }
  );
}

/**
 * Resolve the pending HITL gate for a task dir and return the same envelope the
 * MCP prompt emits. Both the HTML picker and the JSON API render from this one
 * builder, so a field cannot exist on one surface and be missing on the other.
 * Returns null when the task dir holds no pending gate.
 */
function buildPendingGatePayload({ status, resolvedTaskDir, taskId, confidence, report } = {}) {
  if (!resolvedTaskDir) return null;
  let state = status;
  if (!state) {
    try { state = loadWorkflowStatus(resolvedTaskDir); } catch (_) { state = null; }
  }
  if (!state || typeof state !== 'object') return null;
  const pending = state.hitl_gate || state.status;
  const id = taskId || state.task_id || path.basename(resolvedTaskDir);
  if (pending === 'pending_human_signoff' || state.phase === 'delivery_signoff') {
    return JSON.parse(buildGate2Prompt(state, resolvedTaskDir, id, {
      confidence: confidence !== undefined ? confidence : Number(state.confidence) || 100,
      report: report || (typeof state.report === 'string' ? state.report : undefined)
    }));
  }
  if (pending === 'pending_plan_approval' || state.phase === 'plan_approval') {
    // Let the builder resolve the source (status -> plan.md -> tasks) so the
    // payload reports where the text really came from.
    return JSON.parse(buildGate1Prompt(state, resolvedTaskDir, id));
  }
  return null;
}

function parseGateChoice(rawInput, rawRefinement: unknown = '') {
  if (rawInput === null || rawInput === undefined) return null;

  if (typeof rawInput === 'object') {
    const candidate = rawInput.choice ?? rawInput.action ?? rawInput.gate_action ?? rawInput.gate_choice;
    const ref = rawInput.refinement ?? rawInput.feedback ?? rawInput.notes ?? rawRefinement;
    return parseGateChoice(candidate, ref);
  }

  const str = String(rawInput).trim();
  const refinementText = String(rawRefinement ?? '').trim();
  // A JSON API may send the bare action name instead of a rendered option label,
  // so one parser serves the picker, the MCP call and the web API. Approve/reject
  // reuse the numeric labels; the rest map straight to their verdict, which also
  // keeps a label from ever being re-parsed as an action (no recursion).
  const action = str.toLowerCase();
  const NUMERIC_ACTIONS = { approve: '1', sign_off: '1', reject: '2', regenerate: '2' };
  if (NUMERIC_ACTIONS[action] !== undefined) return parseGateChoice(NUMERIC_ACTIONS[action], rawRefinement);
  if (action === 'refine') return { action: 'refine', choice: 2, refinement: refinementText, raw: str };
  if (action === 'remediation') return { action: 'remediation', choice: 2, refinement: refinementText, raw: str };
  if (action === 'custom') return { action: 'custom', choice: 3, custom: true, refinement: refinementText, raw: str };
  const lower = str.toLowerCase().replace(/_/g, ' ');

  const isApprove = str === '1' ||
    lower.startsWith('1.') ||
    lower.startsWith('1 ') ||
    lower === 'approve' ||
    lower === 'compact and approve' ||
    lower.includes('compact and approve');

  if (isApprove) {
    return { action: 'approve', choice: 1, raw: str };
  }

  const isRefineExplicit = lower.startsWith('input refine plan') ||
    lower.startsWith('refine plan') ||
    lower.startsWith('refine:') ||
    lower === 'refine';

  if (isRefineExplicit) {
    const inlineNotes = str.replace(/^(?:input\s+refine\s+plan|refine\s+plan|refine:?)\s*/i, '').trim();
    const finalNotes = inlineNotes || (rawRefinement ? String(rawRefinement).trim() : '');
    return { action: 'refine', choice: 2, refinement: finalNotes, raw: str };
  }

  const isGate2Remediation = lower === 'remediation' ||
    lower.startsWith('2. remediation') ||
    lower.startsWith('2 remediation') ||
    lower === 'remediate';

  if (isGate2Remediation) {
    return { action: 'remediation', choice: 2, raw: str };
  }

  const isRejectOrRegen = str === '2' ||
    lower.startsWith('2.') ||
    lower.startsWith('2 ') ||
    lower === 'reject' ||
    lower === 'regenerate' ||
    lower.includes('reject and regenerate plan');

  if (isRejectOrRegen) {
    if (rawRefinement && String(rawRefinement).trim()) {
      return { action: 'refine', choice: 2, refinement: String(rawRefinement).trim(), raw: str };
    }
    return { action: 'regenerate', choice: 2, raw: str };
  }

  // "Input your own choice" — the escape hatch rendered on every gate. The
  // operator's text may arrive inline after the label, or via `refinement`.
  const customLabel = CUSTOM_CHOICE_LABEL.toLowerCase().replace(/_/g, ' ');
  const isCustomChoice = lower === customLabel || lower.startsWith(customLabel);
  if (isCustomChoice) {
    const inline = str.replace(/^input\s+your\s+own\s+choice\s*[:-]?\s*/i, '').trim();
    const notes = inline || (rawRefinement ? String(rawRefinement).trim() : '');
    return { action: 'custom', choice: 3, custom: true, refinement: notes, raw: str };
  }

  // Any other free text is treated as a custom choice rather than a dead end:
  // the operator typed what they wanted, so honour it instead of dropping it.
  return { action: 'custom', choice: 3, custom: true, refinement: str, raw: str };
}

function applyGate1Choice(choiceObj, status, resolvedTaskDir, sdlcManager) {
  const rootTaskId = status.task_id || path.basename(resolvedTaskDir);

  if (!choiceObj) {
    return { ok: false, error: 'Invalid or missing choice for Gate 1 Plan Approval.' };
  }

  if (choiceObj.action === 'approve') {
    status.plan_approved = true;
    status.hitl_gate = null;
    status.phase = 'execute';
    status.gate_verdict = {
      gate: 'gate_1',
      action: 'approve',
      choice: '1. Compact and approve',
      decided_at: new Date().toISOString()
    };
    const compaction = compactPostApprovalContext(resolvedTaskDir, status);
    const syncBundle = syncTodoAndWalkthrough(status, { taskDir: resolvedTaskDir });
    try {
      sdlcManager.updateTask(rootTaskId, {
        status: 'in_progress',
        evidence: {
          gate1_verdict: 'approved',
          approved_at: new Date().toISOString(),
          compaction
        }
      });
    } catch (_) { /* best-effort update */ }
    saveWorkflowStatus(resolvedTaskDir, status);
    return {
      ok: true,
      status,
      nextPhase: 'execute',
      approved: true,
      compaction,
      todos: syncBundle.todos,
      walkthrough_steps: syncBundle.walkthrough_steps,
      client_todo_directive: syncBundle.client_todo_directive
    };
  }

  if (choiceObj.action === 'regenerate' || choiceObj.action === 'refine' || choiceObj.action === 'custom') {
    status.plan_approved = false;
    status.hitl_gate = null;
    status.phase = 'plan';
    status.assigned_agent = 'kage';
    status.current_dispatch = null;
    status.plan_rejected_count = (status.plan_rejected_count || 0) + 1;

    const feedbackNotes = choiceObj.refinement || '';
    if (feedbackNotes) {
      status.plan_refinement = feedbackNotes;
    }

    try {
      sdlcManager.updateTask(rootTaskId, {
        status: 'pending_plan_approval',
        evidence: {
          gate1_verdict: 'rejected_for_regeneration',
          feedback: feedbackNotes,
          iteration: status.plan_rejected_count
        }
      });
    } catch (_) { /* best-effort update */ }
    saveWorkflowStatus(resolvedTaskDir, status);
    return { ok: true, status, nextPhase: 'plan', regenerated: true, feedback: feedbackNotes };
  }

  return { ok: false, error: `Unrecognized Gate 1 action: ${choiceObj.action}` };
}

function applyGate2Choice(choiceObj, status, resolvedTaskDir, sdlcManager) {
  const rootId = process.env.KONOHA_TASK_ID || status.task_id || path.basename(resolvedTaskDir);

  if (!choiceObj) {
    return { ok: false, error: 'Invalid or missing choice for Gate 2 Delivery Sign-Off.' };
  }

  if (choiceObj.action === 'approve') {
    status.human_signed_off = true;
    status.hitl_gate = null;
    status.phase = 'done';
    status.history = status.history || [];
    if (!status.history.some(h => h.phase === 'synthesize')) {
      status.history.push({ phase: 'synthesize', agent: 'sannin' });
    }
    status.gate_verdict = {
      gate: 'gate_2',
      action: 'approve',
      choice: '1. Compact and approve',
      signed_off_at: new Date().toISOString()
    };
    try {
      sdlcManager.updateTask(rootId, {
        status: 'completed',
        evidence: {
          gate2_verdict: 'signed_off',
          completed_at: new Date().toISOString()
        }
      });
    } catch (_) { /* best-effort update */ }
    saveWorkflowStatus(resolvedTaskDir, status);
    cleanupTransientScratchFiles(resolvedTaskDir);
    return { ok: true, status, nextPhase: 'done', signed_off: true };
  }

  if (choiceObj.action === 'remediation' || choiceObj.action === 'custom') {
    status.human_signed_off = false;
    status.hitl_gate = null;
    status.remediation_cycles = (status.remediation_cycles || 0) + 1;

    const feedbackNotes = choiceObj.refinement || 'Human operator rejected delivery and requested remediation.';
    status.remediation_feedback = feedbackNotes;

    const { handleAdvisorRemediation } = require('./workflow_completion');
    const outcome = handleAdvisorRemediation({
      status,
      resolvedTaskDir,
      sdlcManager,
      reason: feedbackNotes
    });

    try {
      sdlcManager.updateTask(rootId, {
        status: 'remediating',
        evidence: {
          gate2_verdict: 'remediation_requested',
          feedback: feedbackNotes,
          cycle: status.remediation_cycles
        }
      });
    } catch (_) { /* best-effort update */ }
    saveWorkflowStatus(resolvedTaskDir, status);
    return { ok: true, status, nextPhase: 'execute', remediation: true, outcome };
  }

  return { ok: false, error: `Unrecognized Gate 2 action: ${choiceObj.action}` };
}

export { GATE1_CHOICES, GATE1_REFINE_LABEL, GATE2_CHOICES, buildGate1Prompt, buildGate2Prompt, parseGateChoice, applyGate1Choice, applyGate2Choice, compactPostApprovalContext, _isReplaceableArtifact, _replacePlanArtifact, resolveGate1Plan, buildPlanSections, collectValidationEvidence, buildDeliveryRisks, buildPendingGatePayload };
