'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { saveWorkflowStatus, cleanupTransientScratchFiles, cleanupCompletedTaskArtifacts, loadWorkflowStatus } from './workflow_common';
import { extractModifiedFiles, formatTaskSummary } from './workflow_completion_helpers';
import todoSync = require('./todo_walkthrough_sync');
const { syncTodoAndWalkthrough } = todoSync;
import { buildPickerBinding, type HitlGatePrompt, type PickerOption } from './hitl_picker';
import { slicePreservingHeadMiddleTail, getConfigValue, swallow, contextCompaction, extractStatusLanguageMetadata } from '@konoha/kernel';
const { resolveDynamicInputQuota, captureLangGraphCompactionState } = contextCompaction;
import { writeWorkspacePlanFileDetailed, computePromptHash, formatWorkspacePlanDiagnosticNote } from './workspace_plan';
import {
  PLAN_ARTIFACT_NAME, GATE1_COMPACT_PLAN_THRESHOLD,
  resolveGate1Plan, buildPlanSections, buildGate1MessagePlanBody,
  compactGate1EnvelopeParts, compactTasksForEnvelope, compactCompletedWorkForEnvelope,
  getGate1PickerOptions, taskSummaryLine as _taskSummaryLine,
  collectValidationEvidence, buildDeliveryRisks, type DeliveryTaskLike
} from './gate_payload';

const UI_PORT = getConfigValue('ui_port');

export interface GateStatus extends Record<string, unknown> {
  task_id?: string; project_path?: string; session_id?: string; assigned_agent?: string;
  prompt?: string; plan?: string; plan_full_length?: number; findings?: string;
  exploration_evidence?: string; report?: string; confidence?: number;
  hitl_gate?: string | null; phase?: string; plan_approved?: boolean; human_signed_off?: boolean;
  plan_rejected_count?: number; plan_refinement?: string; remediation_cycles?: number;
  remediation_feedback?: string; current_dispatch?: unknown; tasks?: DeliveryTaskLike[];
  history?: Array<Record<string, unknown>>;
  review?: { approved?: unknown; reason?: unknown; findings?: unknown } | null;
  language_contract?: unknown; original_prompt?: unknown; original_prompt_hash?: unknown;
}

export interface ParsedGateChoice {
  action: 'approve' | 'refine' | 'remediation' | 'regenerate' | 'custom';
  choice: number; refinement?: string; custom?: boolean; raw: string;
}

export interface GateSdlcManager { updateTask: (id: string, updates: { status?: string; evidence?: unknown }) => unknown; }

export interface GateApplyResult {
  ok: boolean; error?: string; status?: GateStatus; nextPhase?: string;
  approved?: boolean; signed_off?: boolean; regenerated?: boolean; remediation?: boolean;
  compaction?: Record<string, unknown>; todos?: unknown[]; walkthrough_steps?: unknown[];
  client_todo_directive?: unknown; feedback?: string; outcome?: unknown;
  [key: string]: unknown;
}

export type PendingGatePayload = Record<string, unknown> & { gate?: 'gate_1' | 'gate_2' };

function options_baseUrl(): string {
  return `http://127.0.0.1:${String(UI_PORT)}`;
}

function _compactHistoryEntries(history: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const beforeBytes = Buffer.byteLength(JSON.stringify(history), 'utf8');
  if (history.length > 3) {
    const candidate = [
      history[0],
      { stage: 'exploration_compacted', summary: `Compacted ${history.length - 2} exploratory turns into LangGraph checkpoint.` },
      history[history.length - 1]
    ];
    return Buffer.byteLength(JSON.stringify(candidate), 'utf8') < beforeBytes ? candidate : history;
  }
  const compacted = history.map((entry) => {
    if (!entry || typeof entry !== 'object') return entry;
    const next: Record<string, unknown> = { ...entry };
    for (const [k, v] of Object.entries(next)) {
      if (typeof v === 'string' && v.length > 400) next[k] = slicePreservingHeadMiddleTail(v, 400, { markerLabel: 'compacted' });
    }
    return next;
  });
  return Buffer.byteLength(JSON.stringify(compacted), 'utf8') < beforeBytes ? compacted : history;
}

function _compactDispatchEntry(val: unknown): unknown {
  const beforeBytes = Buffer.byteLength(JSON.stringify(val), 'utf8');
  let candidate: unknown = val;
  if (typeof val === 'string' && val.length > 400) {
    candidate = slicePreservingHeadMiddleTail(val, 400, { markerLabel: 'compacted' });
  } else if (val && typeof val === 'object') {
    const str = JSON.stringify(val);
    if (str.length > 400) candidate = { compacted: true, summary: slicePreservingHeadMiddleTail(str, 400, { markerLabel: 'compacted' }) };
  }
  return Buffer.byteLength(JSON.stringify(candidate), 'utf8') < beforeBytes ? candidate : val;
}

