'use strict';

import fs = require('fs');
import path = require('path');
import autoIndex = require('./auto_index');
import indexer = require('./indexer');
import store = require('./store');
import query = require('./query');
import lspMod = require('./lsp_manager');
import type { SqliteDatabase as Database } from '@konoha/kernel';
import {
  loadFileToolsRouterPaths,
  loadVectorPipeline,
  type FileToolsRouterPathsHost
} from '../host_bridges.js';
import { loadKernelSwallow, loadPrimitives } from '../workspace_bridge.js';

const swallow = loadKernelSwallow();

export interface CodeIntelToolArgs {
  root?: string; dir?: string; directory?: string; repo?: string; path?: string;
  file?: string; file_path?: string; rel_path?: string; relPath?: string;
  query?: string; q?: string; text?: string; pattern?: string;
  name?: string; symbol?: string; identifier?: string;
  limit?: number | string; filter?: string; semantic?: boolean; rerank?: boolean;
  force?: boolean; verify?: string; fast_stat?: boolean; embed?: boolean;
  embedding_model?: string; max_files?: number | string; timeout_ms?: number | string;
  max_depth?: number | string; max_nodes?: number | string;
  start_line?: number | string; end_line?: number | string; line?: number | string;
  lsp?: boolean; lsp_timeout_ms?: number;
}

interface SearchHitRaw {
  relPath?: string; rootHash?: string; rootPath?: string; language?: string; startLine?: number; endLine?: number;
  symbolName?: string; score?: number; vectorScore?: number; rerankScore?: number;
  provenance?: string; confidence?: number; parseEngine?: string; contentHash?: string; snippet?: string;
}

interface SymbolEntryRaw {
  name?: string; kind?: string; parentName?: string | null; relPath?: string;
  rootHash?: string; rootPath?: string;
  language?: string; startLine?: number; endLine?: number; signature?: string;
  provenance?: string; confidence?: number; parseEngine?: string; contentHash?: string;
}

interface ImpactNodeRaw {
  relPath?: string; rootHash?: string; rootPath?: string; line?: number; depth?: number; kind?: string;
  target?: string; enclosing?: unknown; provenance?: string;
  confidence?: number; resolved?: boolean; contentHash?: string;
}

interface RelatedItemRaw {
  relPath?: string; language?: string; contentKind?: string; score?: number;
  structuralScore?: number; vectorScore?: number; rerankScore?: number;
  reasons?: unknown; relationships?: unknown; bestSpan?: unknown;
  provenance?: string; confidence?: number; parseEngine?: string; contentHash?: string; snippet?: string;
}

function _asDirectory(raw: unknown): string {
  const abs = path.resolve(String(raw));
  try { return fs.statSync(abs).isDirectory() ? abs : path.dirname(abs); } catch (_) { return abs; }
}

function _tryFollowParentSymlink(cursor: string, pending: string[], depth: number): string {
  let lstat: fs.Stats | null = null;
  try { lstat = fs.lstatSync(cursor); } catch (_) { return 'continue'; }
  if (!lstat) return 'continue';
  if (!lstat.isSymbolicLink() || depth >= 16) return 'break';
  try {
    const targetPath = path.resolve(path.dirname(cursor), fs.readlinkSync(cursor));
    const fullTarget = pending.length > 0 ? path.join(targetPath, ...pending) : targetPath;
    return _realpathOrResolve(fullTarget, depth + 1);
  } catch (_) { return 'break'; }
}

function _resolveNonexistentRealpath(resolved: string, depth: number): string {
  const pending: string[] = [];
  let cursor = resolved;
  while (cursor && cursor !== path.dirname(cursor)) {
    const step = _tryFollowParentSymlink(cursor, pending, depth);
    if (step === 'break') break;
    if (step !== 'continue') return step;
    pending.unshift(path.basename(cursor));
    cursor = path.dirname(cursor);
  }
  try {
    const base = fs.existsSync(cursor) ? fs.realpathSync(cursor) : cursor;
    return pending.length > 0 ? path.join(base, ...pending) : base;
  } catch (_) { return resolved; }
}

function _realpathOrResolve(target: unknown, depth = 0): string {
  const resolved = path.resolve(String(target));
  try { return fs.realpathSync(resolved); } catch (_) { return _resolveNonexistentRealpath(resolved, depth); }
}

