/**
 * src/bridge/handlers/anthropic_format.ts — thin re-export delegating to `@konoha/adapters`.
 */

import type * as AdaptersApi from '@konoha/adapters';
import { loadWorkspacePackage } from '../../workspace_pkg';

const handlerExports: typeof AdaptersApi.bridge.handlers.anthropicFormat = loadWorkspacePackage<typeof AdaptersApi>(
  '@konoha/adapters',
  'adapters'
).bridge.handlers.anthropicFormat;

export = handlerExports;
