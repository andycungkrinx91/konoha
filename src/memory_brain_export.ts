/**
 * src/memory_brain_export.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

export type ExportMemoryRecord = DomainApi.memoryBrainExport.ExportMemoryRecord;
export type ExportRelationRecord = DomainApi.memoryBrainExport.ExportRelationRecord;
export type ImportBundle = DomainApi.memoryBrainExport.ImportBundle;
export type BenchmarkCase = DomainApi.memoryBrainExport.BenchmarkCase;

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  exportMemoryBrain,
  importMemoryBrain,
  rebuildMemoryIndex,
  benchmarkRetrieval
} = domain.memoryBrainExport;