function _router(): FileToolsRouterPathsHost {
  return loadFileToolsRouterPaths();
}

function _validateRootPath(raw: unknown): string {
  const realDir = _realpathOrResolve(_asDirectory(raw));
  _router().assertWithinAllowed(realDir);
  return realDir;
}

function _optionalRoot(args: CodeIntelToolArgs): string | undefined {
  const raw = args.root || args.dir || args.directory || args.repo || args.path;
  return raw ? _validateRootPath(raw) : undefined;
}

function _rootPath(args: CodeIntelToolArgs): string {
  const raw = args.root || args.dir || args.directory || args.repo || args.path || _router().getWorkspaceRoot() || process.cwd();
  return _validateRootPath(raw);
}

function _resolveContainedFile(rootPath: string | undefined, rawFile: string): { realFile: string; relPath: string } {
  const normalizedInput = rawFile.replace(/\\/g, '/');
  if (rootPath) {
    const candidate = path.isAbsolute(rawFile) ? path.resolve(rawFile) : path.resolve(rootPath, rawFile);
    const realFile = _realpathOrResolve(candidate);
    const rel = path.relative(rootPath, realFile);
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      throw new Error(`Path outside repository root: ${rawFile}`);
    }
    _router().assertWithinAllowed(realFile);
    return { realFile, relPath: rel.replace(/\\/g, '/') };
  }
  const base = _realpathOrResolve(_router().getWorkspaceRoot() || process.cwd());
  const candidate = path.isAbsolute(rawFile) ? path.resolve(rawFile) : path.resolve(base, rawFile);
  const realFile = _realpathOrResolve(candidate);
  const relFromBase = path.relative(base, realFile);
  if (relFromBase === '..' || relFromBase.startsWith(`..${path.sep}`) || path.isAbsolute(relFromBase)) {
    throw new Error(`Path outside workspace: ${rawFile}`);
  }
  _router().assertWithinAllowed(realFile);
  const rel = path.relative(base, realFile);
  const relPath = (!rel.startsWith('..') && !path.isAbsolute(rel)) ? rel.replace(/\\/g, '/') : normalizedInput.replace(/^\.\//, '');
  return { realFile, relPath };
}

function _conn(): Database {
  return store.openConnection();
}

function _isExpectedRootResolutionError(err: unknown): boolean {
  const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
  if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES' || code === 'EPERM') return true;
  const msg = err instanceof Error ? err.message : String(err || '');
  return /outside (?:repository root|workspace)|not exist|no such file|not a directory|root required|cannot determine/i.test(msg);
}

function _isClosedDbError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /not open|closed|SQLITE_MISUSE|cannot open/i.test(msg);
}

async function _prewarmRoot(args: CodeIntelToolArgs = {}): Promise<void> {
  let explicitRoot: string | undefined;
  let rootPath: string | undefined;
  try {
    explicitRoot = _optionalRoot(args);
    rootPath = explicitRoot || _rootPath(args);
  } catch (err) {
    if (_isExpectedRootResolutionError(err)) return;
    throw err;
  }
  if (!rootPath || !fs.existsSync(rootPath)) return;
  if (!explicitRoot && autoIndex.isUnsafeFallbackRoot(rootPath)) return;
  try {
    const conn = _conn();
    if (!conn || (conn as { open?: boolean }).open === false) return;
    if (autoIndex.isUsableRoot(store.getRoot(conn, rootPath))) return;
    await autoIndex.ensureRootIndexedAsync(conn, rootPath, args.timeout_ms !== undefined ? Number(args.timeout_ms) : undefined);
  } catch (err) {
    if (_isClosedDbError(err)) return;
    throw err;
  }
}

const {
  FIXED_EMBED_TIMEOUT_MS,
  FIXED_EMBED_TIMEOUT_SECONDS,
  formatOperationTimeoutHandling,
  isTimeoutError
} = loadPrimitives();
const DEFAULT_CODE_INDEX_EMBED_TIMEOUT_MS = FIXED_EMBED_TIMEOUT_MS;

