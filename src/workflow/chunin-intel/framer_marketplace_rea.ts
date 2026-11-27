/**
 * src/workflow/chunin-intel/framer_marketplace_rea.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  FRAMER_MARKETPLACE_URL,
  FRAMEWORK_MOTION_3D_BLUEPRINTS,
  RESPONSIVE_VIEWPORTS,
  SUPPORTED_FRAMEWORKS,
  _buildDomainCandidateCatalog,
  adaptFramerComponentToFramework,
  discoverFramerMarketplaceComponents,
  getFrameworkMotion3dBlueprint,
  normalizeTargetFramework,
  performFramerComponentREA
} = domain.workflowChuninFramerRea;
