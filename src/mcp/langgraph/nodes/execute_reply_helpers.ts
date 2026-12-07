'use strict';

export interface CompactChildReply {
  status: string;
  task_id: string;
  agent: string | null;
  record_id: string | null;
}

interface ChildTaskLike {
  id: string;
  agent?: string;
  status?: string;
  result?: unknown;
}

const CLI_FALLBACK_EXCERPT_BYTES = 240;

export function extractChildRecordId(spawnRes: Record<string, unknown> | null | undefined): string | null {
  if (!spawnRes || typeof spawnRes !== 'object') return null;
  if (typeof spawnRes.record_id === 'string' && spawnRes.record_id) return spawnRes.record_id;
  const ev = spawnRes.report_evidence;
  if (ev && typeof ev === 'object' && typeof (ev as Record<string, unknown>).record_id === 'string') {
    const id = (ev as Record<string, unknown>).record_id as string;
    if (id) return id;
  }
  return null;
}

export function buildCompactChildBranchResult(params: {
  spawnRes: Record<string, unknown>;
  taskId: string;
  targetAgent: string;
  client: string;
  verifiedSummary: string;
  validation: unknown[];
  combinedSteers: Array<Record<string, unknown>>;
  steeringDirective: string | undefined;
}): Record<string, unknown> {
  const { spawnRes, taskId, targetAgent, client, verifiedSummary, validation, combinedSteers, steeringDirective } = params;
  const recordId = extractChildRecordId(spawnRes);
  const out: Record<string, unknown> = {
    ok: true,
    task_id: taskId,
    record_id: recordId,
    agent: spawnRes.agent || targetAgent,
    client: spawnRes.client || client,
    summary: verifiedSummary,
    status: 'completed',
    spawn_state: 'completed',
    child_execution_verified: true,
    validation
  };
  if (typeof spawnRes.child_pid === 'number') out.child_pid = spawnRes.child_pid;
  if (typeof spawnRes.exit_code === 'number') out.exit_code = spawnRes.exit_code;
  if (typeof spawnRes.read_only_enforced === 'boolean') out.read_only_enforced = spawnRes.read_only_enforced;
  if (typeof spawnRes.effective_cwd === 'string') out.effective_cwd = spawnRes.effective_cwd;
  if (Array.isArray(spawnRes.filesCreated)) out.filesCreated = spawnRes.filesCreated;
  if (Array.isArray(spawnRes.filesModified)) out.filesModified = spawnRes.filesModified;
  if (typeof spawnRes.checkDiskExistence === 'boolean') out.checkDiskExistence = spawnRes.checkDiskExistence;
  if (combinedSteers.length > 0) out.pending_advisor_steers = combinedSteers;
  if (steeringDirective !== undefined) out.steering_directive = steeringDirective;
  return out;
}

export function buildCompactChildReplies(tasks: readonly ChildTaskLike[]): CompactChildReply[] {
  const replies: CompactChildReply[] = [];
  for (const t of tasks) {
    const res = t && t.result && typeof t.result === 'object' ? (t.result as Record<string, unknown>) : null;
    const recordId = extractChildRecordId(res);
    replies.push({
      status: String(t.status || (res && res.status) || 'pending'),
      task_id: String(t.id),
      agent: t.agent ? String(t.agent) : null,
      record_id: recordId
    });
  }
  return replies;
}

export { CLI_FALLBACK_EXCERPT_BYTES };
