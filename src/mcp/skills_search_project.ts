'use strict';

import { projectSkillIndexer } from '@konoha/domain';
import type * as KernelApi from '@konoha/kernel';

export const autoDetectSkills: (skillsDir: string) => string[] = projectSkillIndexer.autoDetectSkills;
export const autoMigrateProjectSkills: (workspaceRoot?: string | null) => string[] =
  projectSkillIndexer.autoMigrateProjectSkills;
export const querySkillsByKeyword: (
  conn: KernelApi.SqliteDatabase,
  keyword: string,
  limit?: number
) => Record<string, unknown>[] = projectSkillIndexer.querySkillsByKeyword;
