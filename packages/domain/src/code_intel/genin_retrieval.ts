'use strict';

/**
 * Unified @genin Retrieval & Persistent Codebase Memory Orchestrator.
 *
 * Bridges Konoha's native `code_intel` SQLite index, complementary stdio LSP
 * enrichment, and persistent `persona_memories` / `projects` tables so `@genin`
 * and `sannin` delegation envelopes receive incremental repository truth and
 * structural architecture memory under a deterministic character budget.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import store = require('./store');
import * as queryEngine from './query';
import provenance = require('./provenance');
import indexer = require('./indexer');
import { defaultManager as lspManager, type LspCommandSpecInput } from './lsp_manager';
import type { SqliteDatabase as Database } from '@konoha/kernel';
import { loadKernel } from '../workspace_bridge.js';
import { loadPersonaMemory } from '../host_bridges.js';

const DEFAULT_MAX_CHARS = 1200;
const DEFAULT_MAX_HITS = 5;
const DEFAULT_SYNC_MAX_FILES = 5000;
const QUERY_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'how', 'does',
  'what', 'where', 'when', 'find', 'search', 'explore', 'check', 'analyze',
  'understand', 'show', 'list', 'code', 'file', 'files', 'repo', 'repository',
  'project', 'system', 'module', 'using', 'all', 'about', 'trace', 'inspect'
]);

interface TopologySummary {
  files: number;
  symbols: number;
  chunks: number;
  edges: number;
  languages: string[];
  hubs: string[];
}

interface FreshIndexResult {
  available: boolean;
  reason?: string;
  rootPath?: string;
  rootHash?: string;
  status?: string;
  indexResult?: Record<string, unknown> | null;
  topology?: TopologySummary;
}

interface RetrievalOptions {
  projectPath?: string;
  rootPath?: string;
  conn?: Database;
  sync?: boolean;
  embed?: boolean;
  maxFiles?: number;
  timeoutMs?: number;
  query?: string;
  agentName?: string;
  sessionId?: string;
  dbPath?: string;
  maxHits?: number;
  maxChars?: number;
  lsp?: boolean;
  lspTimeoutMs?: number;
  lspCommandOverride?: LspCommandSpecInput;
}

interface HitLike {
  relPath?: unknown;
  startLine?: unknown;
  endLine?: unknown;
  symbolName?: unknown;
  snippet?: unknown;
}

interface SymbolLike {
  name?: unknown;
  relPath?: unknown;
  startLine?: unknown;
}

interface ImpactLike {
  target?: unknown;
  nodes?: Array<{ relPath?: unknown; line?: unknown; kind?: unknown }>;
}

function _isValidRepoDir(projectPath: unknown): string | null {
  if (!projectPath || typeof projectPath !== 'string') return null;
  const abs = path.resolve(projectPath);
  if (path.dirname(abs) === abs) return null;
  try {
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) return null;
    return abs;
  } catch (_) {
    return null;
  }
}

function _extractCandidateSymbols(queryText: unknown): string[] {
  const raw = String(queryText || '');
  const seen = new Set<string>();
  const candidates: string[] = [];
  const push = (tok: string): void => {
    const clean = tok.replace(/[^A-Za-z0-9_$]/g, '');
    if (clean.length < 3 || seen.has(clean) || QUERY_STOPWORDS.has(clean.toLowerCase())) return;
    seen.add(clean);
    candidates.push(clean);
  };
  for (const m of raw.matchAll(/`([A-Za-z0-9_$.:-]{3,64})`/g)) {
    const parts = m[1].split(/[.:/]/);
    push(parts[parts.length - 1]);
  }
  for (const m of raw.matchAll(/\b([A-Za-z_$][A-Za-z0-9_$]{2,60})\b/g)) {
    const token = m[1];
    if (/[A-Z]/.test(token.slice(1)) || token.includes('_')) push(token);
  }
  for (const m of raw.matchAll(/\b([A-Za-z_$][A-Za-z0-9_$]{2,60})\b/g)) {
    push(m[1]);
  }
  return candidates.slice(0, 6);
}

function _buildRetrievalQuery(queryText: unknown): string {
  const clean = String(queryText || '').replace(/[`"']/g, ' ').trim();
  if (!clean) return '';
  const tokens = clean
    .split(/\s+/)
    .map((t) => t.replace(/^[^A-Za-z0-9_./-]+|[^A-Za-z0-9_./-]+$/g, ''))
    .filter((t) => t.length >= 2 && !QUERY_STOPWORDS.has(t.toLowerCase()));
  return (tokens.length > 0 ? tokens : clean.split(/\s+/)).slice(0, 8).join(' ');
}

function _summarizeTopology(conn: Database, rootHash: string): TopologySummary {
  const counts = conn.prepare(`SELECT
      (SELECT COUNT(*) FROM code_files WHERE root_hash = ?) AS files,
      (SELECT COUNT(*) FROM code_symbols WHERE root_hash = ?) AS symbols,
      (SELECT COUNT(*) FROM code_chunks WHERE root_hash = ?) AS chunks,
      (SELECT COUNT(*) FROM code_edges WHERE root_hash = ?) AS edges`).get(rootHash, rootHash, rootHash, rootHash);
  const langs = conn.prepare(
    'SELECT language, COUNT(*) AS cnt FROM code_files WHERE root_hash = ? GROUP BY language ORDER BY cnt DESC, language ASC LIMIT 5'
  ).all(rootHash);
  const hubs = conn.prepare(`SELECT f.rel_path, COUNT(*) AS in_deg
      FROM code_edges e
      JOIN code_files f ON f.id = e.target_file_id
      WHERE e.root_hash = ? AND e.target_file_id IS NOT NULL
      GROUP BY e.target_file_id
      ORDER BY in_deg DESC, f.rel_path ASC
      LIMIT 4`).all(rootHash);
  return {
    files: counts ? Number(counts.files || 0) : 0,
    symbols: counts ? Number(counts.symbols || 0) : 0,
    chunks: counts ? Number(counts.chunks || 0) : 0,
    edges: counts ? Number(counts.edges || 0) : 0,
    languages: langs.map((r) => `${r.language}:${r.cnt}`),
    hubs: hubs.map((h) => `${h.rel_path}(${h.in_deg})`)
  };
}

function _upsertTopologyMemory({
  memConn, rootPath, resolvedDbPath, agentName, memTitle, pHash, summaryContent
}: {
  memConn: Database;
  rootPath: string;
  resolvedDbPath: string;
  agentName: string;
  memTitle: string;
  pHash: string;
  summaryContent: string;
}): void {
  const existing = memConn.prepare(
    'SELECT id, content FROM persona_memories WHERE agent_name = ? AND title = ? AND project_hash = ? LIMIT 1'
  ).get(agentName, memTitle, pHash);
  if (existing && existing.content === summaryContent) return;
  if (existing) {
    memConn.prepare('DELETE FROM persona_memories WHERE id = ?').run(existing.id);
  }
  loadPersonaMemory().saveMemory({
    agentName,
    title: memTitle,
    content: summaryContent,
    memoryType: 'architecture',
    tags: 'codebase-memory,code-intel,topology',
    importance: 2,
    projectPath: rootPath,
    projectHash: pHash,
    sessionId: '',
    dbPath: resolvedDbPath
  });
}

function _closeSeparateConn(openSeparate: boolean, memConn: Database | null, conn: Database | undefined): void {
  if ((!openSeparate && conn) || !memConn || memConn === conn) return;
  try { memConn.close(); } catch (_) { /* ignore */ }
}

