'use strict';

import type * as ProjectSkillIndexerApi from '@konoha/domain/project_skill_indexer';
import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from '../workspace_pkg';

const projectSkillIndexer = loadWorkspacePackage<typeof ProjectSkillIndexerApi>(
  '@konoha/domain/project_skill_indexer',
  'domain'
);

export const autoDetectSkills: (skillsDir: string) => string[] = projectSkillIndexer.autoDetectSkills;
export const autoMigrateProjectSkills: (workspaceRoot?: string | null) => string[] =
  projectSkillIndexer.autoMigrateProjectSkills;
export const querySkillsByKeyword: (
  conn: KernelApi.SqliteDatabase,
  keyword: string,
  limit?: number
) => Record<string, unknown>[] = projectSkillIndexer.querySkillsByKeyword;
