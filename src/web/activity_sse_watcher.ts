/**
 * src/web/activity_sse_watcher.ts — thin re-export delegating to `@konoha/adapters`.
 */

import type * as AdaptersApi from '@konoha/adapters';
import { loadWorkspacePackage } from '../workspace_pkg';

const watcherExports: typeof AdaptersApi.http.web.activitySseWatcher = loadWorkspacePackage<typeof AdaptersApi>(
  '@konoha/adapters',
  'adapters'
).http.web.activitySseWatcher;

export = watcherExports;