function _buildIndexOptions(args: CodeIntelToolArgs = {}): {
  rootPath: string; conn: Database; force: boolean; verify: string; fast_stat: boolean;
  embed: boolean; embeddingModel: string | undefined; maxFiles: number | undefined; timeoutMs: number | undefined;
} {
  const rootPath = _rootPath(args);
  const verify = (args.verify === 'fast_stat' || args.fast_stat === true) ? 'fast_stat' : 'strict';
  const explicitTimeoutMs = args.timeout_ms !== undefined ? Number(args.timeout_ms) : undefined;
  const hasTimeoutBudget = typeof explicitTimeoutMs === 'number' && Number.isFinite(explicitTimeoutMs) && explicitTimeoutMs > 0;
  // Default embed to false on timeout-bounded calls (e.g. 30s read-only agents / 60s auto-index)
  // so AST + FTS5 completes in milliseconds instead of tripping ONNX embedding timeouts.
  const embed = args.embed !== undefined
    ? args.embed !== false
    : (hasTimeoutBudget ? false : loadVectorPipeline().isSemanticSearchEnabled());
  const timeoutMs = hasTimeoutBudget
    ? explicitTimeoutMs
    : (embed ? DEFAULT_CODE_INDEX_EMBED_TIMEOUT_MS : undefined);
  return {
    rootPath, conn: _conn(), force: args.force === true, verify, fast_stat: verify === 'fast_stat',
    embed,
    embeddingModel: args.embedding_model,
    maxFiles: args.max_files !== undefined ? Number(args.max_files) : undefined,
    timeoutMs
  };
}

function _formatIndexResponse(result: Record<string, unknown>): Record<string, unknown> {
  const skipped = Array.isArray(result.skipped) ? result.skipped : [];
  const out: Record<string, unknown> = {
    root: result.rootPath, root_hash: result.rootHash, status: result.status, verify_mode: result.verifyMode || 'strict',
    files: result.files, symbols: result.symbols, chunks: result.chunks, edges: result.edges || 0,
    edges_resolved: result.edgesResolved || 0, embedded_chunks: result.embeddedChunks || 0, embedding_model: result.embeddingModel || null,
    indexed_now: result.indexed, removed: result.removed, unchanged: result.skippedUnchanged, errors: result.errors,
    duration_ms: result.durationMs, skipped: skipped.slice(0, 50)
  };
  if (result.semanticSkipped) out.semantic_skipped = result.semanticSkipped;
  if (result.timeoutHandling || result.timeout_handling) {
    out.timeout_handling = result.timeoutHandling || result.timeout_handling;
  }
  if (result.incomplete) {
    out.incomplete = true;
    out.cap_reached = Boolean(result.capReached);
    out.unreadable_dirs = result.unreadableDirs || [];
    out.unreadable_files = result.unreadableFiles || [];
  }
  return out;
}

async function _withTimeoutAbort<T>(timeoutMs: number | undefined, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | null = null;
  if (timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => controller.abort(new Error('INDEX_TIMEOUT: elapsed deadline reached during code indexing')), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  }
  try { return await fn(controller.signal); } finally { if (timer) clearTimeout(timer); }
}

function codeIndex(args: CodeIntelToolArgs = {}): Record<string, unknown> {
  return _formatIndexResponse(indexer.indexRepository(_buildIndexOptions(args)));
}

async function codeIndexAsync(args: CodeIntelToolArgs = {}): Promise<Record<string, unknown>> {
  const opts = _buildIndexOptions(args);
  try {
    const result = await _withTimeoutAbort(opts.timeoutMs, (signal) => indexer.indexRepositoryAsync({ ...opts, signal }));
    return _formatIndexResponse(result);
  } catch (err) {
    if (isTimeoutError(err)) {
      const budgetSec = opts.timeoutMs ? Math.max(1, Math.round(opts.timeoutMs / 1000)) : FIXED_EMBED_TIMEOUT_SECONDS;
      const handling = formatOperationTimeoutHandling({
        operation: 'embed',
        timeoutSeconds: budgetSec,
        resumeCommand: 'code_index({ root, embed: true })'
      });
      const baseMsg = err instanceof Error ? err.message : String(err);
      const wrapped = new Error(`${baseMsg} — ${handling}`) as Error & { code?: string; timeoutHandling?: string };
      if (err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string') {
        wrapped.code = (err as { code: string }).code;
      }
      wrapped.timeoutHandling = handling;
      throw wrapped;
    }
    throw err;
  }
}

