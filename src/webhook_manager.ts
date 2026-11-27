/**
 * src/webhook_manager.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

const exportedObj: typeof KernelApi.webhookManager = loadWorkspacePackage<typeof KernelApi>(
  '@konoha/kernel',
  'kernel'
).webhookManager;

export = exportedObj;
