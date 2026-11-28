/**
 * src/telegram/notifier.ts — thin re-export delegating to `@konoha/adapters`.
 */

import type * as AdaptersApi from '@konoha/adapters';
import { loadWorkspacePackage } from '../workspace_pkg';

const notifierExports: typeof AdaptersApi.telegram.notifier = loadWorkspacePackage<typeof AdaptersApi>(
  '@konoha/adapters',
  'adapters'
).telegram.notifier;

export = notifierExports;
