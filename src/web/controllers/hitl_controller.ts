/**
 * src/web/controllers/hitl_controller.ts — thin re-export delegating to `@konoha/adapters`.
 */

import type * as AdaptersApi from '@konoha/adapters';
import { loadWorkspacePackage } from '../../workspace_pkg';

const controllerExports: typeof AdaptersApi.http.web.controllers.hitlController = loadWorkspacePackage<typeof AdaptersApi>(
  '@konoha/adapters',
  'adapters'
).http.web.controllers.hitlController;

export = controllerExports;
