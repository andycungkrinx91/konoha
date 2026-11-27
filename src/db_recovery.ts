/**
 * src/db_recovery.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

const exportedObj: typeof KernelApi.dbRecovery = loadWorkspacePackage<typeof KernelApi>(
  '@konoha/kernel',
  'kernel'
).dbRecovery;

export = exportedObj;
