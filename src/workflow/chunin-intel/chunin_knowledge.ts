/**
 * src/workflow/chunin-intel/chunin_knowledge.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const exportedObj: typeof DomainApi.workflowChuninKnowledge = loadWorkspacePackage<typeof DomainApi>(
  '@konoha/domain',
  'domain'
).workflowChuninKnowledge;

export = exportedObj;
