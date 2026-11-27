/**
 * src/db_bridges.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

const exportedObj: typeof KernelApi.dbBridges = loadWorkspacePackage<typeof KernelApi>(
  '@konoha/kernel',
  'kernel'
).dbBridges;

export = exportedObj;
