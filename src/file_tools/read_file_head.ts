/**
 * src/file_tools/read_file_head.ts — thin re-export delegating to `@konoha/domain/file_tools/read_file_head`.
 */

import type * as DomainReadHeadApi from '@konoha/domain/file_tools/read_file_head';
import { loadWorkspacePackage } from '../workspace_pkg';

const mod = loadWorkspacePackage<typeof DomainReadHeadApi>('@konoha/domain/file_tools/read_file_head', 'domain');

export const {
  readFileHead,
  run
} = mod;
