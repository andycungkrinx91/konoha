/**
 * src/live_activity_state.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { LiveExecutionState, HarnessAgentState, LiveAgentRecord, LiveExecutionToken, RecordLiveAgentMeta, RecordLiveAgentOptions, LiveAgentHandoffRecord, LiveActivityBusEvent } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  DISK_WRITE_COALESCE_MS, HANDOFF_RETENTION_MS, LIVE_ACTIVE_TTL_MS,
  LIVE_EXECUTING_TTL_MS, LIVE_WAITING_TTL_MS, SELF_LOGGING_TOOLS,
  SESSION_LIVE_WINDOW_MS, TOOL_CALL_LIVE_BURST_MS, TOOL_DEFAULT_AGENTS,
  UNATTRIBUTED_AGENTS, beginLiveToolExecution, clearLiveAgentHandoffs,
  clearLiveAgentPid, clearSessionAgentOverride, endLiveToolExecution,
  flushPendingDiskWrites, getLiveAgentsDir, getSessionAgentOverride,
  inferAgentFromTool, inferSessionOwnerHint, isSelfLoggingTool,
  isUnattributedAgent, liveActivityEvents, normalizeHarnessState,
  readLiveAgentHandoffs, readLiveAgentStates, recordLiveAgentHandoff,
  recordLiveAgentState, resetLiveActivityMemory, resolveAttributedAgent,
  setSessionAgentOverride
} = kernel.liveActivityState;
