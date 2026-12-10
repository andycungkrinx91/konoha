'use strict';

/**
 * Code Intelligence Indexer (Sync & Async WASM AST).
 *
 * Incremental correctness defaults to `verify: 'strict'` (SHA-256 over raw bytes
 * paired with `parser_version`), guaranteeing same-size edits with restored `mtime`
 * never silently skip re-indexing. `fast_stat: true` is strictly opt-in.
 *
 * Uses two-phase indexing (read/parse/embed in memory, then single atomic SQLite
 * transaction commit) so `AbortSignal`, deadline timeouts, or mid-commit failures
 * roll back completely without partial file/FTS corruption.
 */

import fs = require('fs');
import path = require('path');
import config = require('./config');
import parser = require('./parser');
import parserWasm = require('./parser_wasm');
import chunker = require('./chunker');
import graphResolver = require('./graph_resolver');
import walker = require('./walker');
import store = require('./store');
import type { SqliteDatabase as Database } from '@konoha/kernel';
import { loadVectorPipeline } from '../host_bridges.js';

type ParsedChunk = ReturnType<typeof parser.buildChunks>[number] & {
  embedding?: Float32Array | number[] | Buffer | null;
  embeddingModel?: string | null;
};
interface WalkFileEntry {
  absPath: string; relPath: string; language: string; byteSize: number;
  mtimeMs: number; ctimeMs: number; inodeId: string; contentKind: string;
}
interface WalkSkippedEntry { relPath?: string; reason?: string; }
interface ScanTracker { unreadableFiles: Set<string>; transientVanished: Set<string>; }
interface IndexStats {
  indexed: number; skippedUnchanged: number; errors: number; symbols: number; chunks: number;
  skipped: WalkSkippedEntry[]; updatedFileIds: number[];
}
type ParsedCodeResult = ReturnType<typeof parser.parseFile> | Awaited<ReturnType<typeof parserWasm.parseFileAsync>>;

interface PreparedWriteOp {
  kind: 'write'; existingId: number | null; file: WalkFileEntry;
  meta: {
    relPath: string; language: string; byteSize: number; lineCount: number; contentHash: string;
    mtimeMs: number; ctimeMs: number; inodeId: string; parserVersion: string; contentKind: string;
    preferredEmbeddingModel: string;
  };
  parsed: ParsedCodeResult; chunks: ParsedChunk[];
}
interface PreparedTouchOp { kind: 'touch'; existingId: number; file: WalkFileEntry; }
type PreparedOp = PreparedWriteOp | PreparedTouchOp;
interface ScanCompleteness {
  capReached: boolean; unreadableDirs: string[]; unreadableFiles: string[];
  transientVanished: Set<string>; incomplete: boolean; reason: string;
}
interface IndexOptions {
  rootPath?: string; conn?: Database; verify?: string; fast_stat?: boolean; force?: boolean;
  maxFiles?: number; maxFileBytes?: number; respectGitignore?: boolean; timeoutMs?: number;
  signal?: AbortSignal; embed?: boolean; embeddingModel?: string;
  excludeContentKinds?: string[]; deferTestAboveFiles?: number;
  onProgress?: (msg: string) => void; beforeCommitFile?: (op: PreparedOp) => void;
}
interface IndexContext {
  absRoot: string; conn: Database; rootHash: string; headSha: string; verifyMode: string;
  files: WalkFileEntry[]; walkedFiles: WalkFileEntry[]; excludedContentKinds: string[]; deferredFileCount: number;
  walkSkipped: WalkSkippedEntry[]; started: number; deadlineMs: number;
  stats: IndexStats; scanTracker: ScanTracker; scanInfo?: ScanCompleteness;
}
interface EmbedStats {
  embeddedChunks: number; embeddingModel: string | null; semanticSkipped?: string; semantic_skipped?: string;
}

const CHUNK_LIMITS = { CHUNK_MAX_LINES: config.CHUNK_MAX_LINES, CHUNK_MAX_CHARS: config.CHUNK_MAX_CHARS, CHUNK_OVERLAP_LINES: config.CHUNK_OVERLAP_LINES };
const EMBED_SLAB_SIZE = 64;

function _formatChunkForEmbed(chunk: { rel_path?: unknown; symbol_name?: unknown; body?: unknown }): string {
  const header = [chunk.rel_path, chunk.symbol_name].filter(Boolean).join(' | ');
  return header ? `[${String(header)}]\n${String(chunk.body || '')}` : String(chunk.body || '');
}

