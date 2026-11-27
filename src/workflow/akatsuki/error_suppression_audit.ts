/**
 * src/workflow/akatsuki/error_suppression_audit.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  auditErrorSuppression,
  collectErrorSuppressionTargets,
  scanSourceForHiddenErrors
} = domain.workflowAkatsukiErrorSuppressionAudit;
