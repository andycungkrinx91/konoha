/**
 * src/code_intel/genin_retrieval.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  DEFAULT_MAX_CHARS,
  ensureCodeIndexFresh,
  ensureCodeIndexFreshAsync,
  syncCodebaseMemory,
  retrieveUnifiedContextSync,
  retrieveUnifiedContextAsync,
  _extractCandidateSymbols
} = domain.codeIntelGeninRetrieval;
