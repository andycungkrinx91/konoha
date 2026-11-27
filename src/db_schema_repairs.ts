/**
 * src/db_schema_repairs.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type SqliteStatementLike = KernelApi.RepairSqliteStatementLike;
export type SqliteConnectionLike = KernelApi.RepairSqliteConnectionLike;

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  _renameLegacyClaudeHarnessLabel,
  _mergeLegacyAgyClientRows
} = kernel;
