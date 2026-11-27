/**
 * src/workflow/kage-reviewer/advisor_steering.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export type TodoItemLike = DomainApi.TodoItemLike;

export const {
  STEERS_FILENAME,
  acknowledgeAdvisorSteers,
  buildClientSteerCall,
  checkPlanTodoGoalDrift,
  consumeAdvisorSteerContext,
  enqueueAdvisorSteer,
  extractDomainTokens,
  formatSteerInjectionBlock,
  initAdvisorSessionSupervisor,
  peekPendingAdvisorSteers
} = domain.workflowKageAdvisorSteering;
