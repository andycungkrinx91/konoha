/**
 * src/workflow/akatsuki/workflows.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  AUDIT_DOMAIN_CATALOG,
  CURATED_TOOL_REGISTRY,
  DECLINE_NO_ENGINE,
  DEFAULT_LAB_NAME,
  HOST_EXECUTION_DENIED_REASON,
  INVALID_LAB_NAME_REASON,
  VALID_CATEGORIES,
  VALID_SAFETY_CLASSES,
  _evaluateAkatsukiReview,
  auditErrorSuppression,
  buildReconDirective,
  checkEngineInstalled,
  dispatchAkatsuki,
  executeInLab,
  getLabStatus,
  getRequiredEngine,
  getToolProfile,
  isRedTeamEnabled,
  isSecurityApplicable,
  listSupportedTools,
  loadAkatsukiConfig,
  planToolExecution,
  resolveAuditDomains,
  runAkatsukiFinalGate,
  runBlueTeamWorkflow,
  runRedTeamWorkflow,
  scanSourceForHiddenErrors,
  setRedTeamEnabled,
  teardownLab,
  validateAuthorization,
  validateCustomToolProfile,
  validateLabPrerequisites
} = domain.workflowAkatsukiWorkflows;
