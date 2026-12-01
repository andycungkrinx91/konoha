/**
 * src/persona_memory_items.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

export type SessionFilterOptions = DomainApi.personaMemoryItems.SessionFilterOptions;
export type PruneOptions = DomainApi.personaMemoryItems.PruneOptions;

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  saveMemory,
  memoryContentExists,
  appendSessionFilter,
  queryMemories,
  listMemories,
  deleteMemory,
  pruneProjectMemories,
  pruneMemories,
  countMemories,
  pruneSessionMemories,
  recordFlowSkill,
  getFlowSkills
} = domain.personaMemoryItems;