function _formatSearchResponse(result: Record<string, unknown>): Record<string, unknown> {
  const rawHits = Array.isArray(result.hits) ? (result.hits as SearchHitRaw[]) : [];
  return {
    query: result.query, total: result.total, degraded: result.degraded,
    ...(result.semantic_status ? { semantic_status: result.semantic_status } : {}),
    semantic_applied: Boolean(result.semantic_applied), reranked: Boolean(result.reranked),
    ...(result.snapshot ? { snapshot: result.snapshot } : {}),
    ...(result.reason ? { reason: result.reason } : {}),
    ...(result.index_incomplete ? { index_incomplete: true } : {}),
    ...(result.error ? { error: result.error } : {}),
    hits: rawHits.map((h) => ({
      path: h.relPath,
      ...(h.rootPath ? { root: h.rootPath } : {}),
      ...(h.rootHash ? { root_hash: h.rootHash } : {}),
      language: h.language, lines: [h.startLine, h.endLine],
      ...(h.symbolName ? { symbol: h.symbolName } : {}), score: h.score,
      ...(h.vectorScore ? { vector_score: h.vectorScore } : {}),
      ...(h.rerankScore ? { rerank_score: h.rerankScore } : {}),
      provenance: h.provenance || 'heuristic', confidence: h.confidence !== undefined ? h.confidence : 0.6,
      ...(h.parseEngine ? { parse_engine: h.parseEngine } : {}),
      ...(h.contentHash ? { content_hash: h.contentHash } : {}), snippet: h.snippet
    }))
  };
}

function _searchOptions(args: CodeIntelToolArgs = {}) {
  return {
    query: args.query || args.q || args.text || args.pattern, conn: _conn(), rootPath: _optionalRoot(args),
    limit: args.limit !== undefined ? Number(args.limit) : undefined, filter: args.filter, semantic: args.semantic, rerank: args.rerank
  };
}

function codeSearch(args: CodeIntelToolArgs = {}): Record<string, unknown> {
  const opts = _searchOptions(args);
  if (!opts.query) return { error: 'query is required' };
  return _formatSearchResponse(query.search(opts));
}

async function codeSearchAsync(args: CodeIntelToolArgs = {}): Promise<Record<string, unknown>> {
  const opts = _searchOptions(args);
  if (!opts.query) return { error: 'query is required' };
  await _prewarmRoot(args);
  return _formatSearchResponse(await query.searchAsync(opts));
}

function _buildSymbolImpactSummary(name: unknown, conn: Database, rootPath: string | undefined): Record<string, unknown> | undefined {
  const impactRes = query.impact({ name, conn, rootPath, maxDepth: 1, maxNodes: 8 });
  if (impactRes.error || !Array.isArray(impactRes.nodes) || impactRes.nodes.length === 0) return undefined;
  const nodes = impactRes.nodes as ImpactNodeRaw[];
  return {
    total_refs: nodes.length,
    truncated: Boolean(impactRes.truncated || nodes.length > 5),
    sample_callers: nodes.slice(0, 5).map((n) => ({
      path: n.relPath,
      ...(n.rootPath ? { root: n.rootPath } : {}),
      ...(n.rootHash ? { root_hash: n.rootHash } : {}),
      line: n.line,
      kind: n.kind,
      enclosing: n.enclosing
    }))
  };
}

function codeSymbol(args: CodeIntelToolArgs = {}): Record<string, unknown> {
  const name = args.name || args.symbol || args.identifier;
  if (!name) return { error: 'name is required' };
  const conn = _conn();
  const rootPath = _optionalRoot(args);
  const result = query.findSymbol({ name, conn, rootPath });
  const rawSymbols = Array.isArray(result.symbols) ? (result.symbols as SymbolEntryRaw[]) : [];
  const disableImpactSummary = process.env.KONOHA_DISABLE_IMPACT_SUMMARY === '1';
  const impactSummary = !disableImpactSummary && !result.error && rawSymbols.length >= 1 && rawSymbols.length <= 5
    ? _buildSymbolImpactSummary(name, conn, rootPath)
    : undefined;
  return {
    name: result.name, ambiguous: result.ambiguous, candidate_count: result.candidateCount || 0,
    ...(result.snapshot ? { snapshot: result.snapshot } : {}),
    ...(result.index_incomplete ? { index_incomplete: true } : {}),
    ...(result.error ? { error: result.error } : {}),
    ...(impactSummary ? { impact_summary: impactSummary } : {}),
    symbols: rawSymbols.map((s) => ({
      name: s.name, kind: s.kind, parent: s.parentName || null, path: s.relPath,
      ...(s.rootPath ? { root: s.rootPath } : {}),
      ...(s.rootHash ? { root_hash: s.rootHash } : {}),
      language: s.language,
      lines: [s.startLine, s.endLine], signature: s.signature, provenance: s.provenance || 'heuristic',
      confidence: s.confidence !== undefined ? s.confidence : 0.6,
      ...(s.parseEngine ? { parse_engine: s.parseEngine } : {}), ...(s.contentHash ? { content_hash: s.contentHash } : {})
    }))
  };
}

