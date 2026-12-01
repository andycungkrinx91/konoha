/**
 * src/mcp_orphan_guard.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { StdioGuardOptions, DaemonGuardOptions } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  pidAlive, readPidFile, startDaemonOrphanGuard,
  startStdioOrphanGuard
} = kernel.mcpOrphanGuard;
