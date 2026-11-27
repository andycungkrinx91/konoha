/**
 * src/memory_brain_ddl.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { SqliteConnectionLike } from './db_schema_repairs';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  PERSONA_MEMORY_V8_COLUMNS,
  MEMORY_BRAIN_V8_DDL,
  applyMemoryBrainAdditiveColumns,
  hasCanonicalMemoryBrainLayout,
  backfillExistingPersonaMemories,
  applyMemoryBrainMigration
} = kernel;
