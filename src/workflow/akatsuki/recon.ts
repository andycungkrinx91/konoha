/**
 * src/workflow/akatsuki/recon.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  AUDIT_DOMAIN_CATALOG,
  STANDARD_ATTACK_METHODS,
  STANDARD_PAYLOAD_LIBRARY,
  buildReconDirective,
  gatherKnowledge,
  resolveAuditDomains
} = domain.workflowAkatsukiRecon;
