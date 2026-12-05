/**
 * src/bridge/gateway_adapters.ts — thin re-export delegating to `@konoha/adapters`.
 */

import type * as AdaptersApi from '@konoha/adapters';
import { loadWorkspacePackage } from '../workspace_pkg';

const bridgeExports: typeof AdaptersApi.bridge.gatewayAdapters = loadWorkspacePackage<typeof AdaptersApi>(
  '@konoha/adapters',
  'adapters'
).bridge.gatewayAdapters;

export = bridgeExports;
