/**
 * src/code_intel/parser_wasm.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

export type { LexerOrUnsupportedParseResult } from '@konoha/domain';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  EXTRACTOR_VERSION,
  GRAMMAR_BY_EXT,
  GRAMMAR_BY_LANG,
  getBundledGrammarsDir,
  getParserVersion,
  parseFileAsync
} = domain.codeIntelParserWasm;
