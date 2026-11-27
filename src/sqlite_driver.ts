/**
 * src/sqlite_driver.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

type Database = KernelApi.SqliteDatabase;
const Database = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel').SqliteDatabase;

export = Database;
