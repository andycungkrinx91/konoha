'use strict';

/**
 * Pure builders for the human-facing parts of a HITL gate: the plan artifact
 * that Gate 1 approval is about, and the delivery evidence Gate 2 sign-off is
 * about. They hold no gate flow, touch no database and write no workflow status,
 * so they can be reused by the MCP prompt, the HTML picker and the JSON API.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { swallow } from '@konoha/kernel';

import { formatWorkspacePlanDiagnosticNote, isWorkspacePlanOwnedByTask, readWorkspacePlanFile } from './workspace_plan';

export const CONTRACT_JSONL_NAME = 'contract.jsonl';
export const PLAN_ARTIFACT_NAME = 'contract.jsonl';
export const LEGACY_PLAN_ARTIFACT_NAME = 'plan.md';
export const GATE1_COMPACT_PLAN_THRESHOLD = 300;

export const PLAN_MISSING_NOTICE = 'Plan text was not recorded for this task. Regenerate the plan (option 2) before approving.';

export type PlanSourceKind = 'dispatch_result' | 'status' | 'contract.jsonl' | 'plan.md' | 'workspace_plan.md' | 'recorded_tasks' | 'not_recorded';

export interface PlanSection { title: string; content: string; }
export interface ResolvedPlan { content: string; source: PlanSourceKind; }

export interface DeliveryTaskLike {
  id?: unknown;
  agent?: unknown;
  task?: unknown;
  status?: unknown;
  result?: unknown;
  summary?: unknown;
  validation?: unknown;
  files_modified?: unknown;
}

export interface ValidationEvidence {
  task_id: string;
  agent: string;
  status: string;
  checks: string[];
}

export interface DeliveryRiskInput {
  tasks?: DeliveryTaskLike[];
  review?: { approved?: unknown; reason?: unknown; findings?: unknown } | null;
  confidence?: number;
}

export interface HitlCompletedWorkLike {
  id?: string;
  agent?: string;
  task?: string;
  summary?: string;
  files_modified?: string[];
}

export interface HitlPickerOptionLike {
  label: string;
  description?: string;
  accepts_text?: boolean;
}

export interface HitlGatePromptLike {
  gate?: string;
  gate_name?: string;
  title?: string;
  question?: string;
  refinement_option?: string | null;
  options?: HitlPickerOptionLike[];
  plan?: string;
  plan_path?: string | null;
  workspace_plan_path?: string | null; workspace_plan_reason?: string | null; workspace_plan_existing_path?: string | null;
  plan_sections?: PlanSection[];
  plan_source?: string;
  tasks?: DeliveryTaskLike[];
  implemented?: string;
  modified_files?: string[];
  completed_work?: HitlCompletedWorkLike[];
  validation_evidence?: ValidationEvidence[];
  risks?: string[];
  report_path?: string | null;
  confidence?: number;
}

interface NormalizedGatePreview {
  isGate2: boolean;
  heading: string;
  questionLine: string;
  planText: string;
  planPath: string | null;
  workspacePlanPath: string | null; workspacePlanReason: string | null; workspacePlanExistingPath: string | null;
  planSource: string;
  sections: PlanSection[];
  tasks: Array<{ id: string; agent: string; task: string; status: string }>;
  implemented: string;
  completedWork: HitlCompletedWorkLike[];
  modifiedFiles: string[];
  validationEvidence: ValidationEvidence[];
  risks: string[];
  confidence: number | null;
  reportPath: string | null;
}

function _normalizeGatePreview(prompt: HitlGatePromptLike): NormalizedGatePreview {
  const isGate2 = prompt.gate === 'gate_2' || /Gate 2/i.test(String(prompt.gate_name || prompt.title || ''));
  const heading = isGate2
    ? 'Gate 2 · Delivery Review — Delivery Sign-Off Required'
    : 'Gate 1 · Plan Review — Plan Approval Required';
  const rawQuestion = String(prompt.question || '').trim();
  const questionLine = rawQuestion && !/^(Action plan compiled|Kage review completed)/.test(rawQuestion)
    ? rawQuestion
    : 'How would you like to proceed?';
  const planText = String(prompt.plan || '').trim();
  const sections = Array.isArray(prompt.plan_sections) && prompt.plan_sections.length > 0
    ? prompt.plan_sections
    : (planText ? buildPlanSections(planText) : []);
  const tasks = Array.isArray(prompt.tasks)
    ? prompt.tasks
      .filter((t) => Boolean(t && (t.task || t.id)))
      .map((t, idx) => ({
        id: String(t.id || `task-${idx + 1}`),
        agent: String(t.agent || 'agent'),
        task: String(t.task || ''),
        status: String(t.status || 'pending')
      }))
    : [];
  const rawEvidence = Array.isArray(prompt.validation_evidence) ? prompt.validation_evidence : [];
  return {
    isGate2,
    heading,
    questionLine,
    planText,
    planPath: typeof prompt.plan_path === 'string' && prompt.plan_path ? prompt.plan_path : null,
    workspacePlanPath: typeof prompt.workspace_plan_path === 'string' && prompt.workspace_plan_path ? prompt.workspace_plan_path : null,
    workspacePlanReason: typeof prompt.workspace_plan_reason === 'string' && prompt.workspace_plan_reason ? prompt.workspace_plan_reason : null,
    workspacePlanExistingPath: typeof prompt.workspace_plan_existing_path === 'string' && prompt.workspace_plan_existing_path ? prompt.workspace_plan_existing_path : null,
    planSource: String(prompt.plan_source || (planText ? 'status' : 'not_recorded')),
    sections,
    tasks,
    implemented: String(prompt.implemented || '').trim(),
    completedWork: Array.isArray(prompt.completed_work) ? prompt.completed_work : [],
    modifiedFiles: Array.isArray(prompt.modified_files) ? prompt.modified_files : [],
    validationEvidence: rawEvidence,
    risks: Array.isArray(prompt.risks) ? prompt.risks : [],
    confidence: typeof prompt.confidence === 'number' ? prompt.confidence : null,
    reportPath: typeof prompt.report_path === 'string' && prompt.report_path ? prompt.report_path : null
  };
}

function _clipPreviewText(text: string, maxChars: number, artifactPath: string | null): string {
  const normalized = String(text || '').trim();
  if (normalized.length <= maxChars) return normalized;
  const suffix = artifactPath ? `\n... (truncated; full artifact at ${artifactPath})` : '\n... (truncated)';
  return normalized.slice(0, Math.max(80, maxChars - suffix.length)).trimEnd() + suffix;
}

const ALLOWED_COMPACTION_LABELS = new Set([CONTRACT_JSONL_NAME, LEGACY_PLAN_ARTIFACT_NAME]);

function _artifactFileExists(artifactPath: string | null | undefined): artifactPath is string {
  if (!artifactPath || typeof artifactPath !== 'string' || !artifactPath.trim()) return false;
  try {
    return fs.lstatSync(artifactPath).isFile();
  } catch (err) {
    swallow(err, 'gate_payload:artifact_lstat');
    return false;
  }
}

function _sanitizeCompactionLabel(artifactPath: string | null | undefined): string {
  if (!artifactPath || typeof artifactPath !== 'string') return PLAN_ARTIFACT_NAME;
  const cleaned = path.basename(artifactPath).replace(/[^a-zA-Z0-9._-]/g, '');
  return ALLOWED_COMPACTION_LABELS.has(cleaned) ? cleaned : PLAN_ARTIFACT_NAME;
}

function _isCompactGate1Preview(data: NormalizedGatePreview): boolean {
  return !data.isGate2 && _artifactFileExists(data.planPath) && data.planText.length > GATE1_COMPACT_PLAN_THRESHOLD;
}

function _compactGate1Text(text: string, maxChars: number, artifactPath: string | null): string {
  const normalized = String(text || '').trim();
  if (!_artifactFileExists(artifactPath)) return normalized;
  if (normalized.length <= maxChars) return normalized;
  const label = _sanitizeCompactionLabel(artifactPath);
  const suffix = `\n... (full text in ${label}; ${normalized.length} chars)`;
  return normalized.slice(0, Math.max(80, maxChars - suffix.length)).trimEnd() + suffix;
}

export function buildPlanOutlineSummary(
  sections: PlanSection[],
  planText: string,
  planPath: string | null
): string {
  if (!_artifactFileExists(planPath)) return String(planText || '').trim();
  const artifactLabel = _sanitizeCompactionLabel(planPath);
  if (Array.isArray(sections) && sections.length > 0) {
    const listed = sections.slice(0, 4).map((s) => `- ${s.title || 'Plan'}`);
    if (sections.length > 4) listed.push(`- ... (+${sections.length - 4} more in ${artifactLabel})`);
    const firstSnippet = String(sections[0]?.content || '').trim().slice(0, 80);
    return listed.join('\n') + (firstSnippet ? `\n\n${firstSnippet}...` : '');
  }
  return _compactGate1Text(planText, 160, planPath);
}

export function buildGate1MessagePlanBody(
  planText: string,
  planSections: PlanSection[],
  planPath: string | null,
  workspacePlanPath: string | null = null,
  workspacePlanNote = ''
): string {
  const trimmedPlan = String(planText || '').trim();
  const hasArtifact = _artifactFileExists(planPath);
  const compact = hasArtifact && trimmedPlan.length > GATE1_COMPACT_PLAN_THRESHOLD;
  const wsLine = workspacePlanPath
    ? `Workspace plan written to ${workspacePlanPath}\n`
    : (workspacePlanNote ? `${workspacePlanNote}\n` : '');
  if (compact) {
    return `\nFull plan written to ${planPath}\n${wsLine}\n${buildPlanOutlineSummary(planSections, trimmedPlan, planPath)}\n`;
  }
  return hasArtifact ? `\nFull plan written to ${planPath}\n${wsLine}\n${trimmedPlan}\n` : `\n${wsLine}${trimmedPlan}\n`;
}

export function compactInteractivePromptPayload<T extends object>(promptPayload: T, planPath: string | null): T {
  const rec = promptPayload as T & {
    gate?: unknown; plan_sections?: unknown; tasks?: unknown; plan?: unknown;
    plan_path?: unknown; workspace_plan_path?: unknown; workspace_plan_reason?: unknown; workspace_plan_existing_path?: unknown; plan_source?: unknown;
    options?: Array<{ id?: unknown; label?: unknown; action?: unknown; accepts_text?: unknown }>;
    implemented?: unknown; modified_files?: unknown; completed_work?: unknown; validation_evidence?: unknown; risks?: unknown;
  };
  const isGate2 = rec.gate === 'gate_2';
  const hasArtifact = _artifactFileExists(planPath);
  if (!hasArtifact && !isGate2) return promptPayload;
  const { plan_sections: _s, tasks: _t, plan, plan_path: _pp, workspace_plan_path: _wpp, workspace_plan_reason: _wpr, workspace_plan_existing_path: _wpe, plan_source: _ps, options, implemented, modified_files, completed_work, validation_evidence, risks, ...rest } = rec;
  const compactOpts = Array.isArray(options)
    ? options.map((o) => ({ id: o.id, label: o.label, action: o.action, ...(o.accepts_text ? { accepts_text: true } : {}) }))
    : options;
  if (isGate2) {
    const rawImpl = typeof implemented === 'string' ? implemented.trim() : '';
    const compactImpl = rawImpl.length > 320 ? `${rawImpl.slice(0, 317)}...` : rawImpl;
    const compactWork = Array.isArray(completed_work) ? compactCompletedWorkForEnvelope(completed_work as Array<{ id?: unknown; agent?: unknown; task?: unknown; summary?: unknown; files_modified?: unknown }>) : completed_work;
    return {
      ...rest,
      ...(compactOpts !== undefined ? { options: compactOpts } : {}),
      ...(implemented !== undefined ? { implemented: compactImpl } : {}),
      ...(modified_files !== undefined ? { modified_files } : {}),
      ...(completed_work !== undefined ? { completed_work: compactWork } : {}),
      ...(validation_evidence !== undefined ? { validation_evidence } : {}),
      ...(risks !== undefined ? { risks } : {})
    } as T;
  }
  const rawPlan = typeof plan === 'string' ? plan.trim() : '';
  const artifactLabel = _sanitizeCompactionLabel(planPath);
  const compactPlan = rawPlan.length > 90 ? `${rawPlan.slice(0, 80).trimEnd()}... (in ${artifactLabel})` : rawPlan;
  return { ...rest, ...(compactOpts !== undefined ? { options: compactOpts } : {}), ...(compactPlan ? { plan: compactPlan } : {}) } as T;
}

export function compactTodosForEnvelope(todos: unknown): unknown {
  if (!Array.isArray(todos)) return todos;
  return todos.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const t = item as Record<string, unknown>;
    const raw = String(t.content || t.task || '');
    return { id: t.id, content: raw.length > 72 ? `${raw.slice(0, 69)}...` : raw, agent: t.agent || 'agent', status: t.status || 'pending' };
  });
}

export function compactTasksForEnvelope(tasks: unknown): unknown {
  if (!Array.isArray(tasks)) return [];
  return tasks.map((t) => {
    if (!t || typeof t !== 'object') return t;
    const item = t as Record<string, unknown>;
    return { id: item.id, agent: item.agent || 'agent', status: item.status || 'pending' };
  });
}

export function compactCompletedWorkForEnvelope(work: Array<{ id?: unknown; agent?: unknown; task?: unknown; summary?: unknown; files_modified?: unknown }>): unknown[] {
  return work.map((w) => {
    const t = String(w.task || '');
    const s = String(w.summary || '');
    return {
      id: w.id, agent: w.agent,
      task: t.length > 120 ? `${t.slice(0, 117)}...` : t,
      summary: s.length > 140 ? `${s.slice(0, 137)}...` : s,
      ...(Array.isArray(w.files_modified) && w.files_modified.length > 0 ? { files_modified: w.files_modified } : {})
    };
  });
}

export function compactTodoDirectiveForEnvelope(directive: unknown): unknown {
  if (!directive || typeof directive !== 'object') return directive;
  const { native_payload: _dropNative, markdown_checklist: _dropMd, ...rest } = directive as Record<string, unknown>;
  return rest;
}

export function getGate1PickerOptions(choices: string[], customLabel: string): Array<HitlPickerOptionLike & { id: string; action: string }> {
  return [
    { id: '1', label: choices[0], action: 'approve', description: 'Approve the action plan and advance directly to Phase 2 (Foundation & Tooling).' },
    { id: '2', label: choices[1], action: 'regenerate', description: 'Reject the action plan and instruct Kage to regenerate the Phase 1 action plan.' },
    { id: customLabel, label: customLabel, action: 'refine', accepts_text: true, description: 'Type any custom instruction (e.g. "use Postgres instead of SQLite"). It is applied as refinement guidance and the plan is regenerated.' }
  ];
}

export function compactGate1EnvelopeParts<T extends object>(
  promptPayload: T,
  syncBundle: { todos: unknown; client_todo_directive: unknown },
  planPath: string | null
): { interactivePrompt: T; todos: unknown; directive: unknown } {
  return {
    interactivePrompt: compactInteractivePromptPayload(promptPayload, planPath),
    todos: compactTodosForEnvelope(syncBundle.todos),
    directive: compactTodoDirectiveForEnvelope(syncBundle.client_todo_directive)
  };
}

function _formatEvidenceChecks(ev: ValidationEvidence): string {
  return Array.isArray(ev.checks) && ev.checks.length > 0 ? ev.checks.join('; ') : 'No verification entries recorded';
}

/**
 * Read back an already-persisted `plan.md`. Gate prompts are re-rendered from
 * `status.json` (which may have been compacted, or written by another process),
 * so the artifact is the durable copy of the approved plan.
 */
