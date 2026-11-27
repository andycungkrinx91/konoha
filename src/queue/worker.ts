/**
 * src/queue/worker.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  startWorker,
  stopWorker,
  isWorkerRunning,
  pollAndExecute,
  isOperationalCommand,
  extractSshInnerCommand,
  extractCommand,
  formatDuration,
  extractTaskSummary,
  extractKageScore,
  detectExecutingAgent,
  DANGEROUS_PATTERNS
} = domain.queueWorker;
