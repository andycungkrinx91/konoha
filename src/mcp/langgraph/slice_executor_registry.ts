/**
 * LangGraph rebuilds `config.configurable` for its own runtime keys, so a caller's
 * executor cannot ride along there. A function also cannot live in the state schema:
 * the checkpointer serialises state. This registry is the one channel that survives
 * both, keyed by thread so concurrent runs stay isolated.
 */
export type SliceExecutor = (...args: unknown[]) => unknown;
export type SubagentSpawnerFn = (options: Record<string, unknown>) => Promise<Record<string, unknown>>;

const executors = new Map<string, SliceExecutor>();
const spawners = new Map<string, SubagentSpawnerFn>();

export function setSliceExecutor(threadId: string | null | undefined, fn: unknown): void {
  if (!threadId || typeof fn !== 'function') return;
  executors.set(threadId, fn as SliceExecutor);
}

export function getSliceExecutor(threadId: string | null | undefined): SliceExecutor | null {
  return threadId ? executors.get(threadId) || null : null;
}

export function clearSliceExecutor(threadId: string | null | undefined): void {
  if (threadId) executors.delete(threadId);
}

export function setSubagentSpawner(threadId: string | null | undefined, fn: unknown): void {
  if (!threadId || typeof fn !== 'function') return;
  spawners.set(threadId, fn as SubagentSpawnerFn);
}

export function getSubagentSpawner(threadId: string | null | undefined): SubagentSpawnerFn | null {
  return threadId ? spawners.get(threadId) || null : null;
}

export function clearSubagentSpawner(threadId: string | null | undefined): void {
  if (threadId) spawners.delete(threadId);
}
