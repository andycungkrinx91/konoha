/**
 * Web-Tree-Sitter WASM AST parser and structured Markdown/config extractor.
 *
 * Loads only offline MIT grammars pinned in `assets/grammars/grammars.lock.json`
 * and verifies SHA-256 digests on both `tree-sitter.wasm` and every language
 * grammar before `Language.load(bytes)`.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { resolveDomainRepoRoot } from '../repo_root.js';
import { loadWebTreeSitter, type WtsLanguage, type WtsModule } from '../host_bridges.js';
import { CHUNK_SCHEMA_VERSION } from './chunker';
import { parseFile as parseFallback, type FallbackImportEdge, type FallbackRef, type FallbackSymbol } from './lexer_fallback';
import {
  walkAst,
  parseMarkdownStructured,
  parseConfigStructured,
  type AstParseResult
} from './ast_inspectors';
import {
  EXCLUDED_EXTENSIONS,
  GRAMMAR_BY_EXT,
  GRAMMAR_BY_LANG,
  detectLanguageByPath,
  getWasmGrammarKey,
  isIndexableLanguage,
  isLanguageExcluded
} from './capabilities';

const EXTRACTOR_VERSION = 'ast-extract-v1';
const GRAMMARS_DIR_ENV = 'KONOHA_GRAMMARS_DIR';

interface GrammarLockSpec {
  language?: string;
  file: string;
  wasm_sha256: string;
}

interface LockfileData {
  runtime: {
    file?: string;
    wasm?: string;
    sha256?: string;
    runtime_wasm_sha256?: string;
  };
  grammars: GrammarLockSpec[] | Record<string, Omit<GrammarLockSpec, 'language'>>;
  byLanguage: Record<string, GrammarLockSpec>;
}

export interface LexerOrUnsupportedParseResult {
  symbols: FallbackSymbol[];
  refs: (FallbackRef | AstParseResult['refs'][number])[];
  imports: FallbackImportEdge[];
  parserVersion: string;
  parseEngine: AstParseResult['parseEngine'] | 'lexer' | 'unsupported';
}

let _wtsModule: WtsModule | null = null;
let _runtimeInitPromise: Promise<WtsModule> | null = null;
let _cachedLock: LockfileData | null = null;
let _cachedLockDir: string | null = null;
let _cachedParserVersion: string | null = null;
let _cachedParserVersionDir: string | null = null;
const _loadedLanguages = new Map<string, WtsLanguage>();

function _resolveContainedWasm(grammarsDir: string, relFile: string | undefined): string {
  const root = path.resolve(grammarsDir);
  const candidate = path.resolve(root, String(relFile || ''));
  const rel = path.relative(root, candidate);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`WASM_PATH_OUTSIDE_GRAMMARS: ${relFile}`);
  }
  return candidate;
}

/**
 * Resolves the bundled Tree-sitter WASM grammars directory.
 */
