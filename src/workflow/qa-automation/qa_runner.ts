/**
 * src/workflow/qa-automation/qa_runner.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  PLAYWRIGHT_ARTIFACT_ARGS,
  buildPlaywrightEnv,
  localPlaywrightBin,
  playwrightExec,
  playwrightExecAsync,
  resolveTargetProjectDir,
  verifyPlaywrightSpec
} = domain.workflowQaRunner;
