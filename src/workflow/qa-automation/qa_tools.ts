/**
 * src/workflow/qa-automation/qa_tools.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  cancelQaRun,
  copyFailureEvidence,
  ensureQaGitignore,
  getProjectOutputDirs,
  getQaRunStatus,
  getSha256,
  qaCodify,
  qaE2eRun,
  qaE2eRunAsync,
  runQaRetention,
  stripAnsi
} = domain.workflowQaTools;