function _isTimeoutAbort(signal: AbortSignal | undefined): boolean {
  if (!signal || !signal.aborted) return false;
  const reason = (signal as AbortSignal & { reason?: unknown }).reason;
  if (reason instanceof Error) return reason.message.includes('INDEX_TIMEOUT');
  return typeof reason === 'string' && reason.includes('INDEX_TIMEOUT');
}

function _checkAbort(signal: AbortSignal | undefined, deadlineMs: number): void {
  if (signal && signal.aborted) {
    if (_isTimeoutAbort(signal)) {
      const err = new Error('INDEX_TIMEOUT: elapsed deadline reached during code indexing') as Error & { code?: string };
      err.code = 'ETIMEDOUT';
      throw err;
    }
    const err = new Error('INDEX_ABORTED: cancelled via AbortSignal') as Error & { code?: string };
    err.code = 'ABORT_ERR';
    throw err;
  }
  if (deadlineMs > 0 && Date.now() > deadlineMs) {
    const err = new Error('INDEX_TIMEOUT: elapsed deadline reached during code indexing') as Error & { code?: string };
    err.code = 'ETIMEDOUT';
    throw err;
  }
}

function _checkExplicitCancelOnly(signal: AbortSignal | undefined): void {
  if (signal && signal.aborted && !_isTimeoutAbort(signal)) {
    const err = new Error('INDEX_ABORTED: cancelled via AbortSignal') as Error & { code?: string };
    err.code = 'ABORT_ERR';
    throw err;
  }
}

function _formatRollbackError(conn: Database, absRoot: string, err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const prev = store.getRoot(conn, absRoot);
  const prevFiles = Number(prev?.file_count || 0);
  if (prev?.indexed_at && prevFiles > 0) {
    return `0 files committed in latest pass (rolled back; ${prevFiles} previously indexed files preserved): ${raw}`;
  }
  return `0 files committed (rolled back): ${raw}`;
}

function _expectedParserVersion(language: string, relPath: string, useWasm: boolean): string {
  if (!useWasm) return parser.FALLBACK_PARSER_VERSION;
  if (language === 'markdown') return `structured-md-v1-${chunker.CHUNK_SCHEMA_VERSION}`;
  if (language === 'json' || language === 'yaml' || language === 'toml') {
    return `structured-cfg-v1-${chunker.CHUNK_SCHEMA_VERSION}`;
  }
  if (language === 'svelte') return parserWasm.getParserVersion();
  const ext = relPath ? path.extname(relPath).toLowerCase() : '';
  if ((ext && Object.hasOwn(parserWasm.GRAMMAR_BY_EXT, ext)) || Object.hasOwn(parserWasm.GRAMMAR_BY_LANG, language)) {
    return parserWasm.getParserVersion();
  }
  return parser.FALLBACK_PARSER_VERSION;
}

function _loadExistingFileMap(conn: Database, rootHash: string): Map<string, Record<string, unknown>> {
  const rows = conn.prepare('SELECT * FROM code_files WHERE root_hash = ?').all(rootHash);
  const byPath = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    const rel = String(row.rel_path || '');
    if (rel) byPath.set(rel, row);
  }
  return byPath;
}

function _hasStatDrift(existing: Record<string, unknown> | undefined, file: WalkFileEntry): boolean {
  if (!existing) return true;
  if (String(existing.inode_id || '') !== String(file.inodeId || '')) return true;
  if ((existing.content_kind || 'code') !== (file.contentKind || 'code')) return true;
  if (Math.abs((Number(existing.mtime_ms) || 0) - (file.mtimeMs || 0)) >= 0.001) return true;
  if (Math.abs((Number(existing.ctime_ms) || 0) - (file.ctimeMs || 0)) >= 0.001) return true;
  return false;
}

function _isParserVersionCompatible(existing: Record<string, unknown> | undefined, file: WalkFileEntry, requireWasm: boolean): boolean {
  if (!existing) return false;
  const wasmVer = _expectedParserVersion(file.language, file.relPath, true);
  if (requireWasm) return existing.parser_version === wasmVer;
  return existing.parser_version === parser.FALLBACK_PARSER_VERSION || existing.parser_version === wasmVer;
}

function _canSkipByFastStat(
  existing: Record<string, unknown> | undefined, file: WalkFileEntry, versionCompatible: boolean, options: IndexOptions
): boolean {
  const fastOptIn = options.fast_stat === true || options.verify === 'fast_stat';
  if (!fastOptIn || options.force || !existing) return false;
  if (process.platform === 'win32') return false;
  if (!versionCompatible) return false;
  if (existing.byte_size !== file.byteSize) return false;
  return !_hasStatDrift(existing, file);
}

