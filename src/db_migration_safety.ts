/**
 * src/db_migration_safety.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type {
  BackupConnLike,
  VerifyBackupResult,
  PreMigrationBackupOptions,
  PreMigrationBackupResult,
  BackupProviderResult,
  BackupDatabaseFn
} from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  verifySqliteBackupFile,
  needsSchemaMigrationOrRepair,
  createAndVerifyPreMigrationBackup,
  restoreFromVerifiedBackupFile
} = kernel;
