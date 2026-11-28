/**
 * src/bridge/sidecar/proto.ts — thin re-export delegating to `@konoha/adapters`.
 */

import type * as AdaptersApi from '@konoha/adapters';
import { loadWorkspacePackage } from '../../workspace_pkg';

const sidecarExports: typeof AdaptersApi.bridge.sidecar.proto = loadWorkspacePackage<typeof AdaptersApi>(
  '@konoha/adapters',
  'adapters'
).bridge.sidecar.proto;

export = sidecarExports;
