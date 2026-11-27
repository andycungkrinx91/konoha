/**
 * src/live_activity_attribution.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  SELF_LOGGING_TOOLS, TOOL_DEFAULT_AGENTS, UNATTRIBUTED_AGENTS,
  inferAgentFromTool, inferSessionOwnerHint, isSelfLoggingTool,
  isUnattributedAgent, resolveAttributedAgent
} = kernel.liveActivityAttribution;
