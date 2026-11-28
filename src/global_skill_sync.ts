/**
 * src/global_skill_sync.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

export type GlobalHarnessSkillTarget = DomainApi.globalSkillSync.GlobalHarnessSkillTarget;
export type CanonicalSkillFileItem = DomainApi.globalSkillSync.CanonicalSkillFileItem;
export type SyncGlobalSkillsOptions = DomainApi.globalSkillSync.SyncGlobalSkillsOptions;
export type SyncResourceResult = DomainApi.globalSkillSync.SyncResourceResult;
export type GlobalSkillSyncStats = DomainApi.globalSkillSync.GlobalSkillSyncStats;

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  getGlobalHarnessSkillTargets,
  resolveCanonicalTemplatesRoot,
  collectCanonicalSkillFiles,
  syncSingleManagedResource,
  syncAllGlobalClientSkills
} = domain.globalSkillSync;
