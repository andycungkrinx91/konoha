/**
 * src/workflow/kage-reviewer/docs_ai_extractors.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  extractDocx,
  extractPdf,
  extractPptx,
  extractXlsx,
  extractZipEntryPureJs,
  listZipEntries,
  listZipEntriesPureJs,
  parseZipCentralDirectory,
  readZipEntry
} = domain.workflowKageDocsAiExtractors;
