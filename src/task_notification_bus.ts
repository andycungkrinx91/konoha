/**
 * src/task_notification_bus.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { TaskCompletedHandler } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  emitTaskCompletedNotification, registerTaskCompletedNotifier
} = kernel.taskNotificationBus;
