/**
 * src/workflow/tokubetsu-scribe/design_tokens.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  DOCUMENT_DEFAULT_TITLE,
  DOCUMENT_DEFAULT_CLASSIFICATION,
  GRADIENT_THEMES,
  THEME_ALIASES,
  COVER_MODELS,
  DOCUMENT_FONTS,
  DOCUMENT_MARGINS_MM,
  DOCUMENT_MARGINS_TWIPS,
  DOCUMENT_HEADING_SCALE,
  hashDeterministicIndex,
  selectCoverModel,
  selectGradientTheme,
  resolveClassificationLabel,
  formatFooterText,
  resolveDocumentDesignTokens
} = domain.workflowDocDesignTokens;