interface LspRootHint {
  rootPath?: string;
  rootHash?: string;
  allowPathRootArg?: boolean;
}

function _resolveAnchoredRootPath(anchorRoot?: LspRootHint): string | null {
  if (!anchorRoot) return null;
  try {
    if (anchorRoot.rootHash) {
      const row = _conn().prepare('SELECT root_path FROM code_index_roots WHERE root_hash = ?').get(anchorRoot.rootHash);
      if (row && typeof row.root_path === 'string' && row.root_path && fs.existsSync(row.root_path)) {
        return _validateRootPath(row.root_path);
      }
    }
    if (anchorRoot.rootPath && fs.existsSync(anchorRoot.rootPath)) {
      return _validateRootPath(anchorRoot.rootPath);
    }
    return null;
  } catch (err) { swallow(err, 'code_intel_tools#resolveAnchoredRootPath'); return null; }
}

function _resolveRootByRelPath(relPath: string | undefined): string | null {
  if (!relPath) return null;
  try {
    const roots = store.listRoots(_conn());
    const match = roots.find((r) => typeof r.root_path === 'string' && r.root_path && fs.existsSync(path.join(r.root_path, relPath)));
    return match ? _validateRootPath(match.root_path) : null;
  } catch (err) { swallow(err, 'code_intel_tools#resolveRootByRelPath'); return null; }
}

function _resolveRootForLsp(args: CodeIntelToolArgs, relPath = '', anchorRoot?: LspRootHint): string | null {
  const explicit = args.root || args.dir || args.directory || args.repo || (anchorRoot?.allowPathRootArg ? args.path : undefined);
  if (explicit) return _validateRootPath(explicit);
  const anchored = _resolveAnchoredRootPath(anchorRoot);
  if (anchored) return anchored;
  const byRelPath = _resolveRootByRelPath(relPath);
  if (byRelPath) return byRelPath;
  const ws = _router().getWorkspaceRoot();
  if (!ws) return null;
  try {
    const resolved = _validateRootPath(ws);
    return fs.existsSync(resolved) ? resolved : null;
  } catch (err) {
    if (_isExpectedRootResolutionError(err)) return null;
    throw err;
  }
}

async function codeSymbolAsync(args: CodeIntelToolArgs = {}): Promise<Record<string, unknown>> {
  await _prewarmRoot(args);
  const base = codeSymbol(args);
  const symbolsList = Array.isArray(base.symbols)
    ? (base.symbols as Array<{ name?: string; path?: string; root?: string; root_hash?: string; language?: string; lines?: Array<number | undefined> }>)
    : [];
  if (base.error || args.lsp === false || symbolsList.length === 0) return base;
  const first = symbolsList[0];
  const rootPath = _resolveRootForLsp(args, first.path, {
    rootPath: first.root,
    rootHash: first.root_hash,
    allowPathRootArg: true
  });
  if (!rootPath) return base;
  const targetRootHash = first.root_hash || store.computeRootHash(rootPath);
  const scopedSymbols = targetRootHash
    ? symbolsList.filter((s) => !s.root_hash || s.root_hash === targetRootHash)
    : symbolsList;
  const lsp = await lspMod.defaultManager.enrichSymbol({
    rootPath,
    name: typeof base.name === 'string' ? base.name : undefined,
    symbols: scopedSymbols.map((s) => ({
      name: s.name, relPath: s.path, language: s.language,
      startLine: Array.isArray(s.lines) && typeof s.lines[0] === 'number' ? s.lines[0] : 1
    })),
    timeoutMs: args.lsp_timeout_ms
  });
  return lsp && lsp.lsp_available ? { ...base, lsp } : base;
}

