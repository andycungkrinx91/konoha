/**
 * src/workflow/kage-reviewer/sdlc_readiness.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  CREATION_WORDS,
  DOMAIN_KEYWORDS,
  FILE_PATH_REGEX,
  PLACEHOLDER_REGEX,
  checkReadiness,
  detectReviewIndependence,
  evaluateAntiSlopDeliveryGate,
  evaluateSurgicalBugFixGuard,
  generateSlopFixTask,
  hasExplicitRefactorIntent,
  isKonohaRepository,
  resolveProjectAcceptanceCriteria
} = domain.workflowKageSdlcReadiness;