function _yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function _recordFileReadError(err: NodeJS.ErrnoException, file: WalkFileEntry, stats: IndexStats, scanTracker: ScanTracker): null {
  const code = err && err.code;
  if (code === 'ENOENT') {
    stats.skipped.push({ relPath: file.relPath, reason: 'transient vanished: ENOENT' });
    scanTracker.transientVanished.add(file.relPath);
    return null;
  }
  stats.errors += 1;
  stats.skipped.push({
    relPath: file.relPath,
    reason: code === 'EACCES' || code === 'EPERM' ? `unreadable file: ${code}` : `read failed: ${code || err.message}`
  });
  scanTracker.unreadableFiles.add(file.relPath);
  return null;
}

function _readFileBytes(file: WalkFileEntry, stats: IndexStats, scanTracker: ScanTracker): Buffer | null {
  try { return fs.readFileSync(file.absPath); } catch (err) { return _recordFileReadError(err as NodeJS.ErrnoException, file, stats, scanTracker); }
}

async function _readFileBytesAsync(file: WalkFileEntry, stats: IndexStats, scanTracker: ScanTracker): Promise<Buffer | null> {
  try { return await fs.promises.readFile(file.absPath); } catch (err) { return _recordFileReadError(err as NodeJS.ErrnoException, file, stats, scanTracker); }
}

function _buildPreparedWriteOp({ existing, file, source, hash, parsed, parserVersion, options }: {
  existing: Record<string, unknown> | undefined; file: WalkFileEntry; source: string; hash: string;
  parsed: ParsedCodeResult; parserVersion: string; options: IndexOptions;
}): PreparedWriteOp {
  const anchors = parsed.symbols.map((s): Parameters<typeof parser.buildChunks>[1][number] => ({
    startLine: s.startLine,
    endLine: s.endLine,
    kind: s.kind,
    name: s.name,
    parentName: 'parentName' in s && typeof s.parentName === 'string' ? s.parentName : null
  }));
  const chunks = parser.buildChunks(source, anchors, CHUNK_LIMITS) as ParsedChunk[];
  return {
    kind: 'write',
    existingId: existing ? Number(existing.id) : null,
    file,
    meta: {
      relPath: file.relPath, language: file.language, byteSize: file.byteSize, lineCount: source.split('\n').length,
      contentHash: hash, mtimeMs: file.mtimeMs, ctimeMs: file.ctimeMs, inodeId: file.inodeId, parserVersion,
      contentKind: file.contentKind, preferredEmbeddingModel: options.embeddingModel || loadVectorPipeline().EMBED_MODEL_REPO
    },
    parsed,
    chunks
  };
}

function _prepareFileOpSync({ conn, rootHash, file, existingMap, options, stats, scanTracker }: {
  conn: Database; rootHash: string; file: WalkFileEntry; existingMap?: Map<string, Record<string, unknown>>;
  options: IndexOptions; stats: IndexStats; scanTracker: ScanTracker;
}): PreparedOp | null {
  const existing = existingMap ? existingMap.get(file.relPath) : store.getFileRecord(conn, rootHash, file.relPath);
  const versionOk = _isParserVersionCompatible(existing, file, false);
  if (_canSkipByFastStat(existing, file, versionOk, options)) { stats.skippedUnchanged += 1; return null; }

  const rawBuf = _readFileBytes(file, stats, scanTracker);
  if (rawBuf === null) return null;

  const hash = store.contentHash(rawBuf);
  if (!options.force && existing && existing.content_hash === hash && versionOk) {
    if (_hasStatDrift(existing, file)) return { kind: 'touch', existingId: Number(existing.id), file };
    stats.skippedUnchanged += 1;
    return null;
  }

  const source = rawBuf.toString('utf8');
  let parsed: ReturnType<typeof parser.parseFile>;
  try { parsed = parser.parseFile(source, file.language); } catch (err) {
    stats.errors += 1;
    stats.skipped.push({ relPath: file.relPath, reason: `parse failed: ${(err as Error).message}` });
    return null;
  }
  return _buildPreparedWriteOp({ existing, file, source, hash, parsed, parserVersion: parser.FALLBACK_PARSER_VERSION, options });
}