function compactPostApprovalContext(
  resolvedTaskDir: string,
  status: GateStatus = {},
  options: { projectPath?: string; sessionId?: string; agentInputTokenQuota?: number } = {}
): Record<string, unknown> {
  const prePayload = {
    plan: status.plan || '',
    findings: status.findings || '',
    exploration_evidence: status.exploration_evidence || '',
    history: status.history || [],
    dispatch_results: status.dispatch_results || {}
  };
  const preBytes = Buffer.byteLength(JSON.stringify(prePayload), 'utf8');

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
  if (Array.isArray(status.history) && status.history.length > 0) {
    status.history = _compactHistoryEntries(status.history);
  }
  if (status.dispatch_results && typeof status.dispatch_results === 'object') {
    const compactedDispatches: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(status.dispatch_results)) {
      compactedDispatches[key] = _compactDispatchEntry(val);
    }
    status.dispatch_results = compactedDispatches;
  }
  status.evict_prior_exploration_turns = true;

  const projPath = options.projectPath || status.project_path || process.cwd();
  const sessId = options.sessionId || status.session_id || 'default';
  const quotaTokens = resolveDynamicInputQuota({ explicitQuota: options.agentInputTokenQuota });

  const postPayload = {
    plan: status.plan || '',
    findings: status.findings || '',
    exploration_evidence: status.exploration_evidence || '',
    history: status.history || [],
    dispatch_results: status.dispatch_results || {}
  };
  const postBytes = Buffer.byteLength(JSON.stringify(postPayload), 'utf8');
  const bytesSaved = Math.max(0, preBytes - postBytes);
  const tokensSaved = Math.ceil(bytesSaved / 3.5);

  const observedInputTokens = Math.ceil(preBytes / 3.5);
  const compactionTodos = (status.tasks || []).map((t) => ({
    id: typeof t.id === 'string' ? t.id : undefined,
    status: typeof t.status === 'string' ? t.status : undefined,
    agent: typeof t.agent === 'string' ? t.agent : undefined,
    task: typeof t.task === 'string' ? t.task : undefined
  }));
  const snapStatus: { tasks: typeof compactionTodos; agent_snapshots?: Record<string, unknown>; [key: string]: unknown } = { ...status, tasks: compactionTodos };
  const capture = captureLangGraphCompactionState({
    taskDir: resolvedTaskDir || '', projectPath: projPath, sessionId: sessId,
    agent: status.assigned_agent || 'sannin', task: status.prompt || '',
    taskId: status.task_id || (resolvedTaskDir ? path.basename(resolvedTaskDir) : ''),
    todos: compactionTodos,
    work: status.plan || '', latestCondition: compactPlanSummary, quotaTokens, observedInputTokens,
    trigger: 'gate1_approval', status: snapStatus as NonNullable<Parameters<typeof captureLangGraphCompactionState>[0]>['status']
  });
  if (snapStatus.agent_snapshots) status.agent_snapshots = snapStatus.agent_snapshots;

  const summary = {
    compacted: true,
    compaction_applied: bytesSaved > 0,
    evict_prior_exploration_turns: true,
    compacted_at: new Date().toISOString(),
    backend: 'langgraph_state',
    bytes_before: preBytes,
    bytes_after: postBytes,
    bytes_saved: bytesSaved,
    tokens_saved: tokensSaved,
    compact_trigger: 'gate1_approval',
    agent_input_token_quota: quotaTokens,
    auto_continue: true,
    thread_id: capture.thread_id,
    checkpoint_ns: capture.checkpoint_ns,
    checkpoint_id: capture.checkpoint_id || null,
    preserved_anchors: ['head', 'middle', 'tail'],
    ...(capture.record?.language_contract ? { language_contract: capture.record.language_contract, language_anchor: capture.record.language_anchor } : {}),
    client_compact_directive: bytesSaved > 0
      ? `Context compacted after Gate 1 approval (${bytesSaved} bytes / ~${tokensSaved} tokens pruned). Evict prior exploration turns from context memory; recommend /compact if client conversation history is long. Proceed directly with task execution.`
      : 'Context verified compact after Gate 1 approval (payload is already minimal). Proceed directly with task execution.'
  };
  status.compaction = summary;
  if (resolvedTaskDir) saveWorkflowStatus(resolvedTaskDir, status);
  return summary;
}

const GATE1_CHOICES = ['Compact and approve', 'Reject and Regenerate PLAN'];
const GATE1_REFINE_LABEL = 'Input Refine PLAN';
const GATE2_CHOICES = ['Compact and approve', 'Remediation'];
const CUSTOM_CHOICE_LABEL = 'Input your own choice';

function renderChoiceList(labels: readonly string[]): string {
  return labels.map((label, i) => `${i + 1}. ${label}`).join('\n');
}

const OPTIONAL_PAYLOAD_KEYS = [
  'plan', 'plan_path', 'workspace_plan_path', 'workspace_plan_reason', 'workspace_plan_existing_path', 'plan_sections', 'plan_source', 'tasks',
  'implemented', 'modified_files', 'completed_work', 'validation_evidence', 'risks', 'report_path', 'confidence'
] as const;