function codeContext(args: CodeIntelToolArgs = {}): Record<string, unknown> {
  const rawFile = args.file || args.file_path || args.path || args.rel_path || args.relPath;
  if (!rawFile) return { error: 'file is required' };
  const rootPath = _optionalRoot(args);
  const { relPath } = _resolveContainedFile(rootPath, rawFile);
  const result = query.getContext({
    relPath, conn: _conn(), rootPath,
    startLine: args.start_line !== undefined ? Number(args.start_line) : args.line !== undefined ? Number(args.line) : undefined,
    endLine: args.end_line !== undefined ? Number(args.end_line) : undefined
  });
  if (result.error) return { error: result.error };
  const startLine = Number(result.startLine || 0);
  const endLine = Number(result.endLine || 0);
  return {
    path: result.relPath,
    ...(result.rootPath ? { root: result.rootPath } : {}),
    ...(result.rootHash ? { root_hash: result.rootHash } : {}),
    language: result.language, lines: startLine > 0 ? [startLine, endLine] : [0, 0],
    empty: !result.text, out_of_range: Boolean(result.outOfRange), truncated: Boolean(result.truncated),
    provenance: result.provenance || 'heuristic', confidence: result.confidence !== undefined ? result.confidence : 0.6,
    ...(result.parseEngine ? { parse_engine: result.parseEngine } : {}),
    ...(result.contentHash ? { content_hash: result.contentHash } : {}),
    ...(result.snapshot ? { snapshot: result.snapshot } : {}),
    content: result.text
  };
}

async function codeContextAsync(args: CodeIntelToolArgs = {}): Promise<Record<string, unknown>> {
  await _prewarmRoot(args);
  const base = codeContext(args);
  if (base.error || base.out_of_range || base.empty || args.lsp === false) return base;
  const basePath = typeof base.path === 'string' ? base.path : '';
  const snapshotRootHash = base.snapshot && typeof (base.snapshot as { root_hash?: unknown }).root_hash === 'string'
    ? (base.snapshot as { root_hash: string }).root_hash
    : undefined;
  const rootPath = _resolveRootForLsp(args, basePath, {
    rootPath: typeof base.root === 'string' ? base.root : undefined,
    rootHash: typeof base.root_hash === 'string' ? base.root_hash : snapshotRootHash
  });
  if (!rootPath) return base;
  const linesArr = Array.isArray(base.lines) ? (base.lines as number[]) : [1];
  const lsp = await lspMod.defaultManager.enrichContext({
    rootPath, relPath: basePath, startLine: linesArr[0] || 1,
    language: typeof base.language === 'string' ? base.language : null, timeoutMs: args.lsp_timeout_ms
  });
  return lsp && lsp.lsp_available ? { ...base, lsp } : base;
}

function codeImpact(args: CodeIntelToolArgs = {}): Record<string, unknown> {
  const name = args.name || args.symbol || args.identifier;
  if (!name) return { error: 'name is required' };
  const result = query.impact({
    name, conn: _conn(), rootPath: _optionalRoot(args),
    maxDepth: args.max_depth !== undefined ? Number(args.max_depth) : undefined,
    maxNodes: args.max_nodes !== undefined ? Number(args.max_nodes) : undefined
  });
  if (result.error) return { error: result.error };
  const nodes = Array.isArray(result.nodes) ? (result.nodes as ImpactNodeRaw[]) : [];
  return {
    name: result.name, truncated: result.truncated, max_depth: result.maxDepth,
    ...(result.snapshot ? { snapshot: result.snapshot } : {}),
    dependents: nodes.map((n) => ({
      path: n.relPath,
      ...(n.rootPath ? { root: n.rootPath } : {}),
      ...(n.rootHash ? { root_hash: n.rootHash } : {}),
      line: n.line, depth: n.depth, kind: n.kind, of: n.target, enclosing: n.enclosing,
      provenance: n.provenance || 'unresolved', confidence: n.confidence !== undefined ? n.confidence : 0.35,
      resolved: Boolean(n.resolved), ...(n.contentHash ? { content_hash: n.contentHash } : {})
    }))
  };
}

