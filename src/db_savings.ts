/**
 * src/db_savings.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

const exportedObj: typeof KernelApi.dbSavings = loadWorkspacePackage<typeof KernelApi>(
  '@konoha/kernel',
  'kernel'
).dbSavings;

export = exportedObj;
