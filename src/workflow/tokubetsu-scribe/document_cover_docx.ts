/**
 * src/workflow/tokubetsu-scribe/document_cover_docx.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  buildChipTable,
  buildMetaCell,
  buildMetadataTable,
  renderDocxGradientTable,
  renderDocxNativeCover
} = domain.workflowDocCoverDocx;
