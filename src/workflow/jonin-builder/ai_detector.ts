/**
 * src/workflow/jonin-builder/ai_detector.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  RULES,
  _internals,
  classify,
  detectWebsiteAi,
  detectWebsiteAiAsync,
  evaluateRules
} = domain.workflowJoninAiDetector;
