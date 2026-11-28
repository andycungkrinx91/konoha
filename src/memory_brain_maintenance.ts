/**
 * src/memory_brain_maintenance.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

const memoryBrainMaintenanceExports: typeof DomainApi.memoryBrainMaintenance = loadWorkspacePackage<typeof DomainApi>(
  '@konoha/domain',
  'domain'
).memoryBrainMaintenance;

export = memoryBrainMaintenanceExports;