function _readPlanFromContractJsonl(realDir: string): string {
  const contractPath = path.join(realDir, CONTRACT_JSONL_NAME);
  if (!fs.existsSync(contractPath) || !fs.lstatSync(contractPath).isFile()) return '';
  const lines = fs.readFileSync(contractPath, 'utf8').split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(lines[i]) as Record<string, unknown> | null;
    } catch (err) {
      swallow(err, 'gate_payload.readPlanArtifact.parseLine');
      continue;
    }
    if (!parsed || !(parsed.record_type === 'plan' || parsed.plan || parsed.content)) continue;
    const plan = parsed.content || parsed.plan;
    if (typeof plan === 'string' && plan.trim()) return plan.trim();
  }
  return '';
}

export function readPlanArtifact(resolvedTaskDir?: string | null): string {
  if (!resolvedTaskDir) return '';
  try {
    const realDir = fs.realpathSync(resolvedTaskDir);
    const contractPlan = _readPlanFromContractJsonl(realDir);
    if (contractPlan) return contractPlan;
    const legacyPath = path.join(realDir, LEGACY_PLAN_ARTIFACT_NAME);
    if (fs.existsSync(legacyPath) && fs.lstatSync(legacyPath).isFile()) {
      return fs.readFileSync(legacyPath, 'utf8').trim();
    }
    return '';
  } catch (err) {
    swallow(err, 'gate_payload.readPlanArtifact');
    return '';
  }
}