function syncCodebaseMemory({
  rootPath, rootHash, topology, conn, dbPath, agentName = 'genin'
}: {
  rootPath: string;
  rootHash?: string;
  topology?: TopologySummary;
  conn?: Database;
  dbPath?: string;
  agentName?: string;
}): { title: string; content: string; projectHash: string } | null {
  if (!rootPath || !topology || topology.files === 0) return null;
  const personaMemory = loadPersonaMemory();
  const connPath = conn && typeof conn.name === 'string' && conn.name && conn.name !== ':memory:' ? conn.name : null;
  const resolvedDbPath = dbPath || connPath || personaMemory.DB_PATH;
  const memTitle = `codebase:structure:${rootHash}`;
  const langList = topology.languages.length > 0 ? topology.languages.join(', ') : 'none';
  const hubList = topology.hubs.length > 0 ? topology.hubs.join(', ') : 'none';
  const summaryContent = (
    `Codebase topology for ${path.basename(rootPath)}: ` +
    `${topology.files} files, ${topology.symbols} symbols, ${topology.chunks} chunks, ${topology.edges} edges. ` +
    `Languages: ${langList}. Hub modules: ${hubList}.`
  );

  const openSeparate = Boolean(resolvedDbPath && (!connPath || resolvedDbPath !== connPath));
  const memConn = openSeparate || !conn ? personaMemory.getDb(resolvedDbPath) : conn;
  try {
    personaMemory.initMemoryTables(memConn);
    const pHash = personaMemory.computeProjectHash(rootPath);
    _upsertTopologyMemory({ memConn, rootPath, resolvedDbPath, agentName, memTitle, pHash, summaryContent });
    const profile = memConn.prepare('SELECT context_summary FROM projects WHERE project_hash = ?').get(pHash);
    if (!profile || !profile.context_summary || String(profile.context_summary).startsWith('Codebase topology for ')) {
      personaMemory.saveOrUpdateProject(rootPath, summaryContent, null, resolvedDbPath);
    }
    return { title: memTitle, content: summaryContent, projectHash: pHash };
  } catch (_) {
    return null;
  } finally {
    _closeSeparateConn(openSeparate, memConn, conn);
  }
}

