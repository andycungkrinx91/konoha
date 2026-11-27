/**
 * src/embed_threads.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { SmtTopology } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  THREAD_CEILING, embedThreadCount, logicalCpuCount,
  readSmtTopology, threadCountFor
} = kernel.embedThreads;