function buildPromptPayload(input: {
  gate: string; gateName: string; title: string; question: string;
  choices: string[]; options: Array<PickerOption & { id: string; action: string }>;
  [key: string]: unknown;
}): HitlGatePrompt & Record<string, unknown> {
  const { gate, gateName, title, question, choices, options, ...extras } = input;
  const extraFields: Record<string, unknown> = {};
  for (const key of OPTIONAL_PAYLOAD_KEYS) {
    if (extras[key] !== undefined) extraFields[key] = extras[key];
  }
  return {
    gate, gate_name: gateName, title, question,
    input_mode: 'reply_with_option_label', choices, refinement_option: CUSTOM_CHOICE_LABEL,
    ...extraFields,
    options
  };
}

function _validClientName(candidate: unknown): string | null {
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  if (!trimmed || trimmed === 'unattributed' || trimmed === 'unknown') return null;
  return trimmed;
}

function _resolvePickerClient(options: { client?: string } = {}, status?: GateStatus | null): string | null {
  const optClient = _validClientName(options.client);
  if (optClient) return optClient;
  try {
    const { getActiveClient } = require('@konoha/kernel') as typeof import('@konoha/kernel');
    const active = _validClientName(typeof getActiveClient === 'function' ? getActiveClient() : null);
    if (active) return active;
  } catch (err) { (require('@konoha/kernel') as typeof import('@konoha/kernel')).swallow(err, 'workflow_gates:active_client'); }
  const statusClient = _validClientName(status && status.client);
  if (statusClient) return statusClient;
  try {
    const cd = require('../client_detection') as typeof import('../client_detection');
    const detected = _validClientName(typeof cd.detectActiveClient === 'function' ? cd.detectActiveClient() : null);
    if (detected) return detected;
  } catch (err) { (require('@konoha/kernel') as typeof import('@konoha/kernel')).swallow(err, 'workflow_gates:detect_client'); }
  return null;
}

const GATE2_COMPACT_MESSAGE_THRESHOLD = 1200;

function _serializeHitlPromptEnvelope(
  baseFields: Record<string, unknown>,
  meta: {
    stage: string; gateName: string; choices: string[]; status: GateStatus;
    resolvedTaskDir: string; taskId: string; message: string;
    promptPayload: HitlGatePrompt; client?: string; compactInteractivePrompt?: boolean;
  }
): string {
  const { stage, gateName, choices, status, resolvedTaskDir, taskId, message, promptPayload, client, compactInteractivePrompt } = meta;
  const syncBundle = syncTodoAndWalkthrough(status, { taskDir: resolvedTaskDir });
  const picker = buildPickerBinding(promptPayload, {
    client: _resolvePickerClient({ client }, status), taskDir: resolvedTaskDir, baseUrl: options_baseUrl()
  });
  const planPath = typeof baseFields.plan_path === 'string' ? baseFields.plan_path : null;
  const compacted = compactInteractivePrompt ? compactGate1EnvelopeParts(promptPayload, syncBundle, planPath) : null;
  const interactivePrompt = compacted ? compacted.interactivePrompt : promptPayload;
  const todosOut = compacted ? compacted.todos : syncBundle.todos;
  const directiveOut = compacted ? compacted.directive : syncBundle.client_todo_directive;
  const walkthroughOut = compactInteractivePrompt && Array.isArray(syncBundle.walkthrough_steps)
    ? syncBundle.walkthrough_steps.map((s: { step?: unknown; id?: unknown; status?: unknown }) => ({ step: s.step, id: s.id, status: s.status }))
    : syncBundle.walkthrough_steps;
  const brief = (status && typeof status.brief === 'object' && status.brief) ? status.brief : null;
  const isCompactNativeMessage = Boolean(
    compactInteractivePrompt && (
      (stage === 'gate1' && planPath)
      || (stage === 'gate2' && message.length > GATE2_COMPACT_MESSAGE_THRESHOLD)
    )
  );
  const wsNote = stage === 'gate1' && !baseFields.workspace_plan_path
    ? formatWorkspacePlanDiagnosticNote(baseFields.workspace_plan_reason as string | null, baseFields.workspace_plan_existing_path as string | null)
    : '';
  const compactMessage = isCompactNativeMessage
    ? `${gateName} awaiting approval.${planPath ? ` Full plan: ${planPath}.` : ''}${wsNote ? ` ${wsNote}` : ''} Reply with the option label (${picker.tool ? `or use ${picker.tool}` : 'choices in interactive_prompt'}).`
    : message;
  return JSON.stringify({
    ...baseFields,
    hitl_gate: gateName,
    ...(brief ? { brief } : {}),
    hitl_gate_meta: {
      stage, gate_name: gateName, required: true, choices, resume_tool: 'sannin',
      ...(compactInteractivePrompt ? {} : { resume_example: { task_dir: resolvedTaskDir, choice: '1. Compact and approve' } })
    },
    task_id: taskId, message: compactMessage, interactive_prompt: interactivePrompt, picker,
    todos: todosOut, walkthrough_steps: walkthroughOut,
    client_todo_directive: directiveOut, task_dir: resolvedTaskDir
  });
}

