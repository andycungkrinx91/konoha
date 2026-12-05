/**
 * src/workflow/jonin-builder/project_skill_generator.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const exportedObj: typeof DomainApi.workflowJoninProjectSkillGenerator = loadWorkspacePackage<typeof DomainApi>(
  '@konoha/domain',
  'domain'
).workflowJoninProjectSkillGenerator;

export = exportedObj;
