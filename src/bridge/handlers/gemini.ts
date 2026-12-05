/**
 * src/bridge/handlers/gemini.ts — thin re-export delegating to `@konoha/adapters`.
 */

import type * as AdaptersApi from '@konoha/adapters';
import { loadWorkspacePackage } from '../../workspace_pkg';

const handlerExports: typeof AdaptersApi.bridge.handlers.gemini = loadWorkspacePackage<typeof AdaptersApi>(
  '@konoha/adapters',
  'adapters'
).bridge.handlers.gemini;

export = handlerExports;
