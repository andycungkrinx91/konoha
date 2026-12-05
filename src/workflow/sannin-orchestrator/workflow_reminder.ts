#!/usr/bin/env node
/**
 * src/workflow/sannin-orchestrator/workflow_reminder.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  REMINDER,
  detectActiveHookClient,
  runWorkflowReminder
} = domain.workflowSanninReminder;
