/**
 * src/workflow/tokubetsu-scribe/document_cover.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  COVER_MODELS,
  GRADIENT_THEMES,
  buildChipTable,
  buildGenerativeCoverArtSvg,
  buildGeometricPolyhedraSvg,
  buildIsometricMonolithSvg,
  buildMetaCell,
  buildMetadataTable,
  buildOrbitalRingsSvg,
  buildWaveRibbonSvg,
  makeIsoBlock,
  renderCoverArtworkHtml,
  renderCoverArtworkPng,
  renderCoverBackgroundArtworkHtml,
  renderCoverBackgroundArtworkPng,
  renderDocxGradientTable,
  renderDocxNativeCover,
  renderHtmlGradientBar,
  selectCoverModel,
  selectGradientTheme
} = domain.workflowDocCover;
