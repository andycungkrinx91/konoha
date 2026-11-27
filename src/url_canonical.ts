/**
 * src/url_canonical.ts — thin re-export delegating to `@konoha/primitives`.
 */

import type * as PrimitivesApi from '@konoha/primitives';
import { loadWorkspacePackage } from './workspace_pkg';

const primitives = loadWorkspacePackage<typeof PrimitivesApi>('@konoha/primitives', 'primitives');

export const {
  TRACKING_PARAM_RE,
  canonicalizeUrl
} = primitives;
