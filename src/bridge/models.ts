/**
 * src/bridge/models.ts — thin re-export delegating to `@konoha/adapters`.
 */

import type * as AdaptersApi from '@konoha/adapters';
import { loadWorkspacePackage } from '../workspace_pkg';

const bridgeExports: typeof AdaptersApi.bridge.models = loadWorkspacePackage<typeof AdaptersApi>(
  '@konoha/adapters',
  'adapters'
).bridge.models;

export = bridgeExports;
