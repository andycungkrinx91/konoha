/**
 * src/file_tools/find_files_clean.ts — thin re-export delegating to `@konoha/domain/file_tools/find_files_clean`.
 */

import type * as DomainFindFilesApi from '@konoha/domain/file_tools/find_files_clean';
import { loadWorkspacePackage } from '../workspace_pkg';

const mod = loadWorkspacePackage<typeof DomainFindFilesApi>('@konoha/domain/file_tools/find_files_clean', 'domain');

export const {
  findFilesClean,
  run
} = mod;