function getBundledGrammarsDir(): string {
  const overrideDir = process.env[GRAMMARS_DIR_ENV];
  if (overrideDir && overrideDir.trim()) return path.resolve(overrideDir.trim());
  const candidates = [
    path.join(resolveDomainRepoRoot(), 'assets', 'grammars'),
    path.resolve(__dirname, '..', '..', '..', '..', 'assets', 'grammars'),
    path.resolve(__dirname, '..', '..', 'assets', 'grammars'),
    path.join(os.homedir(), '.konoha', 'assets', 'grammars')
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  return candidates[0];
}

function _sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function _loadLockfile(grammarsDir: string): LockfileData {
  if (_cachedLock && _cachedLockDir === grammarsDir) return _cachedLock;
  const lockPath = path.join(grammarsDir, 'grammars.lock.json');
  if (!fs.existsSync(lockPath)) {
    throw new Error(`WASM_GRAMMAR_LOCK_MISSING: missing ${lockPath}`);
  }
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as Partial<LockfileData> | null;
  if (!lock || !lock.runtime || !lock.grammars) {
    throw new Error(`WASM_GRAMMAR_LOCK_INVALID: malformed ${lockPath}`);
  }
  const byLanguage: Record<string, GrammarLockSpec> = {};
  const entries: GrammarLockSpec[] = Array.isArray(lock.grammars)
    ? lock.grammars
    : Object.entries(lock.grammars).map(([language, spec]) => ({ language, ...spec }));
  for (const spec of entries) {
    if (spec && spec.language) byLanguage[spec.language] = spec;
  }
  _cachedLock = { runtime: lock.runtime, grammars: lock.grammars, byLanguage };
  _cachedLockDir = grammarsDir;
  return _cachedLock;
}

/**
 * Computes the deterministic parser version hash covering grammar WASMs, chunk schema, and AST extractor.
 */
function getParserVersion(): string {
  const grammarsDir = getBundledGrammarsDir();
  if (_cachedParserVersion && _cachedParserVersionDir === grammarsDir) return _cachedParserVersion;
  try {
    const lock = _loadLockfile(grammarsDir);
    const runtimeSha = lock.runtime.sha256 || lock.runtime.runtime_wasm_sha256 || '';
    const parts = [runtimeSha];
    for (const key of Object.keys(lock.byLanguage).sort()) {
      parts.push(`${key}:${lock.byLanguage[key].wasm_sha256 || ''}`);
    }
    parts.push(CHUNK_SCHEMA_VERSION, EXTRACTOR_VERSION);
    const digest = crypto.createHash('sha256').update(parts.join('\n'), 'utf8').digest('hex').slice(0, 12);
    _cachedParserVersion = `ts-wasm-v1-${digest}`;
    _cachedParserVersionDir = grammarsDir;
    return _cachedParserVersion;
  } catch {
    return `ts-wasm-v1-${CHUNK_SCHEMA_VERSION}`;
  }
}

function _initRuntime(grammarsDir: string, lock: LockfileData): Promise<WtsModule> {
  if (_runtimeInitPromise) return _runtimeInitPromise;
  _runtimeInitPromise = (async () => {
    const runtimeWasm = _resolveContainedWasm(grammarsDir, lock.runtime.file || lock.runtime.wasm || 'tree-sitter.wasm');
    if (!fs.existsSync(runtimeWasm)) {
      throw new Error(`WASM_RUNTIME_MISSING: ${runtimeWasm}`);
    }
    const bytes = fs.readFileSync(runtimeWasm);
    const actualSha = _sha256Buffer(bytes);
    const expectedSha = lock.runtime.sha256 || lock.runtime.runtime_wasm_sha256 || '';
    if (!expectedSha || actualSha !== expectedSha) {
      throw new Error(`WASM_SUPPLY_CHAIN_MISMATCH: tree-sitter.wasm sha256=${actualSha}`);
    }
    if (!_wtsModule) {
      _wtsModule = loadWebTreeSitter();
    }
    await _wtsModule.Parser.init({ locateFile: () => runtimeWasm });
    return _wtsModule;
  })().catch((err: unknown) => {
    _runtimeInitPromise = null;
    throw err;
  });
  return _runtimeInitPromise;
}

let _lastParseYieldMs = 0;

async function _yieldAfterWarmHit(wasCached: boolean): Promise<void> {
  // Cached grammar lookups resolve via microtasks only; yield a macrotask periodically
  // so sustained warmed parseFileAsync() loops cannot starve the Node.js event loop.
  if (!wasCached) {
    _lastParseYieldMs = Date.now();
    return;
  }
  const now = Date.now();
  if (now - _lastParseYieldMs >= 4) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    _lastParseYieldMs = Date.now();
  }
}

async function _loadGrammar(grammarKey: string): Promise<{ wts: WtsModule; langObj: WtsLanguage; fromCache: boolean }> {
  const grammarsDir = getBundledGrammarsDir();
  const lock = _loadLockfile(grammarsDir);
  const wts = await _initRuntime(grammarsDir, lock);
  const cacheKey = `${grammarsDir}:${grammarKey}`;
  const cached = _loadedLanguages.get(cacheKey);
  if (cached) {
    return { wts, langObj: cached, fromCache: true };
  }

  const spec = lock.byLanguage[grammarKey];
  if (!spec) {
    throw new Error(`WASM_GRAMMAR_UNREGISTERED: ${grammarKey}`);
  }
  const wasmPath = _resolveContainedWasm(grammarsDir, spec.file);
  if (!fs.existsSync(wasmPath)) {
    throw new Error(`WASM_GRAMMAR_MISSING: ${wasmPath}`);
  }
  const bytes = fs.readFileSync(wasmPath);
  const actualSha = _sha256Buffer(bytes);
  if (actualSha !== spec.wasm_sha256) {
    throw new Error(`WASM_SUPPLY_CHAIN_MISMATCH: ${spec.file} sha256=${actualSha} expected=${spec.wasm_sha256}`);
  }
  const langObj = await wts.Language.load(bytes);
  _loadedLanguages.set(cacheKey, langObj);
  return { wts, langObj, fromCache: false };
}

