/**
 * src/code_intel/store.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

const storeExports: typeof DomainApi.codeIntelStore = loadWorkspacePackage<typeof DomainApi>(
  '@konoha/domain',
  'domain'
).codeIntelStore;

export = storeExports;
