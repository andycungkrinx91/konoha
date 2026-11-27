/**
 * src/workflow/kage-reviewer/structured_judgment.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export type JudgmentUsage = DomainApi.JudgmentUsage;
export type RouteCandidateInput = DomainApi.RouteCandidateInput;
export type JudgeRouteInput = DomainApi.JudgeRouteInput;
export type JudgeRouteResult = DomainApi.JudgeRouteResult;
export type TodoEntryInput = DomainApi.TodoEntryInput;
export type JudgeDriftInput = DomainApi.JudgeDriftInput;
export type JudgeDriftResult = DomainApi.JudgeDriftResult;

export const {
  SJ_AMBIGUITY_MARGIN,
  SJ_CACHE_MAX,
  SJ_FALLBACK_TTL_MS,
  SJ_MAX_TOKENS,
  SJ_MIN_CONFIDENCE,
  SJ_MODEL_TIMEOUT_MS,
  SJ_PROMPT_CHARS,
  clearJudgmentCache,
  judgeDrift,
  judgeRoute
} = domain.workflowKageStructuredJudgment;