/**
 * Split the plan into its markdown headings so a client can render (or link to)
 * the approved sections instead of one opaque blob.
 */
export function buildPlanSections(planText?: string | null): PlanSection[] {
  const lines = String(planText || '').split(/\r?\n/);
  const sections: PlanSection[] = [];
  let title = '';
  let body: string[] = [];
  const flush = (): void => {
    const content = body.join('\n').trim();
    if (title || content) sections.push({ title: title || 'Preamble', content });
    body = [];
  };
  for (const line of lines) {
    const heading = /^#{1,6}\s+(.*\S)\s*$/.exec(line);
    if (heading) {
      flush();
      title = heading[1];
      continue;
    }
    body.push(line);
  }
  flush();
  return sections;
}

/** Render recorded tasks as a plan body when no plan text survived anywhere. */
function planFromTasks(status?: Record<string, unknown> | null): string {
  const rawTasks = status && Array.isArray(status.tasks) ? status.tasks : [];
  const tasks = rawTasks as DeliveryTaskLike[];
  return tasks
    .filter((t) => t && (t.task || t.id))
    .map((t) => `- [${String(t.agent || 'agent')}] (${String(t.id || 'task')}) ${String(t.task || 'recorded task')}`)
    .join('\n');
}

/**
 * Resolve the Gate 1 plan from every real source in order of authority, so the
 * approver always receives a path and non-empty content: the dispatch result,
 * the persisted status, the `plan.md` artifact, then the recorded tasks.
 */
