/**
 * src/bridge/prefix_stability.ts — thin re-export delegating to `@konoha/adapters`.
 */

import type * as AdaptersApi from '@konoha/adapters';
import { loadWorkspacePackage } from '../workspace_pkg';

const bridgeExports: typeof AdaptersApi.bridge.prefixStability = loadWorkspacePackage<typeof AdaptersApi>(
  '@konoha/adapters',
  'adapters'
).bridge.prefixStability;

export = bridgeExports;
