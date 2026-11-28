/**
 * Canonical Language Capability Registry for Konoha Native Code Intelligence.
 *
 * Single source of truth for the 16 supported programming languages, their file
 * extensions, Tree-sitter WASM vs lexical fallback routing, LSP server candidates,
 * and import-resolution strategies. Structured documentation/config formats
 * (Markdown, JSON, YAML, TOML) are handled alongside for repository retrieval.
 *
 * Explicitly excluded languages (no WASM grammar, no extension detection, no fallback):
 * Java (`java`), C# (`csharp`), and Lua (`lua`).
 */

import * as PATH_MODULE from 'node:path';

const EXCLUDED_LANGUAGES = Object.freeze(['java', 'csharp', 'lua']);
const EXCLUDED_EXTENSIONS = Object.freeze(['.java', '.cs', '.lua']);
const EXCLUDED_ALIAS_SET = new Set(['java', 'csharp', 'cs', 'c#', 'lua']);

export interface LangCapOptions {
  wasmGrammar?: string | null;
  grammarByExt?: Record<string, string> | null;
  fallbackMode?: string;
  importStrategy?: string;
  lsp?: readonly (readonly [string, string[], string?])[];
}

export interface LangCapability {
  id: string;
  extensions: readonly string[];
  wasmGrammar: string | null;
  grammarByExt: Record<string, string>;
  fallbackMode: string;
  importStrategy: string;
  lsp: readonly { command: string; args: string[]; languageId: string }[];
}

function langCap(
  id: string,
  extensions: readonly string[],
  {
  wasmGrammar = null,
  grammarByExt = null,
  fallbackMode = 'brace',
  importStrategy = 'relative',
  lsp = []
}: LangCapOptions = {}): LangCapability {
  const extMap = grammarByExt || (wasmGrammar ? Object.fromEntries(extensions.map((ext) => [ext, wasmGrammar])) : {});
  return Object.freeze({
    id,
    extensions: Object.freeze(extensions),
    wasmGrammar,
    grammarByExt: Object.freeze(extMap),
    fallbackMode,
    importStrategy,
    lsp: Object.freeze(lsp.map(([command, args, languageId = id]) => ({ command, args, languageId })))
  });
}

const LANGUAGE_CAPABILITIES = Object.freeze({
  javascript: langCap('javascript', ['.js', '.mjs', '.cjs', '.jsx'], {
    wasmGrammar: 'javascript',
    importStrategy: 'jsts',
    lsp: [['typescript-language-server', ['--stdio']]]
  }),
  typescript: langCap('typescript', ['.ts', '.mts', '.cts', '.tsx'], {
    wasmGrammar: 'typescript',
    grammarByExt: { '.ts': 'typescript', '.mts': 'typescript', '.cts': 'typescript', '.tsx': 'tsx' },
    importStrategy: 'jsts',
    lsp: [['typescript-language-server', ['--stdio']]]
  }),
  python: langCap('python', ['.py', '.pyi'], {
    wasmGrammar: 'python',
    fallbackMode: 'python',
    importStrategy: 'python',
    lsp: [['pyright-langserver', ['--stdio']], ['pylsp', []]]
  }),
  go: langCap('go', ['.go'], {
    wasmGrammar: 'go',
    importStrategy: 'go',
    lsp: [['gopls', ['serve']]]
  }),
  rust: langCap('rust', ['.rs'], {
    wasmGrammar: 'rust',
    importStrategy: 'rust',
    lsp: [['rust-analyzer', []]]
  }),
  c: langCap('c', ['.c', '.h'], {
    wasmGrammar: 'c',
    importStrategy: 'c_cpp',
    lsp: [['clangd', []]]
  }),
  cpp: langCap('cpp', ['.cc', '.cpp', '.cxx', '.hpp', '.hh', '.hxx'], {
    wasmGrammar: 'cpp',
    importStrategy: 'c_cpp',
    lsp: [['clangd', []]]
  }),
  shell: langCap('shell', ['.sh', '.bash'], {
    wasmGrammar: 'bash',
    fallbackMode: 'minimal',
    importStrategy: 'shell',
    lsp: [['bash-language-server', ['start'], 'shellscript']]
  }),
  sql: langCap('sql', ['.sql'], {
    wasmGrammar: 'sql',
    fallbackMode: 'minimal',
    importStrategy: 'none',
    lsp: [['sqls', []]]
  }),
  php: langCap('php', ['.php'], { lsp: [['intelephense', ['--stdio']]] }),
  ruby: langCap('ruby', ['.rb'], {
    fallbackMode: 'indent_keyword',
    lsp: [['solargraph', ['stdio']], ['ruby-lsp', []]]
  }),
  kotlin: langCap('kotlin', ['.kt', '.kts'], { lsp: [['kotlin-language-server', []]] }),
  swift: langCap('swift', ['.swift'], { lsp: [['sourcekit-lsp', []]] }),
  dart: langCap('dart', ['.dart'], { lsp: [['dart', ['language-server', '--protocol=lsp']]] }),
  elixir: langCap('elixir', ['.ex', '.exs'], {
    fallbackMode: 'indent_keyword',
    lsp: [['elixir-ls', []]]
  }),
  zig: langCap('zig', ['.zig'], { lsp: [['zls', []]] })
});