export function resolveGate1Plan(
  status: Record<string, unknown> | null | undefined,
  resolvedTaskDir: string | null | undefined,
  planText?: unknown,
  projectPath?: string | null
): ResolvedPlan {
  const explicit = planText === undefined || planText === null ? '' : String(planText);
  if (explicit.trim()) return { content: explicit, source: 'dispatch_result' };
  const artifact = readPlanArtifact(resolvedTaskDir);
  const persisted = String((status && status.plan) || '');
  const artifactSource: PlanSourceKind = (resolvedTaskDir && fs.existsSync(path.join(resolvedTaskDir, CONTRACT_JSONL_NAME)))
    ? 'contract.jsonl'
    : 'plan.md';
  if (artifact && (!persisted.trim() || artifact.length >= persisted.trim().length)) {
    return { content: artifact, source: artifactSource };
  }
  if (persisted.trim()) return { content: persisted, source: 'status' };
  if (artifact) return { content: artifact, source: artifactSource };
  const workspacePlan = readWorkspacePlanFile(projectPath || (status && typeof status.project_path === 'string' ? status.project_path : null), resolvedTaskDir);
  const statusPrompt = status && typeof status.prompt === 'string' ? status.prompt.trim() : '';
  const statusTaskId = status && typeof status.task_id === 'string' ? status.task_id.trim() : '';
  if (workspacePlan.trim() && (!statusPrompt || isWorkspacePlanOwnedByTask(workspacePlan, { taskId: statusTaskId, prompt: statusPrompt }))) {
    return { content: workspacePlan, source: 'workspace_plan.md' };
  }
  const fromTasks = planFromTasks(status).trim();
  if (fromTasks) return { content: fromTasks, source: 'recorded_tasks' };
  return { content: PLAN_MISSING_NOTICE, source: 'not_recorded' };
}