async function _prepareFileOpAsync({ conn, rootHash, file, existingMap, options, stats, scanTracker }: {
  conn: Database; rootHash: string; file: WalkFileEntry; existingMap?: Map<string, Record<string, unknown>>;
  options: IndexOptions; stats: IndexStats; scanTracker: ScanTracker;
}): Promise<PreparedOp | null> {
  const expectedVer = _expectedParserVersion(file.language, file.relPath, true);
  const existing = existingMap ? existingMap.get(file.relPath) : store.getFileRecord(conn, rootHash, file.relPath);
  const versionOk = _isParserVersionCompatible(existing, file, true);
  if (_canSkipByFastStat(existing, file, versionOk, options)) { stats.skippedUnchanged += 1; return null; }

  const rawBuf = await _readFileBytesAsync(file, stats, scanTracker);
  if (rawBuf === null) return null;

  const hash = store.contentHash(rawBuf);
  if (!options.force && existing && existing.content_hash === hash && versionOk) {
    if (_hasStatDrift(existing, file)) return { kind: 'touch', existingId: Number(existing.id), file };
    stats.skippedUnchanged += 1;
    return null;
  }

  const source = rawBuf.toString('utf8');
  let parsed: Awaited<ReturnType<typeof parserWasm.parseFileAsync>>;
  try { parsed = await parserWasm.parseFileAsync(source, file.language, file.relPath); } catch (err) {
    stats.errors += 1;
    stats.skipped.push({ relPath: file.relPath, reason: `parse failed: ${(err as Error).message}` });
    return null;
  }
  return _buildPreparedWriteOp({ existing, file, source, hash, parsed, parserVersion: parsed.parserVersion || expectedVer, options });
}

function _analyzeWalkCompleteness(walkSkipped: WalkSkippedEntry[] = [], tracker: ScanTracker | null = null): ScanCompleteness {
  let capReached = false;
  const unreadableDirs: string[] = [];
  const unreadableFiles: string[] = [];
  const seenFiles = new Set<string>();

  for (const s of walkSkipped) {
    if (!s || typeof s.reason !== 'string') continue;
    if (s.reason.startsWith('file cap reached')) capReached = true;
    else if (s.reason.startsWith('unreadable directory:')) unreadableDirs.push(String(s.relPath || '.').replace(/\\/g, '/'));
    else if (s.reason.startsWith('unreadable file:') || s.reason.startsWith('read failed:')) {
      const rp = String(s.relPath || '').replace(/\\/g, '/');
      if (rp && !seenFiles.has(rp)) { seenFiles.add(rp); unreadableFiles.push(rp); }
    }
  }
  if (tracker && tracker.unreadableFiles) {
    for (const rp of tracker.unreadableFiles) {
      const norm = String(rp || '').replace(/\\/g, '/');
      if (norm && !seenFiles.has(norm)) { seenFiles.add(norm); unreadableFiles.push(norm); }
    }
  }

  const incomplete = capReached || unreadableDirs.length > 0 || unreadableFiles.length > 0;
  const parts: string[] = [];
  if (capReached) parts.push('file cap reached during walk');
  if (unreadableDirs.length > 0) parts.push(`unreadable directories skipped: ${unreadableDirs.slice(0, 5).join(', ')}`);
  if (unreadableFiles.length > 0) parts.push(`unreadable files skipped: ${unreadableFiles.slice(0, 5).join(', ')}`);

  return { capReached, unreadableDirs, unreadableFiles, transientVanished: tracker ? tracker.transientVanished : new Set(), incomplete, reason: parts.join('; ') };
}

function _isUnderSkippedDir(relPath: string, prefixes: string[]): boolean {
  for (const dir of prefixes) {
    if (relPath === dir || relPath.startsWith(`${dir}/`)) return true;
  }
  return false;
}

function _pruneVanished(conn: Database, rootHash: string, files: WalkFileEntry[], scanInfo: Partial<ScanCompleteness> = {}): number {
  const unreadable = Array.isArray(scanInfo.unreadableDirs) ? scanInfo.unreadableDirs : [];
  if (scanInfo.capReached || unreadable.includes('.')) return 0;
  const transientVanished = scanInfo.transientVanished || new Set<string>();
  const present = new Set(files.filter((f) => !transientVanished.has(f.relPath)).map((f) => f.relPath));
  const unreadableFiles = new Set(Array.isArray(scanInfo.unreadableFiles) ? scanInfo.unreadableFiles : []);
  const skipPrefixes = unreadable.filter((d) => d && d !== '.').map((d) => d.replace(/\/+$/, ''));
  const known = conn.prepare('SELECT id, rel_path FROM code_files WHERE root_hash = ?').all(rootHash);
  const deleteFileStmt = conn.prepare('DELETE FROM code_files WHERE id = ?');
  let removed = 0;
  for (const row of known) {
    const relPath = String(row.rel_path || '');
    if (present.has(relPath) || unreadableFiles.has(relPath)) continue;
    if (skipPrefixes.length > 0 && _isUnderSkippedDir(relPath, skipPrefixes)) continue;
    deleteFileStmt.run(row.id as number);
    removed += 1;
  }
  return removed;
}