const SUPPORTED_LANGUAGES = Object.freeze(Object.keys(LANGUAGE_CAPABILITIES));
const SUPPORTED_SET = new Set(SUPPORTED_LANGUAGES);

const STRUCTURED_DOC_CAPABILITIES = Object.freeze({
  markdown: Object.freeze({ id: 'markdown', extensions: Object.freeze(['.md', '.markdown', '.mdx']), contentKind: 'docs' }),
  json: Object.freeze({ id: 'json', extensions: Object.freeze(['.json']), contentKind: 'config' }),
  yaml: Object.freeze({ id: 'yaml', extensions: Object.freeze(['.yaml', '.yml']), contentKind: 'config' }),
  toml: Object.freeze({ id: 'toml', extensions: Object.freeze(['.toml']), contentKind: 'config' })
});

const SFC_COMPONENT_CAPABILITIES = Object.freeze({
  svelte: Object.freeze({ id: 'svelte', extensions: Object.freeze(['.svelte']), contentKind: 'code' })
});

const STRUCTURED_FORMATS = Object.freeze(Object.keys(STRUCTURED_DOC_CAPABILITIES));
const STRUCTURED_SET = new Set(STRUCTURED_FORMATS);

const langByExtMutable: Record<string, string> = {};
const grammarByExtMutable: Record<string, string> = {};
const resolveExtensionsMutable: string[] = [];

for (const cap of Object.values(LANGUAGE_CAPABILITIES)) {
  for (const ext of cap.extensions) {
    langByExtMutable[ext] = cap.id;
    resolveExtensionsMutable.push(ext);
    if (Object.hasOwn(cap.grammarByExt, ext)) {
      grammarByExtMutable[ext] = cap.grammarByExt[ext];
    }
  }
}

for (const docCap of Object.values(STRUCTURED_DOC_CAPABILITIES)) {
  for (const ext of docCap.extensions) {
    langByExtMutable[ext] = docCap.id;
  }
}

for (const sfcCap of Object.values(SFC_COMPONENT_CAPABILITIES)) {
  for (const ext of sfcCap.extensions) {
    langByExtMutable[ext] = sfcCap.id;
  }
}

const LANG_BY_EXT = Object.freeze(langByExtMutable);
const GRAMMAR_BY_EXT = Object.freeze(grammarByExtMutable);
const RESOLVE_EXTENSIONS = Object.freeze(resolveExtensionsMutable);

const GRAMMAR_BY_LANG = Object.freeze({
  javascript: 'javascript',
  typescript: 'typescript',
  tsx: 'tsx',
  python: 'python',
  go: 'go',
  rust: 'rust',
  c: 'c',
  cpp: 'cpp',
  shell: 'bash',
  bash: 'bash',
  sql: 'sql'
});

const BRACE_LANGUAGES = new Set(
  SUPPORTED_LANGUAGES.filter((id) =>
    (LANGUAGE_CAPABILITIES as Record<string, LangCapability>)[id].fallbackMode === 'brace'
  )
);
const FALLBACK_SUPPORTED_LANGUAGES = new Set([...SUPPORTED_LANGUAGES, 'markdown']);

function normalizeLang(lang: unknown): string {
  return String(lang || '').trim().toLowerCase();
}

