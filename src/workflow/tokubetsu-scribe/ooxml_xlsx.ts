/**
 * src/workflow/tokubetsu-scribe/ooxml_xlsx.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  Workbook,
  createWorkbook,
  fromBlankAsync,
  normalizeArgb
} = domain.workflowOoxmlXlsx;
