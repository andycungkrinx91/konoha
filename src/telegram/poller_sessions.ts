/**
 * src/telegram/poller_sessions.ts — thin re-export delegating to `@konoha/adapters`.
 */

import type * as AdaptersApi from '@konoha/adapters';
import { loadWorkspacePackage } from '../workspace_pkg';

const pollerSessionsExports: typeof AdaptersApi.telegram.pollerSessions = loadWorkspacePackage<typeof AdaptersApi>(
  '@konoha/adapters',
  'adapters'
).telegram.pollerSessions;

export = pollerSessionsExports;
