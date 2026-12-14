/**
 * src/file_tools/read_file_range.ts — thin re-export delegating to `@konoha/domain/file_tools/read_file_range`.
 */

import type * as DomainReadRangeApi from '@konoha/domain/file_tools/read_file_range';
import { loadWorkspacePackage } from '../workspace_pkg';

const mod = loadWorkspacePackage<typeof DomainReadRangeApi>('@konoha/domain/file_tools/read_file_range', 'domain');

export const {
  readFileRange,
  run
} = mod;
