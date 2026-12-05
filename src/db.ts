/**
 * src/db.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

const dbExports: KernelApi.KernelDbFacade = loadWorkspacePackage<typeof KernelApi>(
  '@konoha/kernel',
  'kernel'
).dbFacade;

export = dbExports;
