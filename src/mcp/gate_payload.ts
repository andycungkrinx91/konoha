'use strict';

/**
 * Pure builders for the human-facing parts of a HITL gate: the plan artifact
 * that Gate 1 approval is about, and the delivery evidence Gate 2 sign-off is
 * about. They hold no gate flow, touch no database and write no workflow status,
 * so they can be reused by the MCP prompt, the HTML picker and the JSON API.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

export const PLAN_ARTIFACT_NAME = 'plan.md';

export const PLAN_MISSING_NOTICE = 'Plan text was not recorded for this task. Regenerate the plan (option 2) before approving.';

export type PlanSourceKind = 'dispatch_result' | 'status' | 'plan.md' | 'recorded_tasks' | 'not_recorded';

export interface PlanSection {
  title: string;
  content: string;
}

export interface ResolvedPlan {
  content: string;
  source: PlanSourceKind;
}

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

/**
 * Read back an already-persisted `plan.md`. Gate prompts are re-rendered from
 * `status.json` (which may have been compacted, or written by another process),
 * so the artifact is the durable copy of the approved plan.
 */
export function readPlanArtifact(resolvedTaskDir?: string | null): string {
  if (!resolvedTaskDir) return '';
  try {
    const artifact = path.join(fs.realpathSync(resolvedTaskDir), PLAN_ARTIFACT_NAME);
    if (!fs.lstatSync(artifact).isFile()) return '';
    return fs.readFileSync(artifact, 'utf8').trim();
  } catch (_) {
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
  planText?: unknown
): ResolvedPlan {
  const explicit = planText === undefined || planText === null ? '' : String(planText);
  if (explicit.trim()) return { content: explicit, source: 'dispatch_result' };
  const persisted = String((status && status.plan) || '');
  if (persisted.trim()) return { content: persisted, source: 'status' };
  const artifact = readPlanArtifact(resolvedTaskDir);
  if (artifact) return { content: artifact, source: 'plan.md' };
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