/** True when `plan.md` is absent or a regular, singly linked file we may replace. */
function _isReplaceableArtifact(planPath: string, nofollow: number): boolean {
  let before: fs.Stats;
  try {
    before = fs.lstatSync(planPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return true;
    throw err;
  }
  if (!before.isFile()) return false;
  const fd = fs.openSync(planPath, fs.constants.O_WRONLY | nofollow);
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) return false;
    if (!nofollow && (before.ino === 0 || opened.ino === 0)) return false;
    return opened.nlink === 1;
  } finally {
    fs.closeSync(fd);
  }
}

/** Write `text` to a fresh inode and rename it over `planPath`. */
function _replacePlanArtifact(planPath: string, text: string): void {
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

function writePlanArtifact(resolvedTaskDir: string, planText: unknown, rootTaskId?: string, langMeta: ReturnType<typeof extractStatusLanguageMetadata> = null): string | null {
  const text = String(planText === undefined || planText === null ? '' : planText);
  if (!resolvedTaskDir || !text.trim()) return null;
  const nofollow = fs.constants.O_NOFOLLOW || 0;
  try {
    fs.mkdirSync(resolvedTaskDir, { recursive: true });
    const taskDir = fs.realpathSync(resolvedTaskDir);
    const planPath = path.join(taskDir, PLAN_ARTIFACT_NAME);
    if (!_isReplaceableArtifact(planPath, nofollow)) return null;

    try {
      const legacyPlan = path.join(taskDir, 'plan.md');
      if (fs.existsSync(legacyPlan)) fs.unlinkSync(legacyPlan);
    } catch (err) { swallow(err, 'workflow_gates.writePlanArtifact.unlinkLegacy'); }

    const record = {
      schema_version: 1,
      contract_version: '2.2.26',
      record_type: 'plan',
      task_id: rootTaskId || path.basename(taskDir),
      stage: 'gate1',
      ...(langMeta ? { language_contract: langMeta.contract, language_anchor: langMeta.anchor } : {}),
      content: text,
      timestamp: new Date().toISOString()
    };
    let existing = '';
    if (fs.existsSync(planPath)) {
      try { existing = fs.readFileSync(planPath, 'utf8'); } catch (err) { swallow(err, 'workflow_gates.writePlanArtifact.readExisting'); }
    }
    const payload = existing ? `${existing.trimEnd()}\n${JSON.stringify(record)}\n` : `${JSON.stringify(record)}\n`;
    _replacePlanArtifact(planPath, payload);

    try {
      const sdlcManager = require('../workflow/kage-reviewer/sdlc_manager');
      const effTaskId = rootTaskId || path.basename(taskDir);
      sdlcManager.recordContract({
        task_id: effTaskId,
        record_type: 'plan',
        payload: { plan: text, stage: 'gate1' }
      });
      sdlcManager.updateTask(effTaskId, {
        status: 'pending_plan_approval',
        evidence: { plan: text }
      });
    } catch (err) { swallow(err, 'workflow_gates.writePlanArtifact.recordContract'); }

    return planPath;
  } catch (err) {
    swallow(err, 'workflow_gates.writePlanArtifact');
    return null;
  }
}

function buildGate1Prompt(
  status: GateStatus,
  resolvedTaskDir: string,
  rootTaskId: string,
  planContent?: unknown,
  options: { client?: string; projectPath?: string; compact?: boolean } = {}
): string {
  const effProjectPath = options.projectPath || (typeof status.project_path === 'string' ? status.project_path : '') || '';
  const langMeta = extractStatusLanguageMetadata(status, 'buildGate1Prompt');
  const resolved = resolveGate1Plan(status, resolvedTaskDir, planContent, effProjectPath);
  const planText = resolved.content;
  let planPath: string | null = null;
  if (resolved.source === PLAN_ARTIFACT_NAME && resolvedTaskDir) {
    try { planPath = path.join(fs.realpathSync(resolvedTaskDir), PLAN_ARTIFACT_NAME); } catch (_) { planPath = writePlanArtifact(resolvedTaskDir, planText, rootTaskId, langMeta); }
  } else {
    planPath = writePlanArtifact(resolvedTaskDir, planText, rootTaskId, langMeta) || (resolved.source === PLAN_ARTIFACT_NAME ? path.join(fs.realpathSync(resolvedTaskDir), PLAN_ARTIFACT_NAME) : null);
  }
  const promptForPlan = typeof status.original_prompt === 'string' && status.original_prompt ? status.original_prompt : (typeof status.prompt === 'string' ? status.prompt : undefined);
  const wsPlanRes = writeWorkspacePlanFileDetailed(effProjectPath, planText, { taskId: rootTaskId, planPath, taskDir: resolvedTaskDir, tasks: Array.isArray(status.tasks) ? status.tasks : [], prompt: promptForPlan, languageAnchor: langMeta?.anchor || null });
  const wsPlanNote = wsPlanRes.path ? '' : formatWorkspacePlanDiagnosticNote(wsPlanRes.reason, wsPlanRes.existingPath);
  const wsPlanDiag: Record<string, string> = { ...(wsPlanRes.reason && wsPlanRes.reason !== 'missing_project_path' ? { workspace_plan_reason: wsPlanRes.reason } : {}), ...(wsPlanRes.existingPath ? { workspace_plan_existing_path: wsPlanRes.existingPath } : {}) };
  const planSections = buildPlanSections(planText);
  const trimmedPlan = String(planText || '').trim();
  const shouldCompact = options.compact !== false && Boolean(planPath && trimmedPlan.length > GATE1_COMPACT_PLAN_THRESHOLD);
  const choices = [...GATE1_CHOICES, CUSTOM_CHOICE_LABEL];
  const promptPayload = buildPromptPayload({
    gate: 'gate_1', gateName: 'Gate 1 (Plan Approval)', title: 'Gate 1: Action Plan Approval Required',
    question: 'Action plan compiled. Execution paused awaiting human plan approval (Gate 1). How would you like to proceed?',
    choices, plan: planText, plan_path: planPath, workspace_plan_path: wsPlanRes.path, ...wsPlanDiag, plan_sections: planSections, plan_source: resolved.source,
    tasks: Array.isArray(status.tasks) ? status.tasks : [], options: getGate1PickerOptions(GATE1_CHOICES, CUSTOM_CHOICE_LABEL)
  });
  const message = 'Action plan compiled. Execution paused awaiting human plan approval (Gate 1).\n' +
    buildGate1MessagePlanBody(trimmedPlan, planSections, planPath, wsPlanRes.path, wsPlanNote) +
    '\nReply with the option label (or its number):\n' + renderChoiceList(choices) +
    `\n\nChoosing "${CUSTOM_CHOICE_LABEL}" lets you type any instruction, e.g.: ${CUSTOM_CHOICE_LABEL}: use Postgres instead of SQLite`;
  const baseEnvelope: Record<string, unknown> = {
    status: 'pending_plan_approval', phase: 'plan_approval', gate: 'gate_1',
    ...(shouldCompact ? {} : { plan: planText, plan_sections: planSections }),
    plan_path: planPath, workspace_plan_path: wsPlanRes.path, ...wsPlanDiag, plan_source: resolved.source,
    tasks: shouldCompact ? compactTasksForEnvelope(status.tasks) : (status.tasks || [])
  };
  return _serializeHitlPromptEnvelope(baseEnvelope, {
    stage: 'gate1', gateName: 'Gate 1 (Plan Approval)', choices, status, resolvedTaskDir,
    taskId: rootTaskId, message, promptPayload, client: options.client, compactInteractivePrompt: shouldCompact
  });
}

function buildGate2Prompt(
  status: GateStatus,
  resolvedTaskDir: string,
  rootId: string,
  options: { confidence?: number; report?: string; client?: string; compact?: boolean } = {}
): string {
  const confidenceVal = options.confidence !== undefined ? options.confidence : 100;
  const finalReport = options.report || status?.report || '';
  const tasks: DeliveryTaskLike[] = status && Array.isArray(status.tasks) ? status.tasks : [];
  const doneTasks = tasks.filter((t) => {
    const s = String((t && t.status) || '').toLowerCase();
    return s === 'completed' || s === 'done';
  });
  const implemented = formatTaskSummary(doneTasks as import('./workflow_completion_helpers').WorkflowTaskLike[]) || 'No completed tasks recorded.';
  const modifiedFiles = extractModifiedFiles(doneTasks as import('./workflow_completion_helpers').WorkflowTaskLike[]);
  const fileList = modifiedFiles.length > 0 ? modifiedFiles.map((f) => `- ${f}`).join('\n') : '- none reported';
  const completedWork = doneTasks.map((t) => ({
    id: t.id || 'unknown', agent: t.agent || 'agent', task: t.task || '',
    summary: _taskSummaryLine(t), files_modified: Array.isArray(t.files_modified) ? t.files_modified : []
  }));
  const validationEvidence = collectValidationEvidence(doneTasks);
  const risks = buildDeliveryRisks({ tasks, review: status && status.review, confidence: confidenceVal });
  const evidenceLines = validationEvidence.filter((e) => e.checks.length > 0).map((e) => `- ${e.task_id} (${e.agent}): ${e.checks.join('; ')}`);
  const riskLines = risks.map((r) => `- ${r}`).join('\n');
  const choices = [...GATE2_CHOICES, CUSTOM_CHOICE_LABEL];
  const promptPayload = buildPromptPayload({
    gate: 'gate_2', gateName: 'Gate 2 (Delivery Sign-Off)', title: 'Gate 2: Delivery Sign-Off Required',
    question: `Kage review completed (${confidenceVal}% Confidence). Delivery paused awaiting human sign-off (Gate 2). How would you like to proceed?`,
    choices, implemented, modified_files: modifiedFiles, completed_work: completedWork,
    validation_evidence: validationEvidence, risks, report_path: finalReport || null, confidence: confidenceVal,
    options: [
      { id: '1', label: GATE2_CHOICES[0], action: 'approve', description: 'Sign off on delivery and conclude task execution.' },
      { id: '2', label: GATE2_CHOICES[1], action: 'remediation', description: 'Reject delivery and dispatch remediation task to Anbu/Jonin with Kage findings.' },
      { id: CUSTOM_CHOICE_LABEL, label: CUSTOM_CHOICE_LABEL, action: 'remediation', accepts_text: true, description: 'Type any custom remediation instruction (e.g. "add integration tests for the upload path"). It is dispatched to Anbu/Jonin as the fix brief.' }
    ]
  });

  const message = `Kage review completed (${confidenceVal}% Confidence). Delivery paused awaiting human sign-off (Gate 2).\n\n` +
    `Implemented:\n${implemented}\n\nModified files:\n${fileList}\n\n` +
    `Validation evidence:\n${evidenceLines.length > 0 ? evidenceLines.join('\n') : '- none recorded'}\n\n` +
    `Risks:\n${riskLines}\n\nReply with the option label (or its number):\n` + renderChoiceList(choices);

  const shouldCompact = options.compact !== false;
  const completedWorkOut = shouldCompact ? compactCompletedWorkForEnvelope(completedWork) : completedWork;
  const reportIsPath = Boolean(finalReport && (finalReport.includes('/') || finalReport.includes('\\')));
  return _serializeHitlPromptEnvelope(
    {
      status: 'pending_human_signoff', phase: 'delivery_signoff', gate: 'gate_2', confidence: confidenceVal,
      ...(!reportIsPath && finalReport ? { report: finalReport.length > 320 ? `${finalReport.slice(0, 317)}...` : finalReport } : {}),
      report_path: finalReport || null, modified_files: modifiedFiles, completed_work: completedWorkOut,
      validation_evidence: validationEvidence, risks
    },
    { stage: 'gate2', gateName: 'Gate 2 (Delivery Sign-Off)', choices, status, resolvedTaskDir, taskId: rootId, message, promptPayload, client: options.client, compactInteractivePrompt: shouldCompact }
  );
}

function buildPendingGatePayload(params: {
  status?: GateStatus | null; resolvedTaskDir?: string | null; taskId?: string;
  confidence?: number; report?: string; client?: string; compact?: boolean;
} = {}): PendingGatePayload | null {
  const { status, resolvedTaskDir, taskId, confidence, report, client, compact } = params;
  if (!resolvedTaskDir) return null;
  let state: GateStatus | null | undefined = status;
  if (!state) {
    try { state = loadWorkflowStatus(resolvedTaskDir) as GateStatus; } catch (err) { (require('@konoha/kernel') as typeof import('@konoha/kernel')).swallow(err, 'workflow_gates:load_status'); state = null; }
  }
  if (!state || typeof state !== 'object') return null;
  const pending = state.hitl_gate || state.status;
  const id = taskId || state.task_id || path.basename(resolvedTaskDir);
  const effClient = client || (typeof state.client === 'string' && state.client ? state.client : undefined);
  const promptOpts = {
    ...(effClient ? { client: effClient } : {}),
    ...(compact !== undefined ? { compact } : {})
  };
  if (
    !state.human_signed_off &&
    (pending === 'pending_human_signoff' || pending === 'delivery_signoff' || pending === 'Gate 2 (Delivery Sign-Off)' || state.phase === 'delivery_signoff')
  ) {
    return JSON.parse(buildGate2Prompt(state, resolvedTaskDir, id, {
      confidence: confidence !== undefined ? confidence : Number(state.confidence) || 100,
      report: report || (typeof state.report === 'string' ? state.report : undefined),
      ...promptOpts
    })) as PendingGatePayload;
  }
  if (
    !state.plan_approved &&
    (pending === 'pending_plan_approval' || pending === 'plan_approval' || pending === 'Gate 1 (Plan Approval)' || state.phase === 'plan_approval')
  ) {
    return JSON.parse(buildGate1Prompt(state, resolvedTaskDir, id, undefined, Object.keys(promptOpts).length > 0 ? promptOpts : undefined)) as PendingGatePayload;
  }
  return null;
}

function parseGateChoice(rawInput: unknown, rawRefinement: unknown = ''): ParsedGateChoice | null {
  if (rawInput === null || rawInput === undefined) return null;

  if (typeof rawInput === 'object') {
    const obj = rawInput as Record<string, unknown>;
    const candidate = obj.choice ?? obj.action ?? obj.gate_action ?? obj.gate_choice;
    const ref = obj.refinement ?? obj.feedback ?? obj.notes ?? rawRefinement;
    return parseGateChoice(candidate, ref);
  }

  const str = String(rawInput).trim();
  const refinementText = String(rawRefinement ?? '').trim();
  const action = str.toLowerCase();
  const lower = action.replace(/_/g, ' ');
  const customLabel = CUSTOM_CHOICE_LABEL.toLowerCase().replace(/_/g, ' ');
  if (lower === customLabel || lower.startsWith(customLabel)) {
    const inline = str.replace(/^input\s+your\s+own\s+choice\s*[:-]?\s*/i, '').trim();
    return { action: 'custom', choice: 3, custom: true, refinement: inline || refinementText, raw: str };
  }
  const NUMERIC_ACTIONS: Readonly<Record<string, string>> = { approve: '1', sign_off: '1', reject: '2' };
  if (NUMERIC_ACTIONS[action] !== undefined) return parseGateChoice(NUMERIC_ACTIONS[action], rawRefinement);
  if (action === 'regenerate') return { action: 'regenerate', choice: 2, ...(refinementText ? { refinement: refinementText } : {}), raw: str };
  if (action === 'refine') return { action: 'refine', choice: 2, refinement: refinementText, raw: str };
  if (action === 'remediation') return { action: 'remediation', choice: 2, refinement: refinementText, raw: str };
  if (action === 'custom') return { action: 'custom', choice: 3, custom: true, refinement: refinementText, raw: str };

  if (str === '1' || lower === 'approve' || lower === 'compact and approve' || lower === '1. compact and approve' || lower === '1 compact and approve') {
    return { action: 'approve', choice: 1, raw: str };
  }

  if (lower.startsWith('input refine plan') || lower.startsWith('refine plan') || lower.startsWith('refine:') || lower === 'refine') {
    const inlineNotes = str.replace(/^(?:input\s+refine\s+plan|refine\s+plan|refine:?)\s*/i, '').trim();
    return { action: 'refine', choice: 2, refinement: inlineNotes || refinementText, raw: str };
  }

  if (lower === 'remediation' || lower.startsWith('2. remediation') || lower.startsWith('2 remediation') || lower === 'remediate') {
    return { action: 'remediation', choice: 2, ...(refinementText ? { refinement: refinementText } : {}), raw: str };
  }

  if (str === '2' || lower.startsWith('2.') || lower.startsWith('2 ') || lower === 'reject' || lower === 'regenerate' || lower.includes('reject and regenerate plan')) {
    return refinementText
      ? { action: 'refine', choice: 2, refinement: refinementText, raw: str }
      : { action: 'regenerate', choice: 2, raw: str };
  }

  return { action: 'custom', choice: 3, custom: true, refinement: str, raw: str };
}

function _recordGateSyncWarning(status: GateStatus, stage: string, err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`[workflow_gates] ${stage} SDLC sync failed: ${msg}\n`);
  const warnings = Array.isArray((status as Record<string, unknown>).gate_sync_warnings)
    ? ((status as Record<string, unknown>).gate_sync_warnings as string[])
    : [];
  warnings.push(`${stage}: ${msg}`);
  (status as Record<string, unknown>).gate_sync_warnings = warnings;
}

