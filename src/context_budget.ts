/**
 * src/context_budget.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { MiddleAnchorRange, SlicePreservingOptions } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  ANCHOR_LINE_RE, extractKeyMiddleAnchors, sliceBytesPreservingHeadMiddleTail,
  slicePreservingHeadMiddleTail
} = kernel.contextBudget;
