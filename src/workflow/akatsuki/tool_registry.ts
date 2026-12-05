/**
 * src/workflow/akatsuki/tool_registry.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  CURATED_TOOL_REGISTRY,
  FORBIDDEN_CAPABILITIES,
  VALID_CATEGORIES,
  VALID_SAFETY_CLASSES,
  buildPhaseCommand,
  getToolProfile,
  listSupportedTools,
  planToolExecution,
  validateCustomToolProfile
} = domain.workflowAkatsukiToolRegistry;
