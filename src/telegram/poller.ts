/**
 * src/telegram/poller.ts — thin re-export delegating to `@konoha/adapters`.
 */

import type * as AdaptersApi from '@konoha/adapters';
import { loadWorkspacePackage } from '../workspace_pkg';

const pollerExports: typeof AdaptersApi.telegram.poller = loadWorkspacePackage<typeof AdaptersApi>(
  '@konoha/adapters',
  'adapters'
).telegram.poller;

export = pollerExports;
