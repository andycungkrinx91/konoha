/**
 * Task lifecycle boundary, implemented by
 * `src/workflow/kage-reviewer/sdlc_manager.js`.
 *
 * CLI, web and MCP all read task state through this shape. Keeping it here
 * rather than inside the workflow folder is what lets those consumers stop
 * depending on `workflow/`.
 */

/** Human approval level a task has reached. */
export type GateLevel = 'none' | 'plan' | 'signoff';

export interface TaskEvidence {
  readonly kind: string;
  readonly detail?: string;
  readonly at?: string;
}

export interface SlopResult {
  readonly score: number;
  readonly findings: number;
  readonly clean: boolean;
}

export interface TaskRecord {
  readonly id: string;
  readonly prompt?: string;
  readonly status?: string;
  readonly hitl_gate?: string;
  readonly plan_approved?: boolean;
  readonly [key: string]: unknown;
}

export interface TaskStorePort {
  generateTaskId(): string;
  createTask(input: Partial<TaskRecord>): TaskRecord;
  getTask(taskId: string): TaskRecord | null;
  listTasks(filter?: Partial<TaskRecord>): TaskRecord[];
  updateTask(taskId: string, patch: Partial<TaskRecord>): TaskRecord;
  deleteTask(taskId: string): boolean;
  recordEvidence(taskId: string, evidence: TaskEvidence): TaskRecord;
  recordSlopResult(taskId: string, result: SlopResult): TaskRecord;
  checkReadiness(taskId: string): { ready: boolean; reasons?: string[] };
  evaluateAntiSlopDeliveryGate(taskId: string): { passed: boolean; reasons?: string[] };
}
