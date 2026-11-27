/**
 * src/code_intel/lexer_fallback.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

export type {
  FallbackToken,
  PositionedToken,
  FallbackSymbol,
  FallbackRef,
  FallbackImportEdge,
  FallbackParseResult
} from '@konoha/domain';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  FALLBACK_PARSER_VERSION,
  KEYWORDS,
  BRACE_LANGS,
  SUPPORTED,
  tokenize,
  matchDelimiters,
  parseFile
} = domain.codeIntelLexerFallback;