function _finalizeFreshIndex(conn: Database, absRoot: string, indexResult: Record<string, unknown> | null): FreshIndexResult {
  const rootRow = store.getRoot(conn, absRoot);
  if (!rootRow) return { available: false, reason: 'root_unindexed' };
  const rootHash = String(rootRow.root_hash || '');
  const topology = _summarizeTopology(conn, rootHash);
  return {
    available: true,
    rootPath: absRoot,
    rootHash,
    status: String(rootRow.status || ''),
    indexResult,
    topology
  };
}

function ensureCodeIndexFresh(options: RetrievalOptions = {}): FreshIndexResult {
  const absRoot = _isValidRepoDir(options.rootPath);
  if (!absRoot) return { available: false, reason: 'invalid_project_path' };
  const conn = options.conn || store.openConnection();
  const existing = store.getRoot(conn, absRoot);
  let indexResult: Record<string, unknown> | null = null;
  if (options.sync !== false || !existing) {
    indexResult = indexer.indexRepository({
      rootPath: absRoot,
      conn,
      maxFiles: Math.min(Number(options.maxFiles) || DEFAULT_SYNC_MAX_FILES, DEFAULT_SYNC_MAX_FILES),
      timeoutMs: options.timeoutMs || 15000
    });
  }
  return _finalizeFreshIndex(conn, absRoot, indexResult);
}

async function ensureCodeIndexFreshAsync(options: RetrievalOptions = {}): Promise<FreshIndexResult> {
  const absRoot = _isValidRepoDir(options.rootPath);
  if (!absRoot) return { available: false, reason: 'invalid_project_path' };
  const conn = options.conn || store.openConnection();
  const existing = store.getRoot(conn, absRoot);
  let indexResult: Record<string, unknown> | null = null;
  if (options.sync !== false || !existing) {
    indexResult = await indexer.indexRepositoryAsync({
      rootPath: absRoot,
      conn,
      embed: options.embed,
      maxFiles: Math.min(Number(options.maxFiles) || DEFAULT_SYNC_MAX_FILES, DEFAULT_SYNC_MAX_FILES),
      timeoutMs: options.timeoutMs || 15000
    });
  }
  return _finalizeFreshIndex(conn, absRoot, indexResult);
}

function _queryMatchingSymbols(conn: Database, absRoot: string, queryText: unknown, hits: HitLike[]): {
  symbols: SymbolLike[];
  impact: ImpactLike | null;
} {
  const candidates = _extractCandidateSymbols(queryText);
  if (candidates.length === 0 && hits.length > 0 && hits[0].symbolName) {
    candidates.push(String(hits[0].symbolName));
  }
  const symbols: SymbolLike[] = [];
  const seen = new Set<string>();
  for (const name of candidates.slice(0, 3)) {
    const found = queryEngine.findSymbol({ name, rootPath: absRoot, conn, limit: 3 });
    const foundSyms = Array.isArray(found.symbols) ? (found.symbols as SymbolLike[]) : [];
    for (const s of foundSyms) {
      const k = `${s.relPath}:${s.name}:${s.startLine}`;
      if (!seen.has(k)) {
        seen.add(k);
        symbols.push(s);
      }
      if (symbols.length >= 4) break;
    }
    if (symbols.length >= 4) break;
  }
  let impact: ImpactLike | null = null;
  if (symbols.length > 0) {
    const primary = symbols[0];
    const imp = queryEngine.impact({ name: primary.name, rootPath: absRoot, conn, maxDepth: 2, maxNodes: 6 });
    const nodes = Array.isArray(imp.nodes) ? (imp.nodes as NonNullable<ImpactLike['nodes']>) : [];
    if (!imp.error && nodes.length > 0) {
      impact = { target: primary.name, nodes: nodes.slice(0, 6) };
    }
  }
  return { symbols, impact };
}

