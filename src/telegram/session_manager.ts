/**
 * src/telegram/session_manager.ts — thin re-export delegating to `@konoha/adapters`.
 */

import type * as AdaptersApi from '@konoha/adapters';
import { loadWorkspacePackage } from '../workspace_pkg';

const sessionManagerExports: typeof AdaptersApi.telegram.sessionManager = loadWorkspacePackage<typeof AdaptersApi>(
  '@konoha/adapters',
  'adapters'
).telegram.sessionManager;

export = sessionManagerExports;
