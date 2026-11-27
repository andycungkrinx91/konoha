/**
 * src/guardrails.ts — thin re-export delegating to `@konoha/primitives`.
 */

import type * as PrimitivesApi from '@konoha/primitives';
import { loadWorkspacePackage } from './workspace_pkg';

export type { GuardrailViolation } from '@konoha/primitives';

const primitives = loadWorkspacePackage<typeof PrimitivesApi>('@konoha/primitives', 'primitives');

export const {
  checkCommandGuardrails,
  buildGuardrailCheckerSource
} = primitives;
