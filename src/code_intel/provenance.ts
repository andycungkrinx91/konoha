/**
 * src/code_intel/provenance.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  parseMetricsJson,
  classifyEngineProvenance,
  buildFileProvenance,
  resolveRefProvenance,
  resolveEdgeProvenance,
  buildSnapshotMetadata,
  buildHitProvenance,
  formatSyncHit,
  formatAsyncHit,
  assembleContextText,
  classifySemanticStatus,
  mergeSemanticStatuses
} = domain.codeIntelProvenance;
