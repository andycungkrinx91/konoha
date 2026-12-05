/**
 * src/code_intel/search_setup.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

export type { SearchSetupOptions, SearchEarlyReturn, PreparedSearchSetup } from '@konoha/domain';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  resolveRoot,
  prepareSearchSetup,
  prepareSearchSetupAsync,
  describeMissingRoot
} = domain.codeIntelSearchSetup;
