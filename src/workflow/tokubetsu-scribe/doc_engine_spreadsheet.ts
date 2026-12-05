/**
 * src/workflow/tokubetsu-scribe/doc_engine_spreadsheet.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  sanitizeFormula,
  spreadsheetCreate
} = domain.workflowDocSpreadsheet;
