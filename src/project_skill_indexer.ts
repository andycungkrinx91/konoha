/**
 * src/project_skill_indexer.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

const mod = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain').projectSkillIndexer;

export const autoDetectSkills: (skillsDir: string) => string[] = mod.autoDetectSkills;
export const autoMigrateProjectSkills: (workspaceRoot?: string | null) => string[] = mod.autoMigrateProjectSkills;
export const querySkillsByKeyword: (
  conn: KernelApi.SqliteDatabase,
  keyword: string,
  limit?: number
) => Record<string, unknown>[] = mod.querySkillsByKeyword;