function _initContextBase(options: IndexOptions): {
  absRoot: string; conn: Database; rootHash: string; existingRoot: Record<string, unknown> | undefined;
} {
  const rootPath = options.rootPath;
  if (!rootPath) throw new Error('code_intel: rootPath is required');
  const absRoot = path.resolve(rootPath);
  if (!fs.existsSync(absRoot) || !fs.statSync(absRoot).isDirectory()) {
    throw new Error(`code_intel: not a directory: ${absRoot}`);
  }
  const conn = options.conn || store.openConnection();
  const existingRoot = store.getRoot(conn, absRoot);
  const rootHash = store.ensureRoot(conn, absRoot);
  store.markRootStatus(conn, rootHash, 'indexing', '');
  return { absRoot, conn, rootHash, existingRoot };
}

function _buildContextState(
  base: { absRoot: string; conn: Database; rootHash: string; existingRoot: Record<string, unknown> | undefined },
  walkRes: { files: WalkFileEntry[]; skipped?: WalkSkippedEntry[] },
  options: IndexOptions
): IndexContext {
  const headSha = store.resolveGitHeadSha(base.absRoot);
  const verifyMode = (options.fast_stat === true || options.verify === 'fast_stat') ? 'fast_stat' : 'strict';
  const started = Date.now();
  const deadlineMs = options.timeoutMs && options.timeoutMs > 0 ? started + options.timeoutMs : 0;
  const walkSkipped = Array.isArray(walkRes.skipped) ? walkRes.skipped : [];
  const walkedFiles = walkRes.files;
  let excludedContentKinds = Array.isArray(options.excludeContentKinds)
    ? options.excludeContentKinds.map((k) => String(k).trim()).filter(Boolean)
    : [];
  const hasSnapshot = options.force !== true && Boolean(base.existingRoot?.indexed_at) && Number(base.existingRoot?.file_count || 0) > 0;
  if (
    excludedContentKinds.length === 0
    && typeof options.deferTestAboveFiles === 'number' && options.deferTestAboveFiles > 0
    && options.force !== true && !hasSnapshot
    && walkedFiles.length > options.deferTestAboveFiles
    && walkedFiles.some((f) => (f.contentKind || 'code') === 'test')
  ) {
    excludedContentKinds = ['test'];
  }
  const excludeSet = new Set(excludedContentKinds);
  const files = excludeSet.size > 0
    ? walkedFiles.filter((f) => !excludeSet.has(f.contentKind || 'code'))
    : walkedFiles;
  const deferredFileCount = walkedFiles.length - files.length;
  const scanTracker: ScanTracker = { unreadableFiles: new Set(), transientVanished: new Set() };
  const stats: IndexStats = { indexed: 0, skippedUnchanged: 0, errors: 0, symbols: 0, chunks: 0, skipped: [...walkSkipped], updatedFileIds: [] };
  return {
    absRoot: base.absRoot, conn: base.conn, rootHash: base.rootHash, headSha, verifyMode,
    files, walkedFiles, excludedContentKinds, deferredFileCount, walkSkipped, started, deadlineMs, stats, scanTracker
  };
}

function _prepareIndexContext(options: IndexOptions): IndexContext {
  const base = _initContextBase(options);
  const walkRes = walker.walk(base.absRoot, {
    maxFiles: options.maxFiles || config.MAX_FILES_PER_ROOT,
    maxFileBytes: options.maxFileBytes || config.MAX_FILE_BYTES,
    respectGitignore: options.respectGitignore
  }) as { files: WalkFileEntry[]; skipped?: WalkSkippedEntry[] };
  return _buildContextState(base, walkRes, options);
}

async function _prepareIndexContextAsync(options: IndexOptions): Promise<IndexContext> {
  const base = _initContextBase(options);
  await _yieldEventLoop();
  const walkRes = (await walker.walkAsync(base.absRoot, {
    maxFiles: options.maxFiles || config.MAX_FILES_PER_ROOT,
    maxFileBytes: options.maxFileBytes || config.MAX_FILE_BYTES,
    respectGitignore: options.respectGitignore
  })) as { files: WalkFileEntry[]; skipped?: WalkSkippedEntry[] };
  return _buildContextState(base, walkRes, options);
}

