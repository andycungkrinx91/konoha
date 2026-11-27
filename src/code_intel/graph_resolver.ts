/**
 * src/code_intel/graph_resolver.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  loadProjectAliases,
  resolveModuleSpecifier,
  resolveEdgesForRoot
} = domain.codeIntelGraphResolver;