async function codeImpactAsync(args: CodeIntelToolArgs = {}): Promise<Record<string, unknown>> {
  await _prewarmRoot(args);
  const base = codeImpact(args);
  if (base.error || args.lsp === false) return base;
  const conn = _conn();
  const baseName = typeof base.name === 'string' ? base.name : '';
  const rawRootArg = args.root || args.dir || args.directory || args.repo || args.path;
  const rootPathOpt = rawRootArg
    ? _validateRootPath(rawRootArg)
    : undefined;
  const symRes = query.findSymbol({ name: baseName, conn, rootPath: rootPathOpt });
  const symList = Array.isArray(symRes && symRes.symbols) ? (symRes.symbols as lspMod.AnchorSymbolLike[]) : [];
  const anchor = symList[0] || null;
  if (!anchor) return base;
  const rootPath = rootPathOpt || _resolveRootForLsp(args, anchor.relPath, {
    rootPath: anchor.rootPath,
    rootHash: anchor.rootHash,
    allowPathRootArg: true
  });
  if (!rootPath) return base;
  const lsp = await lspMod.defaultManager.enrichImpact({ rootPath, anchorSymbol: anchor, name: baseName, timeoutMs: args.lsp_timeout_ms });
  if (!lsp || !lsp.lsp_available) return base;
  const anchorRootHash = anchor.rootHash || store.computeRootHash(rootPath) || '';
  const dependents = Array.isArray(base.dependents) ? (base.dependents as Array<Record<string, unknown>>) : [];
  const existingKeys = new Set(dependents.map((d) => `${String(d.root_hash || '')}:${String(d.path)}:${String(d.line)}`));
  const merged = [...dependents];
  for (const ref of lsp.references || []) {
    const key = `${anchorRootHash}:${ref.relPath}:${ref.line}`;
    if (existingKeys.has(key)) continue;
    existingKeys.add(key);
    merged.push({
      path: ref.relPath,
      root: rootPath,
      ...(anchorRootHash ? { root_hash: anchorRootHash } : {}),
      line: ref.line, depth: 1, kind: 'lsp_reference',
      of: baseName, enclosing: null, provenance: 'lsp', confidence: 1.0, resolved: true
    });
  }
  return { ...base, dependents: merged, lsp };
}

function _buildRelatedOptions(args: CodeIntelToolArgs = {}) {
  const rootPath = _optionalRoot(args);
  const hasExplicitDir = Boolean(args.root || args.dir || args.directory || args.repo);
  const rawFile = args.file || args.file_path || args.rel_path || args.relPath || (hasExplicitDir ? args.path : undefined);
  const symbol = args.symbol || args.name || args.identifier;
  if (!rawFile && !symbol) return { error: 'file or symbol is required' };
  const relPath = rawFile ? _resolveContainedFile(rootPath, rawFile).relPath : '';
  return {
    conn: _conn(), rootPath, relPath, symbol,
    limit: args.limit !== undefined ? Number(args.limit) : undefined,
    filter: args.filter, semantic: args.semantic, rerank: args.rerank
  };
}

function _formatRelatedResponse(result: Record<string, unknown>): Record<string, unknown> {
  if (result.error) return { error: result.error, anchor: result.anchor || null, related: [], total: 0 };
  const rels = Array.isArray(result.related) ? (result.related as RelatedItemRaw[]) : [];
  return {
    anchor: result.anchor, total: result.total,
    ...(result.semantic_status ? { semantic_status: result.semantic_status } : {}),
    semantic_applied: Boolean(result.semantic_applied), reranked: Boolean(result.reranked), degraded: Boolean(result.degraded),
    ...(result.snapshot ? { snapshot: result.snapshot } : {}),
    ...(result.reason ? { reason: result.reason } : {}),
    related: rels.map((r) => ({
      path: r.relPath, language: r.language, content_kind: r.contentKind, score: r.score,
      structural_score: r.structuralScore, vector_score: r.vectorScore, rerank_score: r.rerankScore,
      reasons: r.reasons, relationships: r.relationships, best_span: r.bestSpan,
      provenance: r.provenance || 'heuristic', confidence: r.confidence !== undefined ? r.confidence : 0.6,
      ...(r.parseEngine ? { parse_engine: r.parseEngine } : {}),
      ...(r.contentHash ? { content_hash: r.contentHash } : {}), snippet: r.snippet
    }))
  };
}

