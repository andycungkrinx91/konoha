/**
 * src/bridge/sidecar/raw.ts — thin re-export delegating to `@konoha/adapters`.
 */

import type * as AdaptersApi from '@konoha/adapters';
import { loadWorkspacePackage } from '../../workspace_pkg';

const sidecarExports: typeof AdaptersApi.bridge.sidecar.raw = loadWorkspacePackage<typeof AdaptersApi>(
  '@konoha/adapters',
  'adapters'
).bridge.sidecar.raw;

export = sidecarExports;
