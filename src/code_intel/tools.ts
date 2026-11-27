/**
 * src/code_intel/tools.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

export type { CodeIntelToolArgs } from '@konoha/domain';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  code_index,
  code_index_async,
  code_search,
  code_search_async,
  code_symbol,
  code_symbol_async,
  code_context,
  code_context_async,
  code_impact,
  code_impact_async,
  code_related,
  code_related_async,
  code_status,
  code_remove
} = domain.codeIntelTools;
