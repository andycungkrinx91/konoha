/**
 * src/workflow/akatsuki/config.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  getAkatsukiConfigPath,
  getAkatsukiEnv,
  getAkatsukiMode,
  isRedTeamEnabled,
  loadAkatsukiConfig,
  saveAkatsukiConfig,
  setAkatsukiEnv,
  setAkatsukiMode,
  setRedTeamEnabled
} = domain.workflowAkatsukiConfig;
