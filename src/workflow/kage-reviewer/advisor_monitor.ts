/**
 * src/workflow/kage-reviewer/advisor_monitor.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  ADVISOR_MODES,
  MAX_ADVISOR_TURN_BYTES,
  MAX_ADVISOR_TURN_TOKENS,
  acknowledgeAdvisorSteers,
  buildAdvisorCoreCharter,
  buildClientSteerCall,
  buildInterruptCorrectionDirective,
  checkPlanTodoGoalDrift,
  clampAdvisorBytes,
  consumeAdvisorSteerContext,
  driftOverlapRatio,
  enqueueAdvisorSteer,
  estimateTokens,
  evaluateWorkerTurn,
  evaluateWorkerTurnAsync,
  evictStaleAdvisorState,
  formatSteerInjectionBlock,
  initAdvisorSessionSupervisor,
  isDriftAmbiguous,
  peekPendingAdvisorSteers,
  retrieveAdvisorDynamicContext,
  superviseLifecycleStage
} = domain.workflowKageAdvisorMonitor;
