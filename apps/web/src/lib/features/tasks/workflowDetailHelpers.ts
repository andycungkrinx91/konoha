import type {
  GateEnvelope,
  TaskRecord,
  TaskWorkflowSnapshot,
  WorkflowBrief,
  WorkflowTodoItem
} from '#lib/shared/api/contracts.ts';
import { normalizeGate1ViewModel } from './gateReviewHelpers.ts';

export type Gate1ViewModelSnapshot = ReturnType<typeof normalizeGate1ViewModel>;
export type WorkflowTodoBadge = 'pending' | 'in_progress' | 'done' | 'failed';

export interface NormalizedWorkflowTodo {
  id: string;
  title: string;
  agent: string | null;
  badge: WorkflowTodoBadge;
  statusLabel: string;
  parallelGroup: string | null;
}

export interface WorkflowTodoProgress {
  total: number;
  done: number;
  inProgress: number;
  failed: number;
  pending: number;
  percent: number;
  items: NormalizedWorkflowTodo[];
}

export interface NormalizedWorkflowBrief {
  objective: string;
  planReference: string | null;
  validationCriteria: string | null;
  createdAt: string | null;
  boundaries: {
    zeroSlop: boolean | null;
    circuitBreakerActive: boolean | null;
    tokenBudget: number | null;
    maxRemediations: number | null;
  };
}

export function normalizeWorkflowTodoStatus(rawStatus: unknown): {
  badge: WorkflowTodoBadge;
  label: string;
} {
  const s = String(rawStatus || 'pending').trim().toLowerCase();
  if (s === 'done' || s === 'completed' || s === 'verified' || s === 'passed') {
    return { badge: 'done', label: 'Done' };
  }
  if (s === 'in_progress' || s === 'running' || s === 'active' || s === 'remediating') {
    return { badge: 'in_progress', label: 'In Progress' };
  }
  if (s === 'blocked') {
    return { badge: 'failed', label: 'Blocked' };
  }
  if (s === 'failed' || s === 'error' || s === 'timed_out') {
    return { badge: 'failed', label: 'Failed' };
  }
  return { badge: 'pending', label: 'Pending' };
}

export function normalizeWorkflowTodos(rawTasks?: WorkflowTodoItem[] | null): WorkflowTodoProgress {
  const list = Array.isArray(rawTasks) ? rawTasks : [];
  const items: NormalizedWorkflowTodo[] = list.map((item, idx) => {
    const title = String(item?.task || item?.title || item?.content || `Sub-task ${idx + 1}`).trim();
    const agentRaw = typeof item?.agent === 'string' ? item.agent.trim() : '';
    const parallelRaw = typeof item?.parallel_group === 'string' ? item.parallel_group.trim() : '';
    const { badge, label } = normalizeWorkflowTodoStatus(item?.status);
    return {
      id: String(item?.id || `todo_${idx + 1}`),
      title: title || `Sub-task ${idx + 1}`,
      agent: agentRaw || null,
      badge,
      statusLabel: label,
      parallelGroup: parallelRaw || null
    };
  });

  let done = 0;
  let inProgress = 0;
  let failed = 0;
  let pending = 0;
  for (const it of items) {
    if (it.badge === 'done') done++;
    else if (it.badge === 'in_progress') inProgress++;
    else if (it.badge === 'failed') failed++;
    else pending++;
  }
  const total = items.length;
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;

  return { total, done, inProgress, failed, pending, percent, items };
}

export function normalizeWorkflowBrief(brief?: WorkflowBrief | null): NormalizedWorkflowBrief | null {
  if (!brief || typeof brief !== 'object') return null;
  const objective = typeof brief.objective === 'string' ? brief.objective.trim() : '';
  const planReference = typeof brief.plan_reference === 'string' && brief.plan_reference.trim()
    ? brief.plan_reference.trim()
    : null;
  const validationCriteria = typeof brief.validation_criteria === 'string' && brief.validation_criteria.trim()
    ? brief.validation_criteria.trim()
    : null;
  const createdAt = typeof brief.created_at === 'string' && brief.created_at.trim()
    ? brief.created_at.trim()
    : null;
  const b = brief.architecture_boundaries;
  const hasBoundaries = Boolean(b && typeof b === 'object');

  if (!objective && !planReference && !validationCriteria && !hasBoundaries) {
    return null;
  }

  return {
    objective: objective || 'Execution brief recorded without an explicit objective line.',
    planReference,
    validationCriteria,
    createdAt,
    boundaries: {
      zeroSlop: typeof b?.zero_slop === 'boolean' ? b.zero_slop : null,
      circuitBreakerActive: typeof b?.circuit_breaker_active === 'boolean' ? b.circuit_breaker_active : null,
      tokenBudget: typeof b?.token_budget === 'number' && Number.isFinite(b.token_budget) ? b.token_budget : null,
      maxRemediations: typeof b?.max_remediations === 'number' && Number.isFinite(b.max_remediations) ? b.max_remediations : null
    }
  };
}

export function resolvePlanModelWithWorkflow(
  task: TaskRecord | null,
  gate: GateEnvelope | null,
  workflow?: TaskWorkflowSnapshot | null
): Gate1ViewModelSnapshot {
  const safeTask: TaskRecord = task || { id: '' };
  const base = normalizeGate1ViewModel(safeTask, gate);
  const wfTasks = normalizeWorkflowTodos(workflow?.tasks).items.map((item) => ({
    id: item.id,
    agent: item.agent || 'unassigned',
    task: item.title,
    status: item.statusLabel.toLowerCase()
  }));

  if (!base.isPlanMissing) {
    return base.tasks.length === 0 && wfTasks.length > 0
      ? { ...base, tasks: wfTasks }
      : base;
  }

  const wfPlan = typeof workflow?.plan === 'string' ? workflow.plan.trim() : '';
  if (!wfPlan) {
    return base.tasks.length === 0 && wfTasks.length > 0
      ? { ...base, tasks: wfTasks }
      : base;
  }

  return normalizeGate1ViewModel(safeTask, {
    ...gate,
    gate: 'gate_1',
    status: workflow?.phase || gate?.status || safeTask.status || 'in_progress',
    plan: wfPlan,
    plan_path: workflow?.plan_path ?? gate?.plan_path ?? null,
    plan_source: 'plan.md',
    tasks: wfTasks.length > 0 ? wfTasks : base.tasks
  });
}

export function formatPhaseLabel(phase?: string | null): string {
  const raw = String(phase || 'draft').trim();
  if (!raw) return 'Draft';
  return raw
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}
