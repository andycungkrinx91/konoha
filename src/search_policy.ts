/**
 * src/search_policy.ts — thin re-export delegating to `@konoha/primitives`.
 */

import type * as PrimitivesApi from '@konoha/primitives';
import { loadWorkspacePackage } from './workspace_pkg';

const primitives = loadWorkspacePackage<typeof PrimitivesApi>('@konoha/primitives', 'primitives');

export const {
  CODE_SEARCH_CONSTRAINT,
  FILE_TOOLS_CONSTRAINT,
  buildCodeSearchPolicy,
  buildCodeSearchPolicyCompact,
  buildFileToolsPolicy,
  buildFileToolsPolicyCompact
} = primitives;
