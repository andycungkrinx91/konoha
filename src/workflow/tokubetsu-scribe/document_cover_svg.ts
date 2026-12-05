/**
 * src/workflow/tokubetsu-scribe/document_cover_svg.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  buildGenerativeCoverArtSvg,
  buildGeometricPolyhedraSvg,
  buildIsometricMonolithSvg,
  buildOrbitalRingsSvg,
  buildWaveRibbonSvg,
  makeIsoBlock
} = domain.workflowDocCoverSvg;
