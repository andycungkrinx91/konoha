/**
 * src/code_intel/parser.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

export type { ContentKind } from '@konoha/domain';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  LANG_BY_EXT,
  FALLBACK_PARSER_VERSION,
  detectLanguage,
  detectContentKind,
  tokenize,
  parseFile,
  buildChunks
} = domain.codeIntelParser;