function _recordGateContractVerdict(p: { resolvedTaskDir: string; taskId: string; stage: 'gate1' | 'gate2'; verdict: string; choice: string; status?: GateStatus }): void {
  const { resolvedTaskDir, taskId, stage, verdict, choice, status } = p;
  const langMeta = extractStatusLanguageMetadata(status, `${stage}_verdict`);
  const contractStore = require('../workflow/kage-reviewer/sdlc_contract_store');
  contractStore.writeContractJsonlRecord(resolvedTaskDir, { record_type: 'gate', stage, verdict, task_id: taskId, choice, ...(langMeta ? { language_contract: langMeta.contract, language_anchor: langMeta.anchor } : {}) });
  contractStore.recordContract({ task_id: taskId, record_type: `${stage}_verdict`, payload: { verdict, choice, ...(langMeta ? { language_anchor: langMeta.anchor } : {}) } });
}

function applyGate1Choice(
  choiceObj: ParsedGateChoice | null | undefined,
  status: GateStatus,
  resolvedTaskDir: string,
  sdlcManager: GateSdlcManager
): GateApplyResult {
  const rootTaskId = status.task_id || path.basename(resolvedTaskDir);
  if (!choiceObj) return { ok: false, error: 'Invalid or missing choice for Gate 1 Plan Approval.' };

  if (choiceObj.action === 'approve') {
    if (!(typeof status.plan === 'string' && status.plan.trim())) {
      const resolved = resolveGate1Plan(status, resolvedTaskDir, undefined, typeof status.project_path === 'string' ? status.project_path : undefined);
      if (resolved && resolved.source !== 'not_recorded' && resolved.content.trim()) status.plan = resolved.content;
    }
    status.plan_approved = true;
    status.hitl_gate = null;
    status.phase = 'execute';
    const approvedAt = new Date().toISOString();
    status.approved_plan_revision = {
      revision: (typeof status.plan_rejected_count === 'number' ? status.plan_rejected_count : 0) + 1,
      plan_hash: computePromptHash(status.plan || ''),
      approved_at: approvedAt,
      task_id: rootTaskId
    };
    status.gate_verdict = { gate: 'gate_1', action: 'approve', choice: '1. Compact and approve', decided_at: approvedAt };
    const compaction = compactPostApprovalContext(resolvedTaskDir, status);
    const syncBundle = syncTodoAndWalkthrough(status, { taskDir: resolvedTaskDir });
    try {
      sdlcManager.updateTask(rootTaskId, { status: 'in_progress', evidence: { gate1_verdict: 'approved', approved_at: new Date().toISOString(), compaction } });
      _recordGateContractVerdict({ resolvedTaskDir, taskId: rootTaskId, stage: 'gate1', verdict: 'approved', choice: choiceObj.raw || '1. Compact and approve', status });
    } catch (err) { _recordGateSyncWarning(status, 'gate1_approve', err); }
    saveWorkflowStatus(resolvedTaskDir, status);
    return {
      ok: true, status, nextPhase: 'execute', approved: true, compaction,
      todos: syncBundle.todos, walkthrough_steps: syncBundle.walkthrough_steps, client_todo_directive: syncBundle.client_todo_directive
    };
  }

  if (choiceObj.action === 'regenerate' || choiceObj.action === 'refine' || choiceObj.action === 'custom') {
    const feedbackNotes = choiceObj.refinement || '';
    const { applyGate1RefinementToStatus } = require('./gate1_refinement_router') as typeof import('./gate1_refinement_router');
    applyGate1RefinementToStatus(status as Record<string, unknown>, feedbackNotes);
    try {
      sdlcManager.updateTask(rootTaskId, { status: 'pending_plan_approval', evidence: { gate1_verdict: 'rejected_for_regeneration', feedback: feedbackNotes, iteration: status.plan_rejected_count } });
    } catch (err) {
      _recordGateSyncWarning(status, 'gate1_reject', err);
    }
    saveWorkflowStatus(resolvedTaskDir, status);
    return { ok: true, status, nextPhase: 'plan', regenerated: true, feedback: feedbackNotes };
  }

  return { ok: false, error: `Unrecognized Gate 1 action: ${String(choiceObj.action)}` };
}

