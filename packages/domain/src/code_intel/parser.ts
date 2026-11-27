/**
 * Language detection, content classification, and synchronous parser facade.
 *
 * `parseFile` stays strictly synchronous via `lexer_fallback` for backward
 * compatibility with sync tool handlers. Async callers use `parser_wasm`.
 */

import { LANG_BY_EXT, detectLanguageByPath } from './capabilities';
import { FALLBACK_PARSER_VERSION, tokenize, parseFile } from './lexer_fallback';
import { buildChunks } from './chunker';

export type ContentKind = 'code' | 'docs' | 'config' | 'test';

const DOC_LANGS = new Set(['markdown']);
const CONFIG_LANGS = new Set(['json', 'yaml', 'toml']);
const TEST_PATH_RE = /(?:^|\/)(?:tests?|__tests__|spec)(?:\/|$)|\.(?:test|spec)\.[^.]+$/i;

function detectContentKind(relPath: unknown, language: string): ContentKind {
  const norm = String(relPath || '').replace(/\\/g, '/');
  if (DOC_LANGS.has(language)) return 'docs';
  if (CONFIG_LANGS.has(language)) return 'config';
  if (TEST_PATH_RE.test(norm)) return 'test';
  return 'code';
}

export {
  LANG_BY_EXT,
  FALLBACK_PARSER_VERSION,
  detectLanguageByPath as detectLanguage,
  detectContentKind,
  tokenize,
  parseFile,
  buildChunks
};
