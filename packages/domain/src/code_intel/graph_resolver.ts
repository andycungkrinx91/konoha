'use strict';

/**
 * Cross-file symbol & module dependency resolver.
 *
 * Resolves relative imports, `tsconfig.json` / `jsconfig.json` path aliases,
 * `package.json` local exports, Python dotted/relative imports, Go/Rust/C/C++
 * module paths, and `extends`/`implements` heritage targets into `code_edges`.
 */

import fs = require('fs');
import path = require('path');
import capabilities = require('./capabilities');
import provenance = require('./provenance');
import type { SqliteDatabase as Database } from '@konoha/kernel';

type Statement = ReturnType<Database['prepare']>;

interface AliasEntry {
  pattern: string;
  targets: string[];
}

interface AliasConfig {
  baseUrl: string;
  aliases: AliasEntry[];
}

interface ModuleHit {
  fileId: number;
  confidence: number;
}

interface SymbolRow {
  id: number;
  file_id: number;
  name: string;
  kind: string;
  start_line: number;
}

interface FileSummaryRow {
  id: number;
  rel_path: string;
  language: string;
  metrics_json: string;
}

interface EdgeRow {
  id: number;
  source_file_id: number;
  target_file_id: number | null;
  target_symbol_id: number | null;
  edge_kind: string;
  specifier: string;
}

interface ResolveContext {
  fileById: Map<number, FileSummaryRow>;
  fileByRel: Map<string, number>;
  aliasConfig: AliasConfig;
  symbolLookup: Map<string, SymbolRow[]>;
  importedByFile: Map<number, number[]>;
  updateEdge: Statement;
}