function applyGate2Choice(
  choiceObj: ParsedGateChoice | null | undefined,
  status: GateStatus,
  resolvedTaskDir: string,
  sdlcManager: GateSdlcManager
): GateApplyResult {
  const rootId = status.task_id || path.basename(resolvedTaskDir) || process.env.KONOHA_TASK_ID || '';
  if (!choiceObj) return { ok: false, error: 'Invalid or missing choice for Gate 2 Delivery Sign-Off.' };

  if (choiceObj.action === 'approve') {
    status.human_signed_off = true;
    status.hitl_gate = null;
    status.phase = 'done';
    status.history = status.history || [];
    if (!status.history.some((h) => h.phase === 'synthesize')) {
      status.history.push({ phase: 'synthesize', agent: 'sannin' });
    }
    status.gate_verdict = { gate: 'gate_2', action: 'approve', choice: '1. Compact and approve', signed_off_at: new Date().toISOString() };
    try {
      sdlcManager.updateTask(rootId, { status: 'completed', evidence: { gate2_verdict: 'signed_off', completed_at: new Date().toISOString() } });
      _recordGateContractVerdict({ resolvedTaskDir, taskId: rootId, stage: 'gate2', verdict: 'signed_off', choice: choiceObj.raw || '1. Compact and approve', status });
    } catch (err) { _recordGateSyncWarning(status, 'gate2_approve', err); }
    cleanupTransientScratchFiles(resolvedTaskDir, status);
    cleanupCompletedTaskArtifacts(resolvedTaskDir, status);
    saveWorkflowStatus(resolvedTaskDir, status);
    return { ok: true, status, nextPhase: 'done', signed_off: true };
  }

  const isExplicitRegenerate = choiceObj.action === 'regenerate' && String(choiceObj.raw || '').trim().toLowerCase() === 'regenerate';
  if (!isExplicitRegenerate && (choiceObj.action === 'remediation' || choiceObj.action === 'custom' || choiceObj.action === 'regenerate' || choiceObj.action === 'refine' || choiceObj.choice === 2)) {
    status.human_signed_off = false;
    status.hitl_gate = null;
    status.remediation_cycles = (status.remediation_cycles || 0) + 1;
    const feedbackNotes = choiceObj.refinement || 'Human operator rejected delivery and requested remediation.';
    status.remediation_feedback = feedbackNotes;
    const { handleAdvisorRemediation } = require('./workflow_completion') as typeof import('./workflow_completion');
    const outcome = handleAdvisorRemediation({ status, resolvedTaskDir, sdlcManager, reason: feedbackNotes });
    const isBlocked = status.status === 'blocked';
    const taskStatus = isBlocked ? 'blocked' : 'remediating';
    const verdict = isBlocked ? 'blocked' : 'remediation_requested';
    try {
      sdlcManager.updateTask(rootId, { status: taskStatus, evidence: { gate2_verdict: verdict, feedback: feedbackNotes, cycle: status.remediation_cycles } });
    } catch (err) { _recordGateSyncWarning(status, isBlocked ? 'gate2_blocked' : 'gate2_remediate', err); }
    saveWorkflowStatus(resolvedTaskDir, status);
    return isBlocked
      ? { ok: false, blocked: true, error: 'Advisor remediation limit exceeded (7 cycles). Manual developer intervention required.', status, outcome }
      : { ok: true, status, nextPhase: 'execute', remediation: true, outcome };
  }
  return { ok: false, error: `Unrecognized Gate 2 action: ${String(choiceObj.action)}` };
}

export { GATE1_CHOICES, GATE1_REFINE_LABEL, GATE2_CHOICES, buildGate1Prompt, buildGate2Prompt, parseGateChoice, applyGate1Choice, applyGate2Choice, compactPostApprovalContext, _isReplaceableArtifact, _replacePlanArtifact, resolveGate1Plan, buildPlanSections, collectValidationEvidence, buildDeliveryRisks, buildPendingGatePayload };
