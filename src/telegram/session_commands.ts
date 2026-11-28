/**
 * src/telegram/session_commands.ts — thin re-export delegating to `@konoha/adapters`.
 */

import type * as AdaptersApi from '@konoha/adapters';
import { loadWorkspacePackage } from '../workspace_pkg';

const sessionCommandsExports: typeof AdaptersApi.telegram.sessionCommands = loadWorkspacePackage<typeof AdaptersApi>(
  '@konoha/adapters',
  'adapters'
).telegram.sessionCommands;

export = sessionCommandsExports;