function _stripJsonComments(raw: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      escaped = !escaped && ch === '\\';
      if (!escaped && ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < raw.length && raw[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

function _safeReadJson(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch (_) {
      return JSON.parse(_stripJsonComments(raw)) as Record<string, unknown>;
    }
  } catch (_) {
    return null;
  }
}

function _collectTsAliases(opts: Record<string, unknown>, aliases: AliasEntry[]): void {
  if (!opts.paths || typeof opts.paths !== 'object') return;
  for (const [pattern, targets] of Object.entries(opts.paths as Record<string, unknown>)) {
    if (Array.isArray(targets) && targets.length > 0) {
      aliases.push({ pattern, targets: targets.map((t) => String(t)) });
    }
  }
}

function loadProjectAliases(rootPath: string): AliasConfig {
  const aliases: AliasEntry[] = [];
  let baseUrl = '';
  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    const cfg = _safeReadJson(path.join(rootPath, name));
    const opts = cfg && typeof cfg.compilerOptions === 'object' && cfg.compilerOptions !== null
      ? (cfg.compilerOptions as Record<string, unknown>)
      : null;
    if (!opts) continue;
    if (typeof opts.baseUrl === 'string' && opts.baseUrl && !baseUrl) {
      baseUrl = opts.baseUrl.replace(/^\.\//, '').replace(/\/+$/, '');
    }
    _collectTsAliases(opts, aliases);
  }

  const pkg = _safeReadJson(path.join(rootPath, 'package.json'));
  const localExports: AliasEntry[] = [];
  if (pkg && pkg.imports && typeof pkg.imports === 'object') {
    for (const [key, val] of Object.entries(pkg.imports as Record<string, unknown>)) {
      if (typeof val === 'string') localExports.push({ pattern: key, targets: [val] });
    }
  }
  return { baseUrl, aliases: [...aliases, ...localExports] };
}

function _tryCandidatePath(baseRel: string, fileByRel: Map<string, number>): ModuleHit | null {
  const clean = path.posix.normalize(baseRel).replace(/^\/+/, '');
  const exact = fileByRel.get(clean);
  if (exact !== undefined) return { fileId: exact, confidence: 1.0 };
  for (const ext of capabilities.RESOLVE_EXTENSIONS) {
    const extId = fileByRel.get(`${clean}${ext}`);
    if (extId !== undefined) return { fileId: extId, confidence: 0.95 };
  }
  for (const idxFile of ['index.ts', 'index.tsx', 'index.js', 'index.mjs', 'index.cjs', '__init__.py', 'mod.rs']) {
    const idxId = fileByRel.get(`${clean}/${idxFile}`);
    if (idxId !== undefined) return { fileId: idxId, confidence: 0.9 };
  }
  return null;
}

function _resolveWildcardAlias(entry: AliasEntry, specifier: string, baseUrl: string, fileByRel: Map<string, number>): ModuleHit | null {
  const starIdx = entry.pattern.indexOf('*');
  const prefix = entry.pattern.slice(0, starIdx);
  const suffix = entry.pattern.slice(starIdx + 1);
  if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) return null;
  const wildcard = specifier.slice(prefix.length, specifier.length - suffix.length);
  for (const t of entry.targets) {
    const replaced = t.replace('*', wildcard).replace(/^\.\//, '');
    const candidate = baseUrl ? `${baseUrl}/${replaced}` : replaced;
    const hit = _tryCandidatePath(candidate, fileByRel) || _tryCandidatePath(replaced, fileByRel);
    if (hit) return { ...hit, confidence: 0.9 };
  }
  return null;
}

function _resolveAliasCandidates(specifier: string, aliasConfig: AliasConfig, fileByRel: Map<string, number>): ModuleHit | null {
  for (const entry of aliasConfig.aliases) {
    if (entry.pattern.includes('*')) {
      const hit = _resolveWildcardAlias(entry, specifier, aliasConfig.baseUrl, fileByRel);
      if (hit) return hit;
    } else if (specifier === entry.pattern) {
      for (const t of entry.targets) {
        const hit = _tryCandidatePath(t.replace(/^\.\//, ''), fileByRel);
        if (hit) return { ...hit, confidence: 0.9 };
      }
    }
  }
  if (aliasConfig.baseUrl && !specifier.startsWith('.')) {
    const hit = _tryCandidatePath(`${aliasConfig.baseUrl}/${specifier}`, fileByRel);
    if (hit) return { ...hit, confidence: 0.85 };
  }
  return null;
}

function _resolvePythonImport(sourceRel: string, specifier: string, fileByRel: Map<string, number>): ModuleHit | null {
  if (specifier.startsWith('.')) {
    let curDir = path.posix.dirname(sourceRel);
    let dots = 0;
    while (dots < specifier.length && specifier[dots] === '.') dots++;
    for (let i = 1; i < dots; i++) curDir = path.posix.dirname(curDir);
    const tail = specifier.slice(dots).replace(/\./g, '/');
    const relTarget = tail ? path.posix.join(curDir, tail) : curDir;
    return _tryCandidatePath(relTarget, fileByRel);
  }
  return _tryCandidatePath(specifier.replace(/\./g, '/'), fileByRel);
}

function _resolveRustImport(sourceRel: string, specifier: string, fileByRel: Map<string, number>): ModuleHit | null {
  const dir = path.posix.dirname(sourceRel);
  const parts = specifier.replace(/::\{[^}]*\}$/, '').split('::').filter(Boolean);
  if (parts.length === 0) return null;
  if (parts[0] === 'crate') {
    const rest = parts.slice(1).join('/');
    return _tryCandidatePath(`src/${rest}`, fileByRel) || _tryCandidatePath(rest, fileByRel);
  }
  if (parts[0] === 'self' || parts.length === 1) {
    const rest = parts[0] === 'self' ? parts.slice(1).join('/') : parts[0];
    return _tryCandidatePath(path.posix.join(dir, rest), fileByRel);
  }
  return _tryCandidatePath(parts.join('/'), fileByRel);
}

function _resolveGoImport(spec: string, fileByRel: Map<string, number>): ModuleHit | null {
  if (!spec.includes('/')) return null;
  const segs = spec.split('/');
  for (let start = 1; start < segs.length; start++) {
    const sub = segs.slice(start).join('/');
    for (const [rel, fileId] of fileByRel.entries()) {
      if (rel === `${sub}.go` || rel.startsWith(`${sub}/`)) {
        return { fileId, confidence: 0.75 };
      }
    }
  }
  return null;
}

function resolveModuleSpecifier(
  sourceRel: string,
  language: string,
  specifier: string,
  fileByRel: Map<string, number>,
  aliasConfig: AliasConfig
): ModuleHit | null {
  if (!specifier) return null;
  const spec = specifier.trim();
  const dir = path.posix.dirname(sourceRel);

  if (spec.startsWith('./') || spec.startsWith('../') || spec === '.' || spec === '..') {
    return _tryCandidatePath(path.posix.join(dir === '.' ? '' : dir, spec), fileByRel);
  }
  if (language === 'python') return _resolvePythonImport(sourceRel, spec, fileByRel);
  if (language === 'rust') return _resolveRustImport(sourceRel, spec, fileByRel);
  if (language === 'c' || language === 'cpp') {
    return (
      _tryCandidatePath(path.posix.join(dir === '.' ? '' : dir, spec), fileByRel)
      || _tryCandidatePath(`include/${spec}`, fileByRel)
      || _tryCandidatePath(spec, fileByRel)
    );
  }

  const aliasHit = _resolveAliasCandidates(spec, aliasConfig, fileByRel);
  if (aliasHit) return aliasHit;
  if (language === 'go') return _resolveGoImport(spec, fileByRel);
  return null;
}

function _buildSymbolLookup(conn: Database, rootHash: string): Map<string, SymbolRow[]> {
  const byName = new Map<string, SymbolRow[]>();
  const rows = conn.prepare('SELECT id, file_id, name, kind, start_line FROM code_symbols WHERE root_hash = ?').all(rootHash);
  for (const r of rows) {
    const sym: SymbolRow = {
      id: Number(r.id),
      file_id: Number(r.file_id),
      name: String(r.name || ''),
      kind: String(r.kind || ''),
      start_line: Number(r.start_line || 0)
    };
    const list = byName.get(sym.name) || [];
    list.push(sym);
    byName.set(sym.name, list);
  }
  return byName;
}

function _resolveTargetSymbol(
  targetName: string,
  importedFileIds: number[],
  byName: Map<string, SymbolRow[]>
): { fileId: number; symbolId: number; confidence: number } | null {
  const candidates = byName.get(targetName);
  if (!candidates || candidates.length === 0) return null;
  if (importedFileIds.length > 0) {
    const preferred = candidates.find((c) => importedFileIds.includes(c.file_id));
    if (preferred) return { fileId: preferred.file_id, symbolId: preferred.id, confidence: 0.95 };
  }
  if (candidates.length === 1) {
    return { fileId: candidates[0].file_id, symbolId: candidates[0].id, confidence: 0.8 };
  }
  return { fileId: candidates[0].file_id, symbolId: candidates[0].id, confidence: 0.6 };
}

function _applyResolvedEdge(edge: EdgeRow, ctx: ResolveContext): number {
  const srcFile = ctx.fileById.get(edge.source_file_id);
  if (!srcFile) return 0;
  const parsedMetrics = provenance.parseMetricsJson(srcFile.metrics_json);
  const srcEngine = typeof parsedMetrics.engine === 'string' && parsedMetrics.engine ? parsedMetrics.engine : 'lexer';

  if (edge.edge_kind === 'imports' || edge.edge_kind === 'reexports') {
    const hit = resolveModuleSpecifier(srcFile.rel_path, srcFile.language, edge.specifier, ctx.fileByRel, ctx.aliasConfig);
    if (!hit || hit.fileId === edge.source_file_id) {
      const unresolved = provenance.resolveEdgeProvenance(srcEngine, false, 0.4);
      ctx.updateEdge.run(null, null, unresolved.confidence, unresolved.provenance, edge.id);
      return 0;
    }
    const prov = provenance.resolveEdgeProvenance(srcEngine, true, hit.confidence);
    ctx.updateEdge.run(hit.fileId, edge.target_symbol_id || null, prov.confidence, prov.provenance, edge.id);
    const list = ctx.importedByFile.get(edge.source_file_id) || [];
    list.push(hit.fileId);
    ctx.importedByFile.set(edge.source_file_id, list);
    return 1;
  }

  if (edge.edge_kind === 'extends' || edge.edge_kind === 'implements') {
    const preferredFiles = ctx.importedByFile.get(edge.source_file_id) || [];
    const hit = _resolveTargetSymbol(edge.specifier, preferredFiles, ctx.symbolLookup);
    if (!hit) {
      const unresolved = provenance.resolveEdgeProvenance(srcEngine, false, 0.35);
      ctx.updateEdge.run(null, null, unresolved.confidence, unresolved.provenance, edge.id);
      return 0;
    }
    const prov = provenance.resolveEdgeProvenance(srcEngine, true, hit.confidence);
    ctx.updateEdge.run(hit.fileId, hit.symbolId, prov.confidence, prov.provenance, edge.id);
    return 1;
  }
  return 0;
}

function _resolveCrossFileRefs(conn: Database, rootHash: string, ctx: ResolveContext): void {
  const refs = conn.prepare(
    'SELECT id, file_id, target_name, provenance, confidence FROM code_refs WHERE root_hash = ? AND target_symbol_id IS NULL'
  ).all(rootHash);
  const updateRef = conn.prepare('UPDATE code_refs SET target_symbol_id = ?, provenance = ?, confidence = ? WHERE id = ?');
  for (const ref of refs) {
    const fileId = Number(ref.file_id);
    const srcFile = ctx.fileById.get(fileId);
    const srcEngine = srcFile ? String(provenance.parseMetricsJson(srcFile.metrics_json).engine || 'lexer') : 'lexer';
    const preferredFiles = ctx.importedByFile.get(fileId) || [];
    const hit = _resolveTargetSymbol(String(ref.target_name || ''), preferredFiles, ctx.symbolLookup);
    if (!hit) {
      const prov = provenance.resolveRefProvenance(srcEngine, null, 0.35);
      if (String(ref.provenance || '') !== prov.provenance || Number(ref.confidence) !== prov.confidence) {
        updateRef.run(null, prov.provenance, prov.confidence, Number(ref.id));
      }
      continue;
    }
    const prov = provenance.resolveRefProvenance(srcEngine, hit.symbolId, hit.confidence);
    updateRef.run(hit.symbolId, prov.provenance, prov.confidence, Number(ref.id));
  }
}

function _toEdgeRow(row: Record<string, unknown>): EdgeRow {
  return {
    id: Number(row.id),
    source_file_id: Number(row.source_file_id),
    target_file_id: row.target_file_id === null || row.target_file_id === undefined ? null : Number(row.target_file_id),
    target_symbol_id: row.target_symbol_id === null || row.target_symbol_id === undefined ? null : Number(row.target_symbol_id),
    edge_kind: String(row.edge_kind || ''),
    specifier: String(row.specifier || '')
  };
}

/**
 * Resolves preliminary edges (`target_file_id IS NULL` or in `updatedFileIds`)
 * across all files indexed under `rootHash`.
 */
function resolveEdgesForRoot(
  conn: Database,
  rootHash: string,
  rootPath: string,
  updatedFileIds: number[] | null = null
): number {
  const rawFileRows = conn.prepare('SELECT id, rel_path, language, metrics_json FROM code_files WHERE root_hash = ?').all(rootHash);
  if (rawFileRows.length === 0) return 0;

  const fileById = new Map<number, FileSummaryRow>();
  const fileByRel = new Map<string, number>();
  for (const r of rawFileRows) {
    const fileRow: FileSummaryRow = {
      id: Number(r.id),
      rel_path: String(r.rel_path || ''),
      language: String(r.language || ''),
      metrics_json: String(r.metrics_json || '{}')
    };
    fileById.set(fileRow.id, fileRow);
    fileByRel.set(fileRow.rel_path, fileRow.id);
  }

  const aliasConfig = loadProjectAliases(rootPath);
  const symbolLookup = _buildSymbolLookup(conn, rootHash);
  const rawEdges = updatedFileIds && updatedFileIds.length > 0
    ? conn.prepare(
        `SELECT * FROM code_edges WHERE root_hash = ? AND (target_file_id IS NULL OR source_file_id IN (${updatedFileIds.map(() => '?').join(',')}))`
      ).all(rootHash, ...updatedFileIds)
    : conn.prepare('SELECT * FROM code_edges WHERE root_hash = ?').all(rootHash);
  const edges = rawEdges.map(_toEdgeRow);

  const importedByFile = new Map<number, number[]>();
  for (const e of edges) {
    if ((e.edge_kind === 'imports' || e.edge_kind === 'reexports') && e.target_file_id) {
      const list = importedByFile.get(e.source_file_id) || [];
      list.push(e.target_file_id);
      importedByFile.set(e.source_file_id, list);
    }
  }

  const updateEdge = conn.prepare('UPDATE code_edges SET target_file_id = ?, target_symbol_id = ?, confidence = ?, provenance = ? WHERE id = ?');
  const ctx: ResolveContext = { fileById, fileByRel, aliasConfig, symbolLookup, importedByFile, updateEdge };
  let resolvedCount = 0;

  conn.transaction(() => {
    for (const edge of edges) resolvedCount += _applyResolvedEdge(edge, ctx);
    _resolveCrossFileRefs(conn, rootHash, ctx);
  })();
  return resolvedCount;
}

export {
  loadProjectAliases,
  resolveModuleSpecifier,
  resolveEdgesForRoot
};