function _buildIndexResult(
  ctx: IndexContext, counts: ReturnType<typeof store.finalizeRoot>, removed: number, extra: Record<string, unknown> = {}
): Record<string, unknown> {
  const scanInfo = ctx.scanInfo || { incomplete: false, capReached: false, unreadableDirs: [], unreadableFiles: [] };
  return {
    rootHash: ctx.rootHash, rootPath: ctx.absRoot, headSha: counts.headSha,
    status: counts.status || (scanInfo.incomplete || ctx.deferredFileCount > 0 ? 'stale' : 'fresh'),
    incomplete: Boolean(scanInfo.incomplete), capReached: Boolean(scanInfo.capReached),
    needsPhase2: ctx.deferredFileCount > 0 && !scanInfo.incomplete, deferredFiles: ctx.deferredFileCount, walkedFiles: ctx.walkedFiles.length,
    unreadableDirs: scanInfo.unreadableDirs || [], unreadableFiles: scanInfo.unreadableFiles || [],
    verifyMode: ctx.verifyMode, files: counts.files, symbols: counts.symbols, chunks: counts.chunks, edges: counts.edges,
    ...extra, indexed: ctx.stats.indexed, removed, skippedUnchanged: ctx.stats.skippedUnchanged,
    errors: ctx.stats.errors, skipped: ctx.stats.skipped, durationMs: Date.now() - ctx.started
  };
}

function _commitIndexTransaction(
  ctx: IndexContext, ops: PreparedOp[],
  existingChunkEmbeddings: Array<{ chunkId: number; vector: Float32Array | number[] }>,
  embedStats: EmbedStats | null, options: IndexOptions
): { counts: ReturnType<typeof store.finalizeRoot>; removed: number; edgesResolved: number; slabDirty: boolean } {
  const scanInfo = _analyzeWalkCompleteness(ctx.walkSkipped, ctx.scanTracker);
  ctx.scanInfo = scanInfo;
  const tx = ctx.conn.transaction(() => {
    for (const op of ops) {
      // Never abort an already-prepared commit transaction on INDEX_TIMEOUT:
      // committing parsed AST/FTS5 ops preserves progress and avoids fail loops.
      _checkExplicitCancelOnly(options.signal);
      if (typeof options.beforeCommitFile === 'function') options.beforeCommitFile(op);
      if (op.kind === 'touch') { store.touchFileStats(ctx.conn, op.existingId, op.file); ctx.stats.skippedUnchanged += 1; continue; }
      const fileId = store.writeFile(ctx.conn, ctx.rootHash, op.meta, op.parsed, op.chunks);
      ctx.stats.indexed += 1;
      ctx.stats.symbols += op.parsed.symbols.length;
      ctx.stats.chunks += op.chunks.length;
      ctx.stats.updatedFileIds.push(fileId);
      if (typeof options.onProgress === 'function') options.onProgress(`indexed ${op.file.relPath}`);
    }
    _checkExplicitCancelOnly(options.signal);
    const removed = _pruneVanished(ctx.conn, ctx.rootHash, ctx.walkedFiles, scanInfo);
    const hasGraphDelta = ctx.stats.updatedFileIds.length > 0 || removed > 0;
    const edgesResolved = hasGraphDelta ? graphResolver.resolveEdgesForRoot(ctx.conn, ctx.rootHash, ctx.absRoot, ctx.stats.updatedFileIds) : 0;
    const hasEmbeddingDelta = Boolean(existingChunkEmbeddings && existingChunkEmbeddings.length > 0 && embedStats && embedStats.embeddingModel);
    if (hasEmbeddingDelta && embedStats?.embeddingModel) {
      store.writeChunkEmbeddingsById(ctx.conn, ctx.rootHash, embedStats.embeddingModel, existingChunkEmbeddings);
    }
    const phase1Reason = ctx.deferredFileCount > 0
      ? `phase 1 partial index (${ctx.excludedContentKinds.join(', ')} pending: ${ctx.deferredFileCount})`
      : '';
    const finalizeOpts = scanInfo.incomplete
      ? { status: 'stale', error: scanInfo.reason }
      : (ctx.deferredFileCount > 0 ? { status: 'stale', error: phase1Reason } : { status: 'fresh' });
    const counts = store.finalizeRoot(ctx.conn, ctx.rootHash, ctx.headSha, finalizeOpts);
    return { counts, removed, edgesResolved, slabDirty: hasGraphDelta || hasEmbeddingDelta };
  });

  const committed = tx();
  if (committed.slabDirty) store.invalidateVectorSlab(ctx.rootHash);
  return committed;
}

function _reusableHashSet(conn: Database, fileId: number | null, modelRepo: string): Set<string> {
  if (!fileId) return new Set();
  const rows = conn.prepare(
    "SELECT content_hash FROM code_chunks WHERE file_id = ? AND embedding IS NOT NULL AND embedding_model = ? AND content_hash != ''"
  ).all(fileId, modelRepo);
  return new Set(rows.map((r) => String(r.content_hash || '')));
}

