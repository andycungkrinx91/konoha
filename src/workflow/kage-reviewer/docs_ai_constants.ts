/**
 * src/workflow/kage-reviewer/docs_ai_constants.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  AI_BUZZWORDS,
  AI_COLLOCATIONS,
  GENERATOR_SIGNATURES,
  WATERMARK_PATTERNS
} = domain.workflowKageDocsAiConstants;
