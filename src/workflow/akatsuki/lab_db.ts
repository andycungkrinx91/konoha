/**
 * src/workflow/akatsuki/lab_db.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  LAB_DB_ENV,
  closeLabDb,
  getLabDbPath,
  openLabAuditConnection,
  openLabDb,
  purgeLabDb,
  recordRedSkillAudit,
  setupLabSchema
} = domain.workflowAkatsukiLabDb;
