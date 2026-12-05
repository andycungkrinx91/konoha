/**
 * src/queue/inbox.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

export type { EnqueuePromptInput, PromptQueueRecord } from '@konoha/domain';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  getInboxDir,
  closeInboxConnection,
  enqueuePrompt,
  getNextPendingPrompt,
  claimNextPendingPrompt,
  markPromptProcessing,
  completePrompt,
  listPrompts,
  getPromptById
} = domain.queueInbox;
