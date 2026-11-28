/**
 * src/web/controllers/model3d_refine_controller.ts — thin re-export delegating to `@konoha/adapters`.
 */

import type * as AdaptersApi from '@konoha/adapters';
import { loadWorkspacePackage } from '../../workspace_pkg';

const controllerExports: typeof AdaptersApi.http.web.controllers.model3dRefineController = loadWorkspacePackage<typeof AdaptersApi>(
  '@konoha/adapters',
  'adapters'
).http.web.controllers.model3dRefineController;

export = controllerExports;