function _loadPersistedMemories(absRoot: string, queryText: string, sessionId?: string, dbPath?: string): Array<Record<string, unknown>> {
  try {
    const personaMemory = loadPersonaMemory();
    const qMems = personaMemory.queryMemories({
      query: queryText || 'codebase architecture',
      projectPath: absRoot,
      sessionId,
      allSessions: false,
      limit: 3,
      excludeDomains: ['shared_task'],
      dbPath: dbPath || personaMemory.DB_PATH
    });
    if (Array.isArray(qMems) && qMems.length > 0) return qMems as Array<Record<string, unknown>>;
    const listed = personaMemory.listMemories({
      projectPath: absRoot,
      sessionId,
      allSessions: false,
      limit: 3,
      excludeDomains: ['shared_task'],
      dbPath: dbPath || personaMemory.DB_PATH
    });
    return Array.isArray(listed) ? (listed as Array<Record<string, unknown>>) : [];
  } catch (_) {
    return [];
  }
}

function _truncateTextStrict(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const { slicePreservingHeadMiddleTail } = loadKernel();
  return slicePreservingHeadMiddleTail(text, maxChars, { markerLabel: 'bounded' });
}

function _formatUnifiedContext({
  fresh, hits, symbols, impact, lspEnrich, memories, maxChars
}: {
  fresh: FreshIndexResult;
  hits: HitLike[];
  symbols: SymbolLike[];
  impact: ImpactLike | null;
  lspEnrich: Record<string, unknown> | null;
  memories: Array<Record<string, unknown>>;
  maxChars: number;
}): { text: string; budgetUsed: number; maxChars: number } {
  const cap = Math.max(120, Number(maxChars) || DEFAULT_MAX_CHARS);
  const topo = fresh.topology || { files: 0, symbols: 0, edges: 0, languages: [] };
  const lines: string[] = [];
  lines.push(
    `### Unified Codebase Retrieval (${fresh.status}: ${topo.files} files, ${topo.symbols} symbols, ${topo.edges} edges)`
  );
  if (topo.languages && topo.languages.length > 0) {
    lines.push(`- Languages: ${topo.languages.join(', ')}`);
  }
  if (hits && hits.length > 0) {
    lines.push('- Top Code Hits:');
    for (const h of hits.slice(0, 4)) {
      const snip = String(h.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 90);
      const sym = h.symbolName ? ` (${h.symbolName})` : '';
      lines.push(`  - \`${h.relPath}:${h.startLine}-${h.endLine}\`${sym}: ${snip}`);
    }
  }
  if (symbols && symbols.length > 0) {
    const symStr = symbols.slice(0, 3).map((s) => `\`${s.name}\`@${s.relPath}:${s.startLine}`).join(', ');
    lines.push(`- Symbols: ${symStr}`);
  }
  if (impact && impact.nodes && impact.nodes.length > 0) {
    const deps = impact.nodes.slice(0, 4).map((n) => `\`${n.relPath}:${n.line}\`(${n.kind})`).join(', ');
    lines.push(`- Impact (\`${impact.target}\`): ${deps}`);
  }
  if (lspEnrich && lspEnrich.lsp_available) {
    const refCount = Array.isArray(lspEnrich.references) ? lspEnrich.references.length : 0;
    const hover = lspEnrich.hover ? ` | ${String(lspEnrich.hover).replace(/\s+/g, ' ').slice(0, 80)}` : '';
    lines.push(`- LSP (${lspEnrich.server}): ${refCount} refs${hover}`);
  }
  if (memories && memories.length > 0) {
    const safeMems = memories.filter((m) => String(m.verification_status || 'confirmed').toLowerCase() !== 'disputed');
    if (safeMems.length > 0) {
      const { slicePreservingHeadMiddleTail } = loadKernel();
      lines.push('- Persisted Memory:');
      for (const m of safeMems.slice(0, 2)) {
        const rawC = String(m.content || '').replace(/\s+/g, ' ').trim();
        const c = rawC.length > 140 ? slicePreservingHeadMiddleTail(rawC, 140, { markerLabel: 'trimmed' }) : rawC;
        const verif = String(m.verification_status || 'confirmed').toLowerCase();
        const badge = verif === 'inferred' ? ' [INFERRED]' : (verif === 'unverified' ? ' [UNVERIFIED]' : '');
        lines.push(`  - [${m.memory_type || 'memory'}${badge}] ${c}`);
      }
    }
  }
  const text = _truncateTextStrict(`${lines.join('\n')}\n`, cap);
  return { text, budgetUsed: text.length, maxChars: cap };
}