/** One short line of a task's recorded result, for the Gate 2 summary. */
export function taskSummaryLine(task: DeliveryTaskLike): string {
  const raw = typeof task.result === 'string'
    ? task.result
    : (typeof task.summary === 'string' ? task.summary : '');
  const flat = raw.replace(/\s+/g, ' ').trim();
  return flat.length > 240 ? `${flat.slice(0, 237)}...` : flat;
}

/** Per-task list of the validation commands an executor actually reported. */
export function collectValidationEvidence(tasks: DeliveryTaskLike[]): ValidationEvidence[] {
  const evidence: ValidationEvidence[] = [];
  for (const task of tasks) {
    const checks = Array.isArray(task.validation)
      ? (task.validation as unknown[]).map((v) => String(v).trim()).filter(Boolean)
      : [];
    evidence.push({
      task_id: String(task.id || 'unknown'),
      agent: String(task.agent || 'agent'),
      status: String(task.status || 'unknown'),
      checks
    });
  }
  return evidence;
}

/**
 * Gate 2 risks are derived from recorded workflow state only: review findings,
 * a blocked review, unfinished tasks, tasks without validation evidence, and a
 * withheld confidence score. An empty list means nothing was recorded, which is
 * stated as such rather than presented as a clean bill of health.
 */
export function buildDeliveryRisks({ tasks = [], review = null, confidence }: DeliveryRiskInput = {}): string[] {
  const risks: string[] = [];
  const reviewObj = review || {};
  const findings = Array.isArray(reviewObj.findings) ? reviewObj.findings as unknown[] : [];
  for (const finding of findings) {
    const text = typeof finding === 'string' ? finding : JSON.stringify(finding);
    if (text && text.trim()) risks.push(text.trim());
  }
  if (reviewObj.approved === false) {
    risks.push(String(reviewObj.reason || 'Kage review did not approve delivery.'));
  }
  for (const task of tasks) {
    const status = String(task.status || '').toLowerCase();
    if (status !== 'completed' && status !== 'done') {
      risks.push(`Task ${String(task.id || '(no id)')} (${String(task.agent || 'agent')}) status: ${String(task.status || 'unknown')}`);
    }
  }
  const completed = tasks.filter((t) => ['completed', 'done'].includes(String(t.status || '').toLowerCase()));
  const unvalidated = completed.filter((t) => !Array.isArray(t.validation) || (t.validation as unknown[]).filter(Boolean).length === 0);
  if (unvalidated.length > 0) {
    risks.push(`No validation evidence recorded for: ${unvalidated.map((t) => String(t.id || '(no id)')).join(', ')}`);
  }
  if (typeof confidence === 'number' && confidence < 100) {
    risks.push(`Kage confidence below 100 (${confidence}%).`);
  }
  return risks.length > 0 ? risks : ['No risks recorded in workflow state.'];
}

