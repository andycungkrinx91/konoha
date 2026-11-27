/**
 * src/code_intel/indexer.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

const indexerExports: typeof DomainApi.codeIntelIndexer = loadWorkspacePackage<typeof DomainApi>(
  '@konoha/domain',
  'domain'
).codeIntelIndexer;

export = indexerExports;
