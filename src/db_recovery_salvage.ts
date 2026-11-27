/**
 * src/db_recovery_salvage.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { RejectedObjectEntry, TableDdlFailure, TableDdlSuccess, TableDdlResult, SalvagePassResult, SalvageOptions } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  buildSafeTableDdl, createSchemaNeutralizedProbe, quoteIdent,
  salvageDatabase, salvageViaNeutralizedSchema
} = kernel.dbRecoverySalvage;
