'use strict';

/**
 * Reverse-reachability impact traversal across indexed code references and edges.
 */

import store = require('./store');
import { resolveRoot, describeMissingRoot } from './search_setup';
import provenance = require('./provenance');
import { IMPACT_MAX_DEPTH, IMPACT_MAX_NODES } from './config';
import type { SqliteDatabase as Database } from '@konoha/kernel';

type SqlRow = Record<string, unknown>;
type Stmt = ReturnType<Database['prepare']>;

export interface ImpactNode {
  relPath: string;
  rootHash: string;
  rootPath: string;
  line: number;
  kind: unknown;
  depth: number;
  target: string;
  enclosing: string | null;
  provenance: string;
  confidence: number;
  resolved: boolean;
  contentHash: string;
}

interface FrontierTarget {
  name: string;
  rootHash: string;
  rootPath: string;
}

interface ImpactContext {
  refsStmt: Stmt;
  edgeStmt: Stmt;
  enclosingStmt: Stmt;
  nodes: ImpactNode[];
  seenSites: Set<string>;
  visited: Set<string>;
  maxNodes: number;
}

function _pushImpactNode(node: ImpactNode, ctx: ImpactContext): boolean {
  if (ctx.nodes.length >= ctx.maxNodes) return false;
  const siteKey = `${node.rootHash}\0${node.relPath}\0${node.line}`;
  if (ctx.seenSites.has(siteKey)) return false;
  ctx.seenSites.add(siteKey);
  ctx.nodes.push(node);
  return true;
}

function _recordRef(row: SqlRow, depth: number, target: FrontierTarget, ctx: ImpactContext): string | null {
  const owner = ctx.enclosingStmt.get(row.file_id, row.line, row.line);
  const resolved = Boolean(row.target_symbol_id);
  const fileProv = provenance.buildHitProvenance(row);
  _pushImpactNode({
    relPath: String(row.rel_path || ''),
    rootHash: target.rootHash,
    rootPath: target.rootPath,
    line: Number(row.line || 0),
    kind: row.kind,
    depth,
    target: target.name,
    enclosing: owner ? `${owner.kind} ${owner.name}` : null,
    provenance: String(row.provenance || (resolved ? fileProv.provenance : 'unresolved')),
    confidence: Number.isFinite(Number(row.confidence)) ? Number(row.confidence) : (resolved ? fileProv.confidence : 0.35),
    resolved,
    contentHash: fileProv.contentHash
  }, ctx);
  return owner && owner.name ? String(owner.name) : null;
}

function _expandEdgesForTarget(target: FrontierTarget, depth: number, ctx: ImpactContext, next: FrontierTarget[]): void {
  if (!ctx.edgeStmt) return;
  const edgeRows = ctx.edgeStmt.all(target.name, target.rootHash);
  for (const erow of edgeRows) {
    if (ctx.nodes.length >= ctx.maxNodes) return;
    const ownerName = String(erow.source_sym_name || '');
    const line = Number(erow.source_sym_line || 1);
    const resolved = Boolean(erow.target_symbol_id || erow.target_file_id);
    const conf = Number.isFinite(Number(erow.confidence)) ? Number(erow.confidence) : 0.5;
    _pushImpactNode({
      relPath: String(erow.rel_path || ''),
      rootHash: target.rootHash,
      rootPath: target.rootPath,
      line,
      kind: erow.edge_kind,
      depth,
      target: target.name,
      enclosing: ownerName ? `${erow.source_sym_kind} ${ownerName}` : null,
      provenance: String(erow.provenance || (resolved ? (conf >= 0.85 ? 'parser' : 'heuristic') : 'unresolved')),
      confidence: conf,
      resolved,
      contentHash: String(erow.content_hash || '')
    }, ctx);
    const visitKey = `${target.rootHash}\0${ownerName}`;
    if (ownerName && !ctx.visited.has(visitKey)) {
      ctx.visited.add(visitKey);
      next.push({ name: ownerName, rootHash: target.rootHash, rootPath: target.rootPath });
    }
  }
}

function _expandTarget(target: FrontierTarget, depth: number, ctx: ImpactContext, next: FrontierTarget[]): void {
  _expandEdgesForTarget(target, depth, ctx, next);
  const rows = ctx.refsStmt.all(target.name, target.rootHash);
  for (const row of rows) {
    if (ctx.nodes.length >= ctx.maxNodes) return;
    const owner = _recordRef(row, depth, target, ctx);
    if (!owner) continue;
    const visitKey = `${target.rootHash}\0${owner}`;
    if (ctx.visited.has(visitKey)) continue;
    ctx.visited.add(visitKey);
    next.push({ name: owner, rootHash: target.rootHash, rootPath: target.rootPath });
  }
}