function _buildGate1MarkdownLines(
  data: NormalizedGatePreview,
  options: { summaryOnly?: boolean } = {}
): string[] {
  const lines: string[] = [
    `### ${data.heading}`,
    '',
    `- **Source:** \`${data.planSource}\``,
    `- **Plan Artifact:** ${data.planPath ? `\`${data.planPath}\`` : '`plan_path: null (not persisted)`'}`
  ];
  if (data.workspacePlanPath) lines.push(`- **Workspace Plan:** \`${data.workspacePlanPath}\``);
  else if (data.workspacePlanReason) { const note = formatWorkspacePlanDiagnosticNote(data.workspacePlanReason, data.workspacePlanExistingPath); if (note) lines.push(`- **Workspace Plan:** ${note}`); }
  const compact = _isCompactGate1Preview(data);
  if (compact && options.summaryOnly) {
    lines.push('', `#### Plan Summary (${data.sections.length || 1} section(s), ${data.planText.length} chars)`);
    lines.push(buildPlanOutlineSummary(data.sections, data.planText, data.planPath));
    if (data.tasks.length > 0) {
      lines.push('', `- **Planned Subtasks:** ${data.tasks.length} task(s) (see \`tasks\`)`);
    }
    return lines;
  } else if (data.sections.length > 0) {
    let remainingBudget = compact ? 1100 : Infinity;
    for (let i = 0; i < data.sections.length; i++) {
      const sec = data.sections[i];
      if (!compact) {
        lines.push('', `#### ${sec.title || 'Plan'}`, sec.content ? _clipPreviewText(sec.content, 32000, data.planPath) : '_No details recorded in this section._');
      } else if (i < 4 && remainingBudget > 100) {
        const cap = Math.min(240, remainingBudget);
        const rendered = sec.content ? _compactGate1Text(sec.content, cap, data.planPath) : '_No details recorded in this section._';
        remainingBudget -= rendered.length;
        lines.push('', `#### ${sec.title || 'Plan'}`, rendered);
      } else {
        lines.push('', `#### ${sec.title || 'Plan'}`, `_Full section (${(sec.content || '').length} chars) in ${_sanitizeCompactionLabel(data.planPath)}._`);
      }
    }
  } else {
    const rendered = compact
      ? _compactGate1Text(data.planText || PLAN_MISSING_NOTICE, 280, data.planPath)
      : _clipPreviewText(data.planText || PLAN_MISSING_NOTICE, 32000, data.planPath);
    lines.push('', '#### Action Plan', rendered);
  }
  const taskCap = compact ? 4 : 32;
  if (data.tasks.length > 0) {
    lines.push('', `#### Parsed Execution Subtasks (${data.tasks.length})`);
    for (const item of data.tasks.slice(0, taskCap)) {
      const taskText = compact && item.task.length > 80 ? `${item.task.slice(0, 77)}...` : item.task;
      lines.push(`- \`@${item.agent}\` \`${item.id}\` — ${taskText} \`[${item.status}]\``);
    }
    if (data.tasks.length > taskCap) lines.push(`- ... (+${data.tasks.length - taskCap} more)`);
  }
  return lines;
}

