/**
 * src/code_intel/capabilities.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  SUPPORTED_LANGUAGES,
  STRUCTURED_FORMATS,
  EXCLUDED_LANGUAGES,
  EXCLUDED_EXTENSIONS,
  LANGUAGE_CAPABILITIES,
  STRUCTURED_DOC_CAPABILITIES,
  LANG_BY_EXT,
  GRAMMAR_BY_EXT,
  GRAMMAR_BY_LANG,
  RESOLVE_EXTENSIONS,
  BRACE_LANGUAGES,
  FALLBACK_SUPPORTED_LANGUAGES,
  isLanguageExcluded,
  isStructuredFormat,
  isLanguageSupported,
  isIndexableLanguage,
  getCapability,
  detectLanguageByPath,
  getWasmGrammarKey,
  getExcludedLanguages,
  getLspCandidates
} = domain.codeIntelCapabilities;