function _expandFrontier(frontier: FrontierTarget[], depth: number, ctx: ImpactContext): FrontierTarget[] {
  const next: FrontierTarget[] = [];
  for (const target of frontier) {
    _expandTarget(target, depth, ctx, next);
    if (ctx.nodes.length >= ctx.maxNodes) break;
  }
  return next;
}

function impact(options: { name?: unknown; conn?: Database; rootPath?: string; maxDepth?: unknown; maxNodes?: unknown } = {}): SqlRow {
  const name = String(options.name || '').trim();
  if (!name) return { name: '', nodes: [], truncated: false };
  const conn = options.conn || store.openConnection();
  const root = options.rootPath ? resolveRoot(conn, options.rootPath) : null;
  if (options.rootPath && !root) {
    return { name, nodes: [], truncated: false, error: describeMissingRoot(conn, options.rootPath) };
  }
  const maxDepth = Math.min(Number(options.maxDepth) || IMPACT_MAX_DEPTH, IMPACT_MAX_DEPTH);
  const maxNodes = Math.min(Number(options.maxNodes) || IMPACT_MAX_NODES, IMPACT_MAX_NODES);
  const targetRoots = root
    ? [{ rootHash: String(root.root_hash || ''), rootPath: String(root.root_path || '') }].filter((r) => Boolean(r.rootHash))
    : store.listRoots(conn)
      .map((r) => ({ rootHash: String(r.root_hash || ''), rootPath: String(r.root_path || '') }))
      .filter((r) => Boolean(r.rootHash));

  if (targetRoots.length === 0) {
    const snapshot = root ? provenance.buildSnapshotMetadata(root) : null;
    return { name, nodes: [], truncated: false, maxDepth, maxNodes, ...(snapshot ? { snapshot } : {}) };
  }

  const refsSql = `SELECT r.kind, r.line, r.target_symbol_id, r.provenance, r.confidence,
      f.rel_path, f.id AS file_id, f.content_hash, f.parser_version, f.metrics_json
      FROM code_refs r JOIN code_files f ON f.id = r.file_id
      WHERE r.target_name = ? AND r.root_hash = ?
      ORDER BY f.rel_path ASC, r.line ASC`;
  const edgeSql = `SELECT e.edge_kind, e.confidence, e.provenance, e.target_file_id, e.target_symbol_id,
      f.rel_path, f.content_hash,
      src.name AS source_sym_name, src.kind AS source_sym_kind, src.start_line AS source_sym_line
      FROM code_edges e
      JOIN code_files f ON f.id = e.source_file_id
      JOIN code_symbols tgt ON tgt.id = e.target_symbol_id
      LEFT JOIN code_symbols src ON src.id = e.source_symbol_id
      WHERE tgt.name = ? AND e.root_hash = ?
      ORDER BY f.rel_path ASC, source_sym_line ASC`;
  const enclosingSql = `SELECT name, kind, start_line, end_line FROM code_symbols
      WHERE file_id = ? AND start_line <= ? AND end_line >= ?
      ORDER BY (end_line - start_line) ASC LIMIT 1`;

  const ctx: ImpactContext = {
    refsStmt: conn.prepare(refsSql),
    edgeStmt: conn.prepare(edgeSql),
    enclosingStmt: conn.prepare(enclosingSql),
    nodes: [],
    seenSites: new Set(),
    visited: new Set(targetRoots.map((r) => `${r.rootHash}\0${name}`)),
    maxNodes
  };
  let frontier: FrontierTarget[] = targetRoots.map((r) => ({ name, rootHash: r.rootHash, rootPath: r.rootPath }));
  let truncated = false;

  for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth++) {
    const next = _expandFrontier(frontier, depth, ctx);
    if (ctx.nodes.length >= maxNodes) truncated = true;
    if (depth === maxDepth && next.length > 0) truncated = true;
    frontier = next;
  }

  const nodes = ctx.nodes;
  nodes.sort((a, b) => (
    a.depth - b.depth
    || (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0)
    || a.line - b.line
    || (a.rootHash < b.rootHash ? -1 : a.rootHash > b.rootHash ? 1 : 0)
  ));
  const snapshot = root ? provenance.buildSnapshotMetadata(root) : null;
  return { name, nodes, truncated, maxDepth, maxNodes, ...(snapshot ? { snapshot } : {}) };
}

export { impact };
