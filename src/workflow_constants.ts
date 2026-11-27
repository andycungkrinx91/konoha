/**
 * src/workflow_constants.ts — thin re-export delegating to `@konoha/primitives`.
 */

import type * as PrimitivesApi from '@konoha/primitives';
import { loadWorkspacePackage } from './workspace_pkg';

const primitives = loadWorkspacePackage<typeof PrimitivesApi>('@konoha/primitives', 'primitives');

export const {
  WORKFLOW_PHASES,
  HITL_GATES,
  VALIDATION_EVIDENCE_PATTERN
} = primitives;
