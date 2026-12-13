/**
 * src/file_tools/file_info.ts — thin re-export delegating to `@konoha/domain/file_tools/file_info`.
 */

import type * as DomainFileInfoApi from '@konoha/domain/file_tools/file_info';
import { loadWorkspacePackage } from '../workspace_pkg';

const mod = loadWorkspacePackage<typeof DomainFileInfoApi>('@konoha/domain/file_tools/file_info', 'domain');

export const {
  fileInfo,
  run
} = mod;