type PendingEmbedWorkItem =
  | { type: 'new'; chunk: ParsedChunk; payload: { rel_path: string; symbol_name: string | null; body: string } }
  | { type: 'existing'; row: Record<string, unknown>; payload: Record<string, unknown> };

async function _preparePendingEmbeddings(
  ctx: IndexContext, ops: PreparedOp[], options: IndexOptions
): Promise<{ embedStats: EmbedStats; existingChunkEmbeddings: Array<{ chunkId: number; vector: Float32Array | number[] }> }> {
  if (options.embed === false) {
    return { embedStats: { embeddedChunks: 0, embeddingModel: null, semanticSkipped: 'disabled_by_option', semantic_skipped: 'disabled_by_option' }, existingChunkEmbeddings: [] };
  }
  const vectorPipeline = loadVectorPipeline();
  if (!vectorPipeline.isSemanticSearchEnabled()) {
    return { embedStats: { embeddedChunks: 0, embeddingModel: null, semanticSkipped: 'disabled_by_env', semantic_skipped: 'disabled_by_env' }, existingChunkEmbeddings: [] };
  }
  const runtime = vectorPipeline.getRuntimeStatus();
  if (!runtime.available) {
    const reason = typeof runtime.reason === 'string' && runtime.reason ? runtime.reason : 'embedding runtime unavailable';
    return { embedStats: { embeddedChunks: 0, embeddingModel: null, semanticSkipped: reason, semantic_skipped: reason }, existingChunkEmbeddings: [] };
  }

  const modelRepo = options.embeddingModel || vectorPipeline.EMBED_MODEL_REPO;
  const overwrittenFileIds = new Set(
    ops.filter((op): op is PreparedWriteOp => op.kind === 'write' && op.existingId !== null).map((op) => op.existingId as number)
  );
  const pendingExisting = store.getUnembeddedChunks(ctx.conn, ctx.rootHash, modelRepo)
    .filter((c) => !overwrittenFileIds.has(Number(c.file_id)));

  const workItems: PendingEmbedWorkItem[] = [];
  for (const op of ops) {
    if (op.kind !== 'write') continue;
    const reusable = _reusableHashSet(ctx.conn, op.existingId, modelRepo);
    for (const chunk of op.chunks) {
      if (chunk.contentHash && reusable.has(chunk.contentHash)) continue;
      workItems.push({ type: 'new', chunk, payload: { rel_path: op.file.relPath, symbol_name: chunk.symbolName || null, body: chunk.body } });
    }
  }
  for (const row of pendingExisting) workItems.push({ type: 'existing', row, payload: row });
  if (workItems.length === 0) return { embedStats: { embeddedChunks: 0, embeddingModel: modelRepo }, existingChunkEmbeddings: [] };

  const existingChunkEmbeddings: Array<{ chunkId: number; vector: Float32Array | number[] }> = [];
  let embeddedChunks = 0;

  const COMMIT_HEADROOM_MS = 2500;
  for (let start = 0; start < workItems.length; start += EMBED_SLAB_SIZE) {
    if (start > 0) await _yieldEventLoop();
    _checkExplicitCancelOnly(options.signal);
    if (_isTimeoutAbort(options.signal) || (ctx.deadlineMs > 0 && Date.now() + COMMIT_HEADROOM_MS >= ctx.deadlineMs)) {
      const reason = 'embedding time budget reached; AST and FTS5 index committed';
      return { embedStats: { embeddedChunks, embeddingModel: modelRepo, semanticSkipped: reason, semantic_skipped: reason }, existingChunkEmbeddings };
    }
    const slice = workItems.slice(start, start + EMBED_SLAB_SIZE);
    const texts = slice.map((item) => _formatChunkForEmbed(item.payload));
    let vectors: Float32Array[];
    try { vectors = await vectorPipeline.embedBatch(texts, { modelRepo }); } catch (err) {
      const e = err as NodeJS.ErrnoException;
      if (e && e.code === 'ABORT_ERR') throw err;
      const reason = (e && e.message) || 'embedding runtime unavailable';
      return { embedStats: { embeddedChunks, embeddingModel: modelRepo, semanticSkipped: reason, semantic_skipped: reason }, existingChunkEmbeddings };
    }
    _checkExplicitCancelOnly(options.signal);
    for (let idx = 0; idx < slice.length; idx++) {
      const item = slice[idx];
      if (item.type === 'new') { item.chunk.embedding = vectors[idx]; item.chunk.embeddingModel = modelRepo; }
      else existingChunkEmbeddings.push({ chunkId: Number(item.row.id), vector: vectors[idx] });
      embeddedChunks += 1;
    }
    if (typeof options.onProgress === 'function') options.onProgress(`embedded ${embeddedChunks}/${workItems.length} chunks`);
    if (_isTimeoutAbort(options.signal) || (ctx.deadlineMs > 0 && Date.now() + COMMIT_HEADROOM_MS >= ctx.deadlineMs)) {
      const reason = 'embedding time budget reached; AST and FTS5 index committed';
      return { embedStats: { embeddedChunks, embeddingModel: modelRepo, semanticSkipped: reason, semantic_skipped: reason }, existingChunkEmbeddings };
    }
  }
  return { embedStats: { embeddedChunks, embeddingModel: modelRepo }, existingChunkEmbeddings };
}