function _buildGate2MarkdownLines(data: NormalizedGatePreview, options: { summaryOnly?: boolean } = {}): string[] {
  const confLabel = data.confidence !== null ? `${data.confidence}%` : 'unrecorded';
  if (options.summaryOnly) {
    const workList = data.completedWork.length === 0 ? 'none' : data.completedWork.slice(0, 8).map((w) => `@${w.agent || 'agent'} ${w.id || 'task'}`).join(', ');
    const filesList = data.modifiedFiles.length === 0 ? 'none' : data.modifiedFiles.slice(0, 12).map((f) => `\`${f}\``).join(', ');
    const evList = data.validationEvidence.length === 0 ? 'none recorded' : data.validationEvidence.slice(0, 8).map((ev) => `${ev.task_id}: ${_formatEvidenceChecks(ev)}`).join('; ');
    const riskList = data.risks.length === 0 ? 'none' : data.risks.slice(0, 6).join('; ');
    return [
      `### ${data.heading}`,
      `- **Confidence:** ${confLabel}${data.reportPath ? ` | **Report:** \`${data.reportPath}\`` : ''}`,
      `- **Work (${data.completedWork.length}):** ${workList}`,
      `- **Files (${data.modifiedFiles.length}):** ${filesList}`,
      `- **Checks:** ${evList}`,
      `- **Risks:** ${riskList}`
    ];
  }
  const lines: string[] = [
    `### ${data.heading}`,
    '',
    `- **Confidence:** ${confLabel}`
  ];
  if (data.reportPath) lines.push(`- **Report Artifact:** \`${data.reportPath}\``);
  lines.push('', '#### Implemented Summary', _clipPreviewText(data.implemented || 'No completed tasks recorded.', 16000, data.reportPath));
  lines.push('', `#### Completed Agent Work (${data.completedWork.length})`);
  if (data.completedWork.length === 0) {
    lines.push('- No completed agent subtasks recorded in workflow state.');
  } else {
    for (const item of data.completedWork.slice(0, 32)) {
      const detail = item.summary ? ` — ${item.summary}` : '';
      lines.push(`- \`@${item.agent || 'agent'}\` \`${item.id || 'task'}\` — ${item.task || '(untitled)'}${detail}`);
    }
    if (data.completedWork.length > 32) lines.push(`- ... (+${data.completedWork.length - 32} more)`);
  }
  lines.push('', `#### Changed Files (${data.modifiedFiles.length})`);
  if (data.modifiedFiles.length === 0) {
    lines.push('- none reported');
  } else {
    for (const filePath of data.modifiedFiles.slice(0, 50)) lines.push(`- \`${filePath}\``);
    if (data.modifiedFiles.length > 50) lines.push(`- ... (+${data.modifiedFiles.length - 50} more)`);
  }
  lines.push('', '#### Verification Evidence');
  if (data.validationEvidence.length === 0) {
    lines.push('- No validation entries recorded in workflow state.');
  } else {
    for (const ev of data.validationEvidence.slice(0, 32)) {
      lines.push(`- \`${ev.task_id}\` (\`@${ev.agent}\`): ${_formatEvidenceChecks(ev)}`);
    }
    if (data.validationEvidence.length > 32) lines.push(`- ... (+${data.validationEvidence.length - 32} more)`);
  }
  lines.push('', '#### Risks & Findings');
  if (data.risks.length === 0) {
    lines.push('- No risks recorded in workflow state.');
  } else {
    for (const risk of data.risks.slice(0, 32)) lines.push(`- ${risk}`);
    if (data.risks.length > 32) lines.push(`- ... (+${data.risks.length - 32} more)`);
  }
  return lines;
}

/**
 * Render an OMP-style Markdown preview panel for Gate 1 or Gate 2, reusing the
 * canonical gate payload fields so every harness displays identical evidence.
 */
export function buildGatePreviewMarkdown(
  prompt: HitlGatePromptLike,
  options: { webPickerUrl?: string; summaryOnly?: boolean } = {}
): string {
  const data = _normalizeGatePreview(prompt);
  const lines = data.isGate2
    ? _buildGate2MarkdownLines(data, { summaryOnly: options.summaryOnly })
    : _buildGate1MarkdownLines(data, { summaryOnly: options.summaryOnly });
  if (options.webPickerUrl) {
    lines.push('', `- **Web picker:** ${options.webPickerUrl}`);
  }
  return lines.join('\n');
}

/**
 * Render a structured review block for Antigravity `ask_question`,
 * formatted in canonical OMP-style Markdown with sections, artifact links,
 * and Web Picker URL intact.
 */
export function buildAskQuestionPreview(
  prompt: HitlGatePromptLike,
  options: { webPickerUrl?: string; summaryOnly?: boolean } = {}
): string {
  const data = _normalizeGatePreview(prompt);
  const markdown = buildGatePreviewMarkdown(prompt, options);
  return `${markdown}\n\n**${data.questionLine}**`;
}

