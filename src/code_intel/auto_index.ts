/**
 * src/code_intel/auto_index.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  AUTO_INDEX_MAX_FILES,
  AUTO_INDEX_TIMEOUT_MS,
  isUsableRoot,
  ensureRootIndexed,
  ensureRootIndexedAsync,
  describeMissingRoot
} = domain.codeIntelAutoIndex;
