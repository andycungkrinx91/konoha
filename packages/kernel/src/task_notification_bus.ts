'use strict';

export type TaskCompletedHandler = (payload: Record<string, unknown>) => Promise<unknown>;

let registeredHandler: TaskCompletedHandler | null = null;

/** Register the active outbound completion notifier handler (wired by telegram/notifier). */
export function registerTaskCompletedNotifier(handler: TaskCompletedHandler): void {
  registeredHandler = handler;
}

/** Emit a task completion notification to whichever notifier handler is registered. */
export async function emitTaskCompletedNotification(payload: Record<string, unknown>): Promise<unknown> {
  if (!registeredHandler) return null;
  return registeredHandler(payload);
}
