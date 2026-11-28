/**
 * src/memory_brain.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

export type RememberOptions = DomainApi.memoryBrain.RememberOptions;
export type RecallOptions = DomainApi.memoryBrain.RecallOptions;
export type KnowledgeRecord = DomainApi.memoryBrain.KnowledgeRecord;
export type SemanticRecallPayload = DomainApi.memoryBrain.SemanticRecallPayload;

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  VALID_DOMAINS,
  VALID_VERIFICATION_STATUSES,
  VALID_LIFECYCLE_STATUSES,
  assertDurableKnowledgeSafe,
  formatKnowledgeRecord,
  remember,
  saveKnowledge,
  recall,
  recallAsync,
  listKnowledge,
  deleteKnowledge,
  correctMemory,
  supersedeMemory,
  withdrawMemory,
  verifyMemory,
  restoreMemoryFromAudit,
  getMemoryHistory,
  linkMemories,
  extractDeterministicRelations,
  traverseKnowledgeGraph,
  explainRelation,
  runMemoryMaintenance,
  revertMaintenanceRun
} = domain.memoryBrain;
