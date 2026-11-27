/**
 * src/swallowed_error.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { SwallowedRecord, SwallowOptions } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  MAX_RECORDS,
  swallow,
  getSwallowed,
  getSwallowedCounts,
  hasFatalSwallowed,
  resetSwallowed
} = kernel;