function _fallbackTerms(rawQuery: unknown, effQuery: string): string[] {
  const candidates = _extractCandidateSymbols(rawQuery);
  return [...new Set([...candidates, ...effQuery.split(/\s+/).filter((t) => t.length >= 2)])].slice(0, 6);
}

function _mergeUniqueHits(merged: HitLike[], seen: Set<string>, hits: HitLike[] | undefined, limit: number): boolean {
  for (const hit of hits || []) {
    const key = `${hit.relPath}:${hit.startLine}:${hit.endLine}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(hit);
    if (merged.length >= limit) return true;
  }
  return false;
}

interface FallbackSearchAccumulator {
  merged: HitLike[];
  seen: Set<string>;
  degraded: boolean;
  semanticApplied: boolean;
  reranked: boolean;
  statuses: Array<string | null | undefined>;
}

function _createFallbackAccumulator(primary: Record<string, unknown> | null | undefined): FallbackSearchAccumulator {
  return {
    merged: [],
    seen: new Set<string>(),
    degraded: Boolean(primary && primary.degraded),
    semanticApplied: Boolean(primary && primary.semantic_applied),
    reranked: Boolean(primary && primary.reranked),
    statuses: [primary && typeof primary.semantic_status === 'string' ? primary.semantic_status : null]
  };
}

function _absorbFallbackResult(acc: FallbackSearchAccumulator, res: Record<string, unknown> | null | undefined, limit: number): boolean {
  if (res && res.degraded) acc.degraded = true;
  if (res && res.semantic_applied) acc.semanticApplied = true;
  if (res && res.reranked) acc.reranked = true;
  if (res && typeof res.semantic_status === 'string') acc.statuses.push(res.semantic_status);
  const resHits = res && Array.isArray(res.hits) ? (res.hits as HitLike[]) : undefined;
  return _mergeUniqueHits(acc.merged, acc.seen, resHits, limit);
}

function _finalizeFallbackResult(effQuery: string, acc: FallbackSearchAccumulator): Record<string, unknown> {
  return {
    query: effQuery,
    hits: acc.merged,
    total: acc.merged.length,
    degraded: acc.degraded,
    semantic_status: provenance.mergeSemanticStatuses(acc.statuses),
    semantic_applied: acc.semanticApplied,
    reranked: acc.reranked
  };
}

function _searchSyncWithFallback(conn: Database, absRoot: string, rawQuery: unknown, effQuery: string, limit: number): Record<string, unknown> {
  if (!effQuery) return { hits: [], total: 0, degraded: false, semantic_status: 'disabled', semantic_applied: false, reranked: false };
  const primary = queryEngine.search({ rootPath: absRoot, query: effQuery, conn, limit });
  if (primary && Array.isArray(primary.hits) && primary.hits.length > 0) return primary;

  const acc = _createFallbackAccumulator(primary);
  for (const term of _fallbackTerms(rawQuery, effQuery)) {
    const res = queryEngine.search({ rootPath: absRoot, query: term, conn, limit });
    if (_absorbFallbackResult(acc, res, limit)) break;
  }
  acc.semanticApplied = false;
  acc.reranked = false;
  return _finalizeFallbackResult(effQuery, acc);
}

async function _searchAsyncWithFallback(conn: Database, absRoot: string, rawQuery: unknown, effQuery: string, limit: number): Promise<Record<string, unknown>> {
  if (!effQuery) return { hits: [], total: 0, degraded: false, semantic_status: 'disabled', semantic_applied: false, reranked: false };
  const primary = await queryEngine.searchAsync({ rootPath: absRoot, query: effQuery, conn, limit });
  if (primary && Array.isArray(primary.hits) && primary.hits.length > 0) return primary;

  const acc = _createFallbackAccumulator(primary);
  for (const term of _fallbackTerms(rawQuery, effQuery)) {
    const res = await queryEngine.searchAsync({ rootPath: absRoot, query: term, conn, limit });
    if (_absorbFallbackResult(acc, res, limit)) break;
  }
  return _finalizeFallbackResult(effQuery, acc);
}

function _prepareRetrievalPostIndex(conn: Database, absRoot: string, fresh: FreshIndexResult, options: RetrievalOptions): {
  errorResult?: Record<string, unknown>;
  persistedArch?: { title: string; content: string; projectHash: string } | null;
  effQuery?: string;
} {
  if (!fresh.available) {
    return { errorResult: { available: false, reason: fresh.reason, text: '' } };
  }
  const persistedArch = syncCodebaseMemory({
    rootPath: absRoot,
    rootHash: fresh.rootHash,
    topology: fresh.topology,
    conn,
    dbPath: options.dbPath,
    agentName: options.agentName || 'genin'
  });
  return {
    persistedArch,
    effQuery: _buildRetrievalQuery(options.query)
  };
}

function _buildUnifiedContextResult({
  absRoot, fresh, persistedArch, searchRes, symbols, impact, lspEnrich = null, memories, maxChars, extraFields = {}
}: {
  absRoot: string;
  fresh: FreshIndexResult;
  persistedArch?: { title: string } | null;
  searchRes: Record<string, unknown>;
  symbols: SymbolLike[];
  impact: ImpactLike | null;
  lspEnrich?: Record<string, unknown> | null;
  memories: Array<Record<string, unknown>>;
  maxChars?: number;
  extraFields?: Record<string, unknown>;
}): Record<string, unknown> {
  const hits = Array.isArray(searchRes.hits) ? (searchRes.hits as HitLike[]) : [];
  const formatted = _formatUnifiedContext({
    fresh,
    hits,
    symbols,
    impact,
    lspEnrich,
    memories,
    maxChars: maxChars || DEFAULT_MAX_CHARS
  });

  return {
    available: true,
    rootPath: absRoot,
    rootHash: fresh.rootHash,
    status: fresh.status,
    topology: fresh.topology,
    persistedMemoryId: persistedArch ? persistedArch.title : null,
    hits,
    symbols,
    impact,
    ...extraFields,
    memories,
    budgetUsed: formatted.budgetUsed,
    maxChars: formatted.maxChars,
    text: formatted.text
  };
}

function retrieveUnifiedContextSync(options: RetrievalOptions = {}): Record<string, unknown> {
  const absRoot = _isValidRepoDir(options.projectPath || options.rootPath);
  if (!absRoot) return { available: false, reason: 'invalid_project_path', text: '' };
  const conn = options.conn || store.openConnection();
  try {
    const fresh = ensureCodeIndexFresh({
      rootPath: absRoot,
      conn,
      sync: options.sync,
      maxFiles: options.maxFiles
    });
    const prep = _prepareRetrievalPostIndex(conn, absRoot, fresh, options);
    if (prep.errorResult) return prep.errorResult;

    const effQuery = prep.effQuery || '';
    const searchRes = _searchSyncWithFallback(
      conn,
      absRoot,
      options.query,
      effQuery,
      options.maxHits || DEFAULT_MAX_HITS
    );
    const hits = Array.isArray(searchRes.hits) ? (searchRes.hits as HitLike[]) : [];
    const { symbols, impact } = _queryMatchingSymbols(conn, absRoot, options.query, hits);
    const memories = _loadPersistedMemories(absRoot, effQuery, options.sessionId, options.dbPath);

    return _buildUnifiedContextResult({
      absRoot,
      fresh,
      persistedArch: prep.persistedArch,
      searchRes,
      symbols,
      impact,
      memories,
      maxChars: options.maxChars,
      extraFields: {
        mode: 'sync',
        semantic_status: searchRes.semantic_status || 'disabled',
        semantic_applied: Boolean(searchRes.semantic_applied),
        reranked: Boolean(searchRes.reranked),
        degraded: Boolean(searchRes.degraded),
        lspStatus: lspManager.getStatusSnapshot()
      }
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { available: false, reason: msg || 'retrieval_failed', text: '' };
  }
}

// LSP enrichment, degrading visibly: `lsp_degraded` separates a dead server from an
// unremarkable result.
async function _enrichSymbolsWithLsp(
  absRoot: string,
  symbols: SymbolLike[],
  options: RetrievalOptions
): Promise<{ lspEnrich: Record<string, unknown> | null; lspDegraded: Record<string, unknown> | null }> {
  if (options.lsp === false || symbols.length === 0) return { lspEnrich: null, lspDegraded: null };
  const lspOpts = {
    rootPath: absRoot,
    symbols: symbols.map((s) => ({
      relPath: s.relPath !== undefined ? String(s.relPath) : undefined,
      startLine: s.startLine !== undefined ? Number(s.startLine) : undefined,
      name: s.name !== undefined ? String(s.name) : undefined
    })),
    name: symbols[0].name !== undefined ? String(symbols[0].name) : undefined,
    timeoutMs: options.lspTimeoutMs,
    commandOverride: options.lspCommandOverride
  };
  try {
    const res = await lspManager.enrichSymbol(lspOpts);
    return { lspEnrich: res as Record<string, unknown>, lspDegraded: null };
  } catch (err) {
    loadKernel().swallow(err, 'genin_retrieval#lspEnrich');
    const msg = err && typeof err === 'object' && 'message' in err ? String((err as { message: unknown }).message) : String(err);
    return { lspEnrich: null, lspDegraded: { reason: 'lsp_enrichment_failed', message: msg } };
  }
}

// The body lives in its own function so the index/search/enrich steps read at one nesting
// level; `retrieveUnifiedContextAsync` only owns the connection and the error boundary.
async function _runAsyncRetrieval(absRoot: string, conn: Database, options: RetrievalOptions): Promise<Record<string, unknown>> {
  const fresh = await ensureCodeIndexFreshAsync({
    rootPath: absRoot, conn, sync: options.sync, embed: options.embed, maxFiles: options.maxFiles
  });
  const prep = _prepareRetrievalPostIndex(conn, absRoot, fresh, options);
  if (prep.errorResult) return prep.errorResult;
  const effQuery = prep.effQuery || '';
  const searchRes = await _searchAsyncWithFallback(
    conn, absRoot, options.query, effQuery, options.maxHits || DEFAULT_MAX_HITS
  );
  const hits = Array.isArray(searchRes.hits) ? (searchRes.hits as HitLike[]) : [];
  const { symbols, impact } = _queryMatchingSymbols(conn, absRoot, options.query, hits);
  const { lspEnrich, lspDegraded } = await _enrichSymbolsWithLsp(absRoot, symbols, options);
  const memories = _loadPersistedMemories(absRoot, effQuery, options.sessionId, options.dbPath);
  return _buildUnifiedContextResult({
    absRoot, fresh, persistedArch: prep.persistedArch, searchRes, symbols, impact, lspEnrich, memories,
    maxChars: options.maxChars,
    extraFields: {
      mode: 'async',
      semantic_status: searchRes.semantic_status || 'disabled',
      semantic_applied: Boolean(searchRes.semantic_applied),
      reranked: Boolean(searchRes.reranked),
      lsp: lspEnrich,
      lsp_degraded: lspDegraded,
      degraded: Boolean(searchRes.degraded) || Boolean(lspDegraded)
    }
  });
}

async function retrieveUnifiedContextAsync(options: RetrievalOptions = {}): Promise<Record<string, unknown>> {
  const absRoot = _isValidRepoDir(options.projectPath || options.rootPath);
  if (!absRoot) return { available: false, reason: 'invalid_project_path', text: '' };
  const conn = options.conn || store.openConnection();
  try {
    return await _runAsyncRetrieval(absRoot, conn, options);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { available: false, reason: msg || 'retrieval_failed', text: '' };
  }
}

export {
  DEFAULT_MAX_CHARS,
  ensureCodeIndexFresh,
  ensureCodeIndexFreshAsync,
  syncCodebaseMemory,
  retrieveUnifiedContextSync,
  retrieveUnifiedContextAsync,
  _extractCandidateSymbols
};