function codeRelated(args: CodeIntelToolArgs = {}): Record<string, unknown> {
  const opts = _buildRelatedOptions(args);
  if (opts.error) return { error: opts.error };
  return _formatRelatedResponse(query.related(opts));
}

async function codeRelatedAsync(args: CodeIntelToolArgs = {}): Promise<Record<string, unknown>> {
  const opts = _buildRelatedOptions(args);
  if (opts.error) return { error: opts.error };
  await _prewarmRoot(args);
  const base = _formatRelatedResponse(await query.relatedAsync(opts));
  const anchor = (base.anchor && typeof base.anchor === 'object')
    ? (base.anchor as { relPath?: string; rootHash?: string; rootPath?: string; symbol?: string; language?: string })
    : null;
  if (base.error || args.lsp === false || !anchor || !anchor.relPath) return base;
  const rootPath = opts.rootPath || _resolveRootForLsp(args, anchor.relPath, {
    rootPath: anchor.rootPath,
    rootHash: anchor.rootHash
  });
  if (!rootPath) return base;
  let anchorLine = Number(args.line) || 1;
  const targetSym = opts.symbol || anchor.symbol;
  if (!args.line && targetSym) {
    const found = query.findSymbol({ name: targetSym, conn: opts.conn, rootPath });
    const syms = Array.isArray(found.symbols) ? (found.symbols as Array<{ relPath?: string; startLine?: number }>) : [];
    const match = syms.find((s) => s.relPath === anchor.relPath);
    if (match && typeof match.startLine === 'number') anchorLine = match.startLine;
  }
  const lsp = await lspMod.defaultManager.enrichRelated({
    rootPath, relPath: anchor.relPath, line: anchorLine, symbol: targetSym,
    language: anchor.language || null, timeoutMs: args.lsp_timeout_ms
  });
  return lsp && lsp.lsp_available ? { ...base, lsp } : base;
}

function codeStatus(args: CodeIntelToolArgs = {}): Record<string, unknown> {
  const conn = _conn();
  const result = query.status({ conn, rootPath: _optionalRoot(args) });
  const runtime = loadVectorPipeline().getRuntimeStatus();
  return {
    fts_available: store.ftsAvailable(conn), semantic_status: runtime.semanticStatus, lsp: lspMod.defaultManager.getStatusSnapshot(),
    roots: result.roots.map((r) => ({
      root: r.root_path, root_hash: r.root_hash, head_sha: r.head_sha || '',
      ...(r.current_head_sha ? { current_head_sha: r.current_head_sha } : {}), status: r.status,
      snapshot_consistent: r.snapshot_consistent !== undefined ? Boolean(r.snapshot_consistent) : (r.status === 'fresh' || r.status === 'ready'),
      stale_head: Boolean(r.stale_head), files: r.file_count, symbols: r.symbol_count, chunks: r.chunk_count,
      indexed_at: r.indexed_at, indexed_epoch_ms: Number(r.indexed_epoch_ms || 0), error: r.error || null
    }))
  };
}

function codeRemove(args: CodeIntelToolArgs = {}): { root: string; removed: boolean } {
  const rootPath = _rootPath(args);
  autoIndex.clearPendingBackgroundWork(rootPath);
  const removed = store.removeRoot(_conn(), rootPath);
  return { root: rootPath, removed };
}

function startBackgroundPrewarm(rootPath: string | null | undefined): boolean {
  return autoIndex.startBackgroundPrewarm(rootPath);
}

export {
  codeIndex as code_index,
  codeIndexAsync as code_index_async,
  codeSearch as code_search,
  codeSearchAsync as code_search_async,
  codeSymbol as code_symbol,
  codeSymbolAsync as code_symbol_async,
  codeContext as code_context,
  codeContextAsync as code_context_async,
  codeImpact as code_impact,
  codeImpactAsync as code_impact_async,
  codeRelated as code_related,
  codeRelatedAsync as code_related_async,
  codeStatus as code_status,
  codeRemove as code_remove,
  startBackgroundPrewarm,
  startBackgroundPrewarm as start_background_prewarm
};
