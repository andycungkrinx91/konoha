/**
 * src/workflow/qa-automation/qa_codify.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  buildSpecFile,
  findProjectRoot,
  getSha256,
  qaCodify,
  stripAnsi,
  verifyFlowExecution
} = domain.workflowQaCodify;
