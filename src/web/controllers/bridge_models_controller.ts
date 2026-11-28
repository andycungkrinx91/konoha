/**
 * src/web/controllers/bridge_models_controller.ts — thin re-export delegating to `@konoha/adapters`.
 */

import type * as AdaptersApi from '@konoha/adapters';
import { loadWorkspacePackage } from '../../workspace_pkg';

const controllerExports: typeof AdaptersApi.http.web.controllers.bridgeModelsController = loadWorkspacePackage<typeof AdaptersApi>(
  '@konoha/adapters',
  'adapters'
).http.web.controllers.bridgeModelsController;

export = controllerExports;
