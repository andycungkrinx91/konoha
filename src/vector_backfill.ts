/**
 * src/vector_backfill.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { BackfillStatementLike, BackfillConnectionLike, BackfillProgress } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  backfillAllEmbeddings, indexSingleSkillChunks
} = kernel.vectorBackfill;
