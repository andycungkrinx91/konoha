/**
 * src/file_tools/get_file_structure.ts — thin re-export delegating to `@konoha/domain/file_tools/get_file_structure`.
 */

import type * as DomainStructureApi from '@konoha/domain/file_tools/get_file_structure';
import { loadWorkspacePackage } from '../workspace_pkg';

const mod = loadWorkspacePackage<typeof DomainStructureApi>('@konoha/domain/file_tools/get_file_structure', 'domain');

export const {
  getFileStructure,
  run
} = mod;