async function _parseWithGrammar(
  text: string,
  effectiveLang: string,
  grammarKey: string
): Promise<AstParseResult | LexerOrUnsupportedParseResult> {
  try {
    const { wts, langObj, fromCache } = await _loadGrammar(grammarKey);
    await _yieldAfterWarmHit(fromCache);
    const parser = new wts.Parser();
    parser.setLanguage(langObj);
    const tree = parser.parse(text);
    try {
      if (!tree) {
        return { symbols: [], refs: [], imports: [], parserVersion: getParserVersion(), parseEngine: 'tree-sitter-wasm' };
      }
      return walkAst(tree, text, effectiveLang, grammarKey, getParserVersion());
    } finally {
      if (tree && typeof tree.delete === 'function') tree.delete();
      if (typeof parser.delete === 'function') parser.delete();
    }
  } catch (err: unknown) {
    const code = (err as { code?: string } | null)?.code;
    const msg = err instanceof Error ? err.message : String(err);
    if ((typeof code === 'string' && code.startsWith('WASM_')) || msg.startsWith('WASM_')) throw err;
    const fb = parseFallback(text, effectiveLang === 'svelte' ? 'typescript' : effectiveLang);
    return {
      ...fb,
      imports: Array.isArray(fb.imports) ? fb.imports : [],
      parserVersion: 'fallback-lexer-v1',
      parseEngine: 'lexer'
    };
  }
}

async function _parseSvelteComponentAsync(
  text: string
): Promise<AstParseResult | LexerOrUnsupportedParseResult> {
  const scriptRe = /<script(\b[^>]*)?>([\s\S]*?)<\/script>/gi;
  const symbols: AstParseResult['symbols'] = [];
  const refs: AstParseResult['refs'] = [];
  const imports: AstParseResult['imports'] = [];
  let match: RegExpExecArray | null;
  let parsedAny = false;
  let parseEngine: AstParseResult['parseEngine'] | 'lexer' = 'tree-sitter-wasm';

  while ((match = scriptRe.exec(text)) !== null) {
    parsedAny = true;
    const attrs = match[1] || '';
    const body = match[2] || '';
    const openTagEnd = match.index + match[0].indexOf('>') + 1;
    const prefixNewlines = (text.slice(0, openTagEnd).match(/\n/g) || []).length;
    const scriptLang = /\blang\s*=\s*["'](?:ts|typescript)["']/i.test(attrs) ? 'typescript' : 'javascript';
    const padded = '\n'.repeat(prefixNewlines) + body;
    const part = await _parseWithGrammar(padded, scriptLang, scriptLang);
    if (part.parseEngine === 'lexer') parseEngine = 'lexer';
    for (const sym of part.symbols) symbols.push({ ...sym, language: 'svelte' });
    for (const ref of part.refs) refs.push(ref);
    for (const imp of part.imports) imports.push(imp);
  }

  return {
    symbols,
    refs,
    imports,
    parserVersion: getParserVersion(),
    parseEngine: parsedAny ? parseEngine : 'tree-sitter-wasm'
  };
}

/**
 * Parses `source` asynchronously using bundled MIT `web-tree-sitter` WASM grammars
 * for the 10 active WASM grammars (covering JS, TS/TSX, Svelte script blocks, Python,
 * Go, Rust, C, C++, Bash, SQL), structured extractors for Markdown/JSON/YAML/TOML, or
 * lexical fallback for the remaining supported languages (PHP, Ruby, Kotlin, Swift, Dart,
 * Elixir, Zig). Excluded languages (Java, C#, Lua) return an empty unsupported result.
 */
async function parseFileAsync(
  source: string | null | undefined,
  language?: string | null,
  relPath = ''
): Promise<AstParseResult | LexerOrUnsupportedParseResult> {
  const text = String(source || '');
  const detectedFromPath = relPath ? detectLanguageByPath(relPath) : null;
  const relExt = relPath ? path.extname(String(relPath)).toLowerCase() : '';
  if (relExt && EXCLUDED_EXTENSIONS.includes(relExt)) {
    return { symbols: [], refs: [], imports: [], parserVersion: 'unsupported', parseEngine: 'unsupported' };
  }
  const effectiveLang = language || detectedFromPath || '';
  if (isLanguageExcluded(effectiveLang) || !isIndexableLanguage(effectiveLang)) {
    return { symbols: [], refs: [], imports: [], parserVersion: 'unsupported', parseEngine: 'unsupported' };
  }
  if (effectiveLang === 'markdown') return parseMarkdownStructured(text);
  if (effectiveLang === 'json' || effectiveLang === 'yaml' || effectiveLang === 'toml') {
    return parseConfigStructured(text, effectiveLang);
  }
  if (effectiveLang === 'svelte') return _parseSvelteComponentAsync(text);
  const grammarKey = getWasmGrammarKey(effectiveLang, relPath);
  if (!grammarKey) {
    const fb = parseFallback(text, effectiveLang);
    return {
      ...fb,
      imports: Array.isArray(fb.imports) ? fb.imports : [],
      parserVersion: 'fallback-lexer-v1',
      parseEngine: 'lexer'
    };
  }
  return _parseWithGrammar(text, effectiveLang, grammarKey);
}

export {
  EXTRACTOR_VERSION,
  GRAMMAR_BY_EXT,
  GRAMMAR_BY_LANG,
  getBundledGrammarsDir,
  getParserVersion,
  parseFileAsync
};
