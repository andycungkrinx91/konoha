/**
 * src/workflow/akatsuki/blue_workflows.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  auditErrorSuppression,
  runBlueTeamWorkflow,
  scanSourceForHiddenErrors
} = domain.workflowAkatsukiBlue;
