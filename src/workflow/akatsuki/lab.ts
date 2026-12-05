/**
 * src/workflow/akatsuki/lab.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  DECLINE_NO_ENGINE,
  DEFAULT_LAB_NAME,
  HOST_EXECUTION_DENIED_REASON,
  INVALID_LAB_NAME_REASON,
  _labChildEnv,
  _seedLabKaliTools,
  checkEngineInstalled,
  detectEngines,
  executeInLab,
  getLabStatus,
  getRequiredEngine,
  provisionLab,
  purgeLabDb,
  resolveEngine,
  stopLab,
  teardownLab,
  validateLabPrerequisites
} = domain.workflowAkatsukiLab;
