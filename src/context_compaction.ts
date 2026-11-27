/**
 * src/context_compaction.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

const exportedObj: typeof KernelApi.contextCompaction = loadWorkspacePackage<typeof KernelApi>(
  '@konoha/kernel',
  'kernel'
).contextCompaction;

export = exportedObj;
