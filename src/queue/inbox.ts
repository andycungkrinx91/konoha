/**
 * src/queue/inbox.ts — thin re-export delegating to `@konoha/domain/queue/inbox`.
 */

import type * as InboxApi from '@konoha/domain/queue/inbox';
import { loadWorkspacePackage } from '../workspace_pkg';

export type { EnqueuePromptInput, PromptQueueRecord } from '@konoha/domain/queue/inbox';

const inboxMod = loadWorkspacePackage<typeof InboxApi>('@konoha/domain/queue/inbox', 'domain');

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
} = inboxMod;