function indexRepository(options: IndexOptions = {}): Record<string, unknown> {
  const ctx = _prepareIndexContext(options);
  try {
    const existingMap = _loadExistingFileMap(ctx.conn, ctx.rootHash);
    const ops: PreparedOp[] = [];
    for (const file of ctx.files) {
      _checkAbort(options.signal, ctx.deadlineMs);
      const op = _prepareFileOpSync({ conn: ctx.conn, rootHash: ctx.rootHash, file, existingMap, options, stats: ctx.stats, scanTracker: ctx.scanTracker });
      if (op) ops.push(op);
    }
    const { counts, removed, edgesResolved } = _commitIndexTransaction(ctx, ops, [], null, options);
    return _buildIndexResult(ctx, counts, removed, { edgesResolved });
  } catch (err) {
    store.invalidateVectorSlab(ctx.rootHash);
    store.markRootStatus(ctx.conn, ctx.rootHash, 'failed', _formatRollbackError(ctx.conn, ctx.absRoot, err));
    throw err;
  }
}

async function _indexFilesAsync(ctx: IndexContext, options: IndexOptions, fileDelayMs: number, ops: PreparedOp[]): Promise<void> {
  const existingMap = _loadExistingFileMap(ctx.conn, ctx.rootHash);
  let lastYieldAt = Date.now();
  for (let idx = 0; idx < ctx.files.length; idx++) {
    _checkAbort(options.signal, ctx.deadlineMs);
    const file = ctx.files[idx];
    if (fileDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, fileDelayMs));
    const op = await _prepareFileOpAsync({ conn: ctx.conn, rootHash: ctx.rootHash, file, existingMap, options, stats: ctx.stats, scanTracker: ctx.scanTracker });
    if (op) ops.push(op);
    if (typeof options.onProgress === 'function' && (idx === 0 || (idx + 1) % 25 === 0 || idx + 1 === ctx.files.length)) {
      options.onProgress(`parsed ${idx + 1}/${ctx.files.length}`);
    }
    if ((idx + 1) % 4 === 0 || Date.now() - lastYieldAt >= 8) { await _yieldEventLoop(); lastYieldAt = Date.now(); }
  }
}

async function _embedPhaseAsync(
  ctx: IndexContext, ops: PreparedOp[], options: IndexOptions
): Promise<{ embedStats: EmbedStats; existingChunkEmbeddings: Array<{ chunkId: number; vector: Float32Array | number[] }> }> {
  try { return await _preparePendingEmbeddings(ctx, ops, options); } catch (err) {
    const e = err as NodeJS.ErrnoException;
    if (e && (e.code === 'ABORT_ERR' || e.code === 'ETIMEDOUT')) throw err;
    const reason = (e && e.message) || 'embedding runtime unavailable';
    return { embedStats: { embeddedChunks: 0, embeddingModel: null, semanticSkipped: reason, semantic_skipped: reason }, existingChunkEmbeddings: [] };
  }
}

async function indexRepositoryAsync(options: IndexOptions = {}): Promise<Record<string, unknown>> {
  const ctx = await _prepareIndexContextAsync(options);
  const fileDelayMs = Number.parseInt(process.env.KONOHA_INDEX_FILE_DELAY_MS || '', 10) || 0;
  try {
    const ops: PreparedOp[] = [];
    await _indexFilesAsync(ctx, options, fileDelayMs, ops);
    const { embedStats, existingChunkEmbeddings } = await _embedPhaseAsync(ctx, ops, options);
    await _yieldEventLoop();
    const { counts, removed, edgesResolved } = _commitIndexTransaction(ctx, ops, existingChunkEmbeddings, embedStats, options);
    return _buildIndexResult(ctx, counts, removed, { edgesResolved, ...embedStats });
  } catch (err) {
    store.invalidateVectorSlab(ctx.rootHash);
    store.markRootStatus(ctx.conn, ctx.rootHash, 'failed', _formatRollbackError(ctx.conn, ctx.absRoot, err));
    throw err;
  }
}

const indexerExports = {
  indexRepository,
  indexRepositoryAsync
};

export = indexerExports;
