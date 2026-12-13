/**
 * src/file_tools/token_efficient_grep.ts — thin re-export delegating to `@konoha/domain/file_tools/token_efficient_grep`.
 */

import type * as DomainGrepApi from '@konoha/domain/file_tools/token_efficient_grep';
import { loadWorkspacePackage } from '../workspace_pkg';

const mod = loadWorkspacePackage<typeof DomainGrepApi>('@konoha/domain/file_tools/token_efficient_grep', 'domain');

export const {
  run,
  tokenEfficientGrep
} = mod;