function isLanguageExcluded(lang: unknown): boolean {
  return EXCLUDED_ALIAS_SET.has(normalizeLang(lang));
}

function isStructuredFormat(lang: unknown): boolean {
  return STRUCTURED_SET.has(normalizeLang(lang));
}

/**
 * Returns true strictly for the 16 canonical programming languages (or false for excluded/unknown).
 */
function isLanguageSupported(lang: unknown): boolean {
  const norm = normalizeLang(lang);
  if (!norm || EXCLUDED_ALIAS_SET.has(norm)) return false;
  return SUPPORTED_SET.has(norm);
}

/**
 * Returns true if the language ID (including structured docs/config and grammar dialects like `tsx`/`bash`)
 * is supported by Konoha's code intelligence pipeline.
 */
function isIndexableLanguage(lang: unknown): boolean {
  const norm = normalizeLang(lang);
  if (!norm || EXCLUDED_ALIAS_SET.has(norm)) return false;
  if (norm === 'tsx' || norm === 'bash' || norm === 'svelte') return true;
  return SUPPORTED_SET.has(norm) || STRUCTURED_SET.has(norm);
}

/**
 * Returns the capability descriptor for one of the 16 supported programming languages,
 * normalizing `tsx` -> `typescript` and `bash` -> `shell`. Returns `null` for excluded or unknown languages.
 */
function getCapability(lang: unknown): LangCapability | null {
  let norm = normalizeLang(lang);
  if (norm === 'tsx') norm = 'typescript';
  else if (norm === 'bash') norm = 'shell';
  if (!norm || EXCLUDED_ALIAS_SET.has(norm) || !Object.hasOwn(LANGUAGE_CAPABILITIES, norm)) {
    return null;
  }
  return (LANGUAGE_CAPABILITIES as Record<string, LangCapability>)[norm];
}

/**
 * Detects canonical language ID from a repository path or filename.
 * Explicitly returns `null` for excluded extensions (`.java`, `.cs`, `.lua`) and unknown files.
 */
function detectLanguageByPath(filePath: unknown): string | null {
  const raw = String(filePath || '');
  const dot = raw.lastIndexOf('.');
  if (dot < 0) return null;
  const ext = raw.slice(dot).toLowerCase();
  if (EXCLUDED_EXTENSIONS.includes(ext)) return null;
  return Object.hasOwn(LANG_BY_EXT, ext) ? (LANG_BY_EXT as Record<string, string>)[ext] : null;
}

/**
 * Selects the MIT Tree-sitter WASM grammar key (`GRAMMAR_BY_EXT` / `GRAMMAR_BY_LANG`),
 * or `null` if the file/language uses the lexical fallback or is excluded.
 */
function getWasmGrammarKey(language: unknown, relPath: string = ''): string | null {
  if (isLanguageExcluded(language)) return null;
  const ext = relPath ? PATH_MODULE.extname(relPath).toLowerCase() : '';
  if (ext && EXCLUDED_EXTENSIONS.includes(ext)) return null;
  if (ext && Object.hasOwn(GRAMMAR_BY_EXT, ext)) return (GRAMMAR_BY_EXT as Record<string, string>)[ext];
  const norm = normalizeLang(language);
  return Object.hasOwn(GRAMMAR_BY_LANG, norm) ? (GRAMMAR_BY_LANG as Record<string, string>)[norm] : null;
}

function getExcludedLanguages(): string[] {
  return [...EXCLUDED_LANGUAGES];
}

function getLspCandidates(
  language: unknown,
  relPath: string = ''
): readonly { command: string; args: string[]; languageId: string }[] {
  const cap = getCapability(language) || getCapability(detectLanguageByPath(relPath));
  if (!cap) return [];
  if (cap.id === 'typescript' && PATH_MODULE.extname(String(relPath || '')).toLowerCase() === '.tsx') {
    return cap.lsp.map((c) => ({ ...c, languageId: 'typescriptreact' }));
  }
  if (cap.id === 'javascript' && PATH_MODULE.extname(String(relPath || '')).toLowerCase() === '.jsx') {
    return cap.lsp.map((c) => ({ ...c, languageId: 'javascriptreact' }));
  }
  return cap.lsp;
}

export {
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
};
