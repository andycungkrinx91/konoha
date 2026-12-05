/**
 * src/telegram/poller_gates.ts — thin re-export delegating to `@konoha/adapters`.
 */

import type * as AdaptersApi from '@konoha/adapters';
import { loadWorkspacePackage } from '../workspace_pkg';

const pollerGatesExports: typeof AdaptersApi.telegram.pollerGates = loadWorkspacePackage<typeof AdaptersApi>(
  '@konoha/adapters',
  'adapters'
).telegram.pollerGates;

export = pollerGatesExports;
