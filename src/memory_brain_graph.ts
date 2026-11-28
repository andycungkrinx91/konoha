/**
 * src/memory_brain_graph.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

const memoryBrainGraphExports: typeof DomainApi.memoryBrainGraph = loadWorkspacePackage<typeof DomainApi>(
  '@konoha/domain',
  'domain'
).memoryBrainGraph;

export = memoryBrainGraphExports;
