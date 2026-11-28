/**
 * src/memory_brain_lifecycle.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

const memoryBrainLifecycleExports: typeof DomainApi.memoryBrainLifecycle = loadWorkspacePackage<typeof DomainApi>(
  '@konoha/domain',
  'domain'
).memoryBrainLifecycle;

export = memoryBrainLifecycleExports;