function _renderGate1PreviewHtml(data: NormalizedGatePreview, esc: (value: unknown) => string): string {
  const compact = _isCompactGate1Preview(data);
  const pathHtml = data.planPath
    ? `<code class="pill">${esc(data.planPath)}</code>`
    : '<span class="pill warn">plan_path: null</span>';
  const sectionsHtml = data.sections.length > 0
    ? data.sections.slice(0, compact ? 8 : data.sections.length).map((sec, idx) => {
      const body = compact && idx >= 4
        ? `Full section (${(sec.content || '').length} chars) in ${_sanitizeCompactionLabel(data.planPath)}.`
        : (compact ? _compactGate1Text(sec.content || '', 220, data.planPath) : (sec.content || 'No details recorded in this section.'));
      return `<div class="preview-sec"><h3>${esc(sec.title || 'Plan')}</h3><pre class="pre-plan">${esc(body || 'No details recorded in this section.')}</pre></div>`;
    }).join('\n')
    : `<div class="preview-sec"><h3>Action Plan</h3><pre class="pre-plan">${esc(compact ? _compactGate1Text(data.planText || PLAN_MISSING_NOTICE, 280, data.planPath) : (data.planText || PLAN_MISSING_NOTICE))}</pre></div>`;
  const displayedTasks = compact ? data.tasks.slice(0, 4) : data.tasks;
  const tasksHtml = data.tasks.length > 0
    ? `<div class="preview-sec"><h3>Parsed Execution Subtasks (${data.tasks.length})</h3><ul class="preview-list">${displayedTasks.map((t) => `<li><span class="pill">@${esc(t.agent)}</span> <code>${esc(t.id)}</code> ${esc(t.task)} <span class="pill">${esc(t.status)}</span></li>`).join('\n')}</ul></div>`
    : '';
  return `<section class="preview" aria-label="Plan Review">
<div class="preview-head"><h2>${esc(data.heading)}</h2><div class="meta"><span class="pill">source: ${esc(data.planSource)}</span> ${pathHtml}</div></div>
${sectionsHtml}
${tasksHtml}
</section>`;
}

function _renderGate2PreviewHtml(data: NormalizedGatePreview, esc: (value: unknown) => string): string {
  const confLabel = data.confidence !== null ? `${data.confidence}%` : 'unrecorded';
  const reportHtml = data.reportPath ? `<code class="pill">${esc(data.reportPath)}</code>` : '';
  const workHtml = data.completedWork.length > 0
    ? data.completedWork.map((w) => `<li><span class="pill">@${esc(w.agent || 'agent')}</span> <code>${esc(w.id || 'task')}</code> ${esc(w.task || '')}${w.summary ? ` — ${esc(w.summary)}` : ''}</li>`).join('\n')
    : '<li>No completed agent subtasks recorded in workflow state.</li>';
  const filesHtml = data.modifiedFiles.length > 0
    ? data.modifiedFiles.map((f) => `<li><code>${esc(f)}</code></li>`).join('\n')
    : '<li>none reported</li>';
  const evidenceHtml = data.validationEvidence.length > 0
    ? data.validationEvidence.map((ev) => `<li><code>${esc(ev.task_id)}</code> (@${esc(ev.agent)}): ${esc(_formatEvidenceChecks(ev))}</li>`).join('\n')
    : '<li>No validation entries recorded in workflow state.</li>';
  const risksList = data.risks.length > 0 ? data.risks : ['No risks recorded in workflow state.'];
  const risksHtml = risksList.map((r) => `<li>${esc(r)}</li>`).join('\n');
  return `<section class="preview" aria-label="Delivery Review">
<div class="preview-head"><h2>${esc(data.heading)}</h2><div class="meta"><span class="pill">Confidence: ${esc(confLabel)}</span> ${reportHtml}</div></div>
<div class="preview-sec"><h3>Implemented Summary</h3><pre class="pre-plan">${esc(data.implemented || 'No completed tasks recorded.')}</pre></div>
<div class="preview-sec"><h3>Completed Agent Work (${data.completedWork.length})</h3><ul class="preview-list">${workHtml}</ul></div>
<div class="preview-sec"><h3>Changed Files (${data.modifiedFiles.length})</h3><ul class="preview-list">${filesHtml}</ul></div>
<div class="preview-sec"><h3>Verification Evidence</h3><ul class="preview-list">${evidenceHtml}</ul></div>
<div class="preview-sec"><h3>Risks &amp; Findings</h3><ul class="preview-list">${risksHtml}</ul></div>
</section>`;
}

/**
 * Render an HTML review preview block for OMP `ask` forms and the Web Picker
 * page. Note: never emit the word "checked" in static labels/markup so the
 * fail-closed radio selection test stays unambiguous.
 */
export function renderGatePreviewHtml(
  prompt: HitlGatePromptLike,
  escapeHtml: (value: unknown) => string
): string {
  const data = _normalizeGatePreview(prompt);
  return data.isGate2 ? _renderGate2PreviewHtml(data, escapeHtml) : _renderGate1PreviewHtml(data, escapeHtml);
}