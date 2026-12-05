/**
 * src/workflow/tokubetsu-scribe/doc_engine_animation.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  EDGE_PERIOD_SEC,
  animationExport,
  resolveDurationSec,
  validateAnimatedWebP
} = domain.workflowDocAnimation;
