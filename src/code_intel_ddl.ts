/**
 * src/code_intel_ddl.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { AdditiveColumnSpec } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  CODE_INTELLIGENCE_DDL,
  CODE_INTELLIGENCE_V7_DDL,
  CODE_INTELLIGENCE_FTS_DDL,
  CODE_CHUNKS_CANONICAL_COLUMNS,
  V7_ADDITIVE_COLUMNS,
  applyV7AdditiveColumns,
  hasCanonicalCodeChunksLayout,
  ensureCodeChunksCanonicalLayout,
  ensureCodeChunksFts
} = kernel;
