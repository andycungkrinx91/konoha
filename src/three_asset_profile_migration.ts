/**
 * src/three_asset_profile_migration.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  PROFILE_VOCABULARY_MIGRATION_ID,
  PROFILE_TABLES,
  PROFILE_WIDE,
  applyProfileVocabularyMigration
} = kernel;
