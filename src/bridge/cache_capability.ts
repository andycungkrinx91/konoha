/**
 * src/bridge/cache_capability.ts — thin re-export delegating to `@konoha/adapters`.
 */

import type * as AdaptersApi from '@konoha/adapters';
import { loadWorkspacePackage } from '../workspace_pkg';

const bridgeExports: typeof AdaptersApi.bridge.cacheCapability = loadWorkspacePackage<typeof AdaptersApi>(
  '@konoha/adapters',
  'adapters'
).bridge.cacheCapability;

export = bridgeExports;
