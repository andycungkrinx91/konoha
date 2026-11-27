/**
 * src/code_intel/ddl.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

export type { AdditiveColumnSpec } from '@konoha/domain';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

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
} = domain.codeIntelDdl;
