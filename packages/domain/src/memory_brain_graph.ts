'use strict';

/**
 * packages/domain/src/memory_brain_graph.ts — Deterministic, evidence-backed knowledge graph
 * over native Konoha memories, with strict project/session isolation.
 */

import crypto = require('crypto');
import type { SqliteDatabase as Database } from '@konoha/kernel';
import projects = require('./persona_memory_projects.js');

type DbOrPath = string | Database | null;

interface MemoryScopeFilter {
  pHash?: string;
  sessionId?: string | null;
  agentName?: string | null;
  includeInactive?: boolean;
}

interface LinkMemoriesOptions {
  sourceId?: string | number | null;
  targetId?: string | number | null;
  relationType?: string;
  evidenceRef?: string;
  evidenceType?: string;
  confidence?: number;
  verified?: boolean;
  actor?: string;
  dbPath?: DbOrPath;
}

interface TraverseOptions {
  memoryId?: string | number | null;
  depth?: number;
  relationTypes?: string[] | null;
  includeUnverified?: boolean;
  includeInactive?: boolean;
  projectPath?: string | null;
  projectHash?: string | null;
  sessionId?: string | null;
  agentName?: string | null;
  dbPath?: DbOrPath;
}

interface GraphNode {
  id: string;
  title: unknown;
  content: unknown;
  domain: unknown;
  memory_type: unknown;
  agent_name: unknown;
  source_type: unknown;
  source_ref: unknown;
  verification_status: unknown;
  lifecycle_status: unknown;
  confidence: unknown;
  hop: number;
}

interface GraphEdge {
  id: string;
  source_memory_id: string;
  target_memory_id: string;
  relation_type: string;
  evidence_ref: string;
  evidence_type: string;
  verified: boolean;
  confidence: number;
}

const VALID_RELATION_TYPES = new Set([
  'supersedes',
  'supports',
  'contradicts',
  'derived_from',
  'depends_on',
  'relates_to',
  'part_of'
]);

const EXPLICIT_REF_RE = /\b(supersedes|supports|contradicts|derived_from|depends_on|relates_to|part_of):([a-zA-Z0-9_-]{4,36})\b/gi;

const MAX_TRAVERSAL_NODES = 100;
const MAX_TRAVERSAL_EDGES = 250;

function _isVisibleInScope(row: Record<string, unknown> | undefined, scope: MemoryScopeFilter, nowIso = ''): boolean {
  if (!row) return false;
  if (!scope.includeInactive && row.lifecycle_status && row.lifecycle_status !== 'active') return false;
  if (!scope.includeInactive && nowIso && typeof row.valid_until === 'string' && row.valid_until && row.valid_until < nowIso) {
    return false;
  }
  if (scope.pHash) {
    const rp = String(row.project_hash || '');
    if (rp && rp !== scope.pHash) return false;
  }
  if (scope.agentName && !['all', 'global', '*'].includes(scope.agentName.toLowerCase())) {
    const cleanAgent = scope.agentName.toLowerCase().trim().replace(/^mcp_/, '').replace(/_/g, '-');
    const rowAgent = String(row.agent_name || '').toLowerCase().trim().replace(/^mcp_/, '').replace(/_/g, '-');
    if (rowAgent && rowAgent !== 'global' && rowAgent !== cleanAgent) return false;
  }
  if (scope.sessionId && scope.sessionId !== 'all' && scope.sessionId !== '*') {
    const rs = String(row.session_id || '').trim();
    const isEpisodic = row.memory_type === 'episodic' || row.domain === 'session' || row.domain === 'episodic';
    if (isEpisodic && rs && rs !== scope.sessionId.trim()) return false;
  }
  return true;
}

function linkMemories({
  sourceId,
  targetId,
  relationType,
  evidenceRef = '',
  evidenceType = 'explicit',
  confidence = 1.0,
  verified = true,
  actor = 'system',
  dbPath = null
}: LinkMemoriesOptions): {
  id: string;
  source_memory_id: string;
  target_memory_id: string;
  relation_type: string;
  evidence_ref: string;
  evidence_type: string;
  verified: boolean;
  confidence: number;
} {
  if (!sourceId || !targetId) throw new Error('sourceId and targetId are required.');
  const srcKey = String(sourceId).trim();
  const dstKey = String(targetId).trim();
  if (srcKey === dstKey) {
    throw new Error('Cannot create a self-referential memory relation.');
  }
  const relType = String(relationType || '').toLowerCase().trim();
  if (!VALID_RELATION_TYPES.has(relType)) {
    throw new Error(`Unsupported relationType '${relationType}'. Allowed: ${Array.from(VALID_RELATION_TYPES).join(', ')}`);
  }
  const evType = String(evidenceType || 'explicit').trim();
  const isSpeculative = evType === 'inferred' || evType === 'heuristic' || evType === 'contradiction_candidate';
  const finalVerified = isSpeculative ? 0 : (verified ? 1 : 0);
  if (finalVerified === 1 && (!evidenceRef || !evidenceRef.trim())) {
    throw new Error('Verified knowledge relations require a non-empty evidenceRef.');
  }

  const conf = Number.isFinite(Number(confidence)) ? Math.max(0, Math.min(1, Number(confidence))) : 1.0;
  const conn = projects.getDb(dbPath);
  try {
    projects.initMemoryTables(conn);
    const src = conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(srcKey);
    const dst = conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(dstKey);
    if (!src) throw new Error(`Source memory not found: ${sourceId}`);
    if (!dst) throw new Error(`Target memory not found: ${targetId}`);
    if (src.project_hash && dst.project_hash && src.project_hash !== dst.project_hash) {
      throw new Error('Cannot link memories across isolated project boundaries.');
    }

    const id = `rel_${crypto.randomBytes(8).toString('hex')}`;
    const now = new Date().toISOString();
    const pHash = String(src.project_hash || dst.project_hash || '');
    const sessId = String(src.session_id || dst.session_id || '');
    conn.prepare(`
      INSERT OR REPLACE INTO memory_relations (
        id, source_memory_id, target_memory_id, relation_type,
        evidence_ref, evidence_type, confidence, verified,
        project_hash, session_id, agent_name, created_by, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
    `).run(
      id, String(src.id), String(dst.id), relType,
      String(evidenceRef || '').slice(0, 500),
      evType, conf, finalVerified,
      pHash, sessId, String(src.agent_name || ''), String(actor || 'system'), now
    );
    return {
      id,
      source_memory_id: String(src.id),
      target_memory_id: String(dst.id),
      relation_type: relType,
      evidence_ref: String(evidenceRef || ''),
      evidence_type: evType,
      verified: finalVerified === 1,
      confidence: conf
    };
  } finally {
    conn.close();
  }
}

function extractDeterministicRelations(
  conn: Database,
  memoryRow: Record<string, unknown> | null | undefined
): Array<{ id: string; target_memory_id: string; relation_type: string; evidence_ref: string; verified: boolean }> {
  if (!conn || !memoryRow || !memoryRow.id) return [];
  const memoryId = String(memoryRow.id);
  const created: Array<{ id: string; target_memory_id: string; relation_type: string; evidence_ref: string; verified: boolean }> = [];
  const pHash = String(memoryRow.project_hash || '');
  const now = new Date().toISOString();
  const seenPairs = new Set<string>();

  const addRel = ({
    targetId,
    relType,
    evidenceRef,
    evidenceType,
    confidence,
    verified
  }: {
    targetId: string;
    relType: string;
    evidenceRef: string;
    evidenceType: string;
    confidence: number;
    verified: boolean;
  }): void => {
    const key = `${targetId}:${relType}`;
    if (!targetId || targetId === memoryId || seenPairs.has(key)) return;
    seenPairs.add(key);
    const id = `rel_${crypto.randomBytes(8).toString('hex')}`;
    const res = conn.prepare(`
      INSERT OR IGNORE INTO memory_relations (
        id, source_memory_id, target_memory_id, relation_type,
        evidence_ref, evidence_type, confidence, verified,
        project_hash, session_id, agent_name, created_by, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'deterministic_extractor', 'active', ?)
    `).run(
      id, memoryId, targetId, relType,
      evidenceRef, evidenceType, confidence, verified ? 1 : 0,
      pHash, String(memoryRow.session_id || ''), String(memoryRow.agent_name || ''), now
    );
    if (Number(res.changes || 0) > 0) {
      created.push({ id, target_memory_id: targetId, relation_type: relType, evidence_ref: evidenceRef, verified: Boolean(verified) });
    }
  };

  const textForRefs = `${String(memoryRow.content || '')}\n${String(memoryRow.source_ref || '')}`;
  let match: RegExpExecArray | null;
  EXPLICIT_REF_RE.lastIndex = 0;
  while ((match = EXPLICIT_REF_RE.exec(textForRefs)) !== null) {
    const relType = match[1].toLowerCase();
    const targetId = match[2];
    const target = conn.prepare('SELECT id, project_hash FROM persona_memories WHERE id = ?').get(targetId);
    if (target && (!pHash || !target.project_hash || target.project_hash === pHash)) {
      addRel({
        targetId: String(target.id),
        relType,
        evidenceRef: `explicit:${relType}:${String(target.id)}`,
        evidenceType: 'explicit_ref',
        confidence: 0.95,
        verified: true
      });
    }
  }

  const srcRef = String(memoryRow.source_ref || '').trim();
  if (srcRef && srcRef.length >= 6) {
    const siblings = conn.prepare(`
      SELECT id, session_id, memory_type, domain FROM persona_memories
      WHERE source_ref = ? AND id != ? AND lifecycle_status = 'active'
        AND (project_hash IS ? OR project_hash = '' OR project_hash IS NULL)
      LIMIT 5
    `).all(srcRef, memoryId, pHash || null);
    for (const sib of siblings) {
      const sameSession = !memoryRow.session_id || !sib.session_id || sib.session_id === memoryRow.session_id;
      if (sib.memory_type === 'episodic' && !sameSession) continue;
      addRel({
        targetId: String(sib.id),
        relType: 'relates_to',
        evidenceRef: `shared_source_ref:${srcRef}`,
        evidenceType: 'shared_source_ref',
        confidence: 0.7,
        verified: false
      });
    }
  }

  return created;
}

function _toGraphNode(r: Record<string, unknown>, hop: number): GraphNode {
  return {
    id: String(r.id),
    title: r.title,
    content: r.content,
    domain: r.domain,
    memory_type: r.memory_type,
    agent_name: r.agent_name,
    source_type: r.source_type,
    source_ref: r.source_ref,
    verification_status: r.verification_status,
    lifecycle_status: r.lifecycle_status,
    confidence: r.confidence,
    hop
  };
}

function _processTraversalEdges(
  conn: Database,
  current: { id: string; hop: number },
  scope: MemoryScopeFilter,
  opts: {
    relFilter: Set<string> | null;
    includeUnverified: boolean;
    nodeMap: Map<string, GraphNode>;
    edgeMap: Map<string, GraphEdge>;
    queue: Array<{ id: string; hop: number }>;
    visited: Set<string>;
  }
): void {
  const rows = conn.prepare(`
    SELECT * FROM memory_relations
    WHERE status = 'active' AND (source_memory_id = ? OR target_memory_id = ?)
    ORDER BY verified DESC, confidence DESC, created_at ASC
  `).all(current.id, current.id);

  for (const edge of rows) {
    if (opts.edgeMap.size >= MAX_TRAVERSAL_EDGES || opts.nodeMap.size >= MAX_TRAVERSAL_NODES) break;
    const relType = String(edge.relation_type || '');
    if (opts.relFilter && !opts.relFilter.has(relType)) continue;
    if (!opts.includeUnverified && !edge.verified) continue;
    const srcId = String(edge.source_memory_id || '');
    const tgtId = String(edge.target_memory_id || '');
    const peerId = srcId === current.id ? tgtId : srcId;
    const peerRow = conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(peerId);
    if (!peerRow || !_isVisibleInScope(peerRow, scope, new Date().toISOString())) continue;

    const edgeId = String(edge.id);
    opts.edgeMap.set(edgeId, {
      id: edgeId,
      source_memory_id: srcId,
      target_memory_id: tgtId,
      relation_type: relType,
      evidence_ref: String(edge.evidence_ref || ''),
      evidence_type: String(edge.evidence_type || ''),
      verified: Boolean(edge.verified),
      confidence: Number(edge.confidence ?? 0)
    });
    const peerKey = String(peerRow.id);
    if (!opts.nodeMap.has(peerKey)) {
      opts.nodeMap.set(peerKey, _toGraphNode(peerRow, current.hop + 1));
    }
    if (!opts.visited.has(peerKey)) {
      opts.visited.add(peerKey);
      opts.queue.push({ id: peerKey, hop: current.hop + 1 });
    }
  }
}

function traverseKnowledgeGraph({
  memoryId,
  depth = 2,
  relationTypes = null,
  includeUnverified = true,
  includeInactive = false,
  projectPath = null,
  projectHash = null,
  sessionId = null,
  agentName = null,
  dbPath = null
}: TraverseOptions): { root_id: string | null; nodes: GraphNode[]; edges: GraphEdge[] } {
  if (!memoryId) return { root_id: null, nodes: [], edges: [] };
  const pHash = projectHash || (projectPath ? projects.computeProjectHash(projectPath) : '');
  const maxDepth = Math.min(Math.max(Number(depth) || 1, 1), 4);
  const relFilter = Array.isArray(relationTypes) && relationTypes.length > 0
    ? new Set(relationTypes.map((r) => String(r).toLowerCase()))
    : null;

  const conn = projects.getDb(dbPath);
  try {
    projects.initMemoryTables(conn);
    const rootId = String(memoryId).trim();
    const nowIso = new Date().toISOString();
    const rootRow = conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(rootId);
    if (!rootRow || !_isVisibleInScope(rootRow, { pHash, sessionId, agentName, includeInactive }, nowIso)) {
      return { root_id: rootId, nodes: [], edges: [] };
    }

    const rootKey = String(rootRow.id);
    const nodeMap = new Map<string, GraphNode>();
    const edgeMap = new Map<string, GraphEdge>();
    const queue = [{ id: rootKey, hop: 0 }];
    const visited = new Set<string>([rootKey]);
    nodeMap.set(rootKey, _toGraphNode(rootRow, 0));

    while (queue.length > 0) {
      const current = queue.shift();
      if (!current || current.hop >= maxDepth) continue;
      _processTraversalEdges(conn, current, { pHash, sessionId, agentName, includeInactive }, {
        relFilter,
        includeUnverified,
        nodeMap,
        edgeMap,
        queue,
        visited
      });
    }

    return {
      root_id: rootKey,
      nodes: Array.from(nodeMap.values()),
      edges: Array.from(edgeMap.values())
    };
  } finally {
    conn.close();
  }
}

function explainRelation(
  edgeId: string | number | null | undefined,
  { dbPath = null }: { dbPath?: DbOrPath } = {}
): {
  edge: Record<string, unknown>;
  source: Record<string, unknown> | null;
  target: Record<string, unknown> | null;
  explanation: string;
} | null {
  if (!edgeId) return null;
  const conn = projects.getDb(dbPath);
  try {
    projects.initMemoryTables(conn);
    const edge = conn.prepare('SELECT * FROM memory_relations WHERE id = ?').get(String(edgeId).trim());
    if (!edge) return null;
    const srcId = String(edge.source_memory_id || '');
    const tgtId = String(edge.target_memory_id || '');
    const source = conn.prepare('SELECT id, title, content, verification_status, lifecycle_status FROM persona_memories WHERE id = ?').get(srcId);
    const target = conn.prepare('SELECT id, title, content, verification_status, lifecycle_status FROM persona_memories WHERE id = ?').get(tgtId);
    return {
      edge: { ...edge, verified: Boolean(edge.verified) },
      source: source || null,
      target: target || null,
      explanation: `${srcId} -[${String(edge.relation_type)} (${edge.verified ? 'verified' : 'unverified'}, ${String(edge.evidence_type)})]-> ${tgtId} via evidence '${String(edge.evidence_ref || 'none')}'`
    };
  } finally {
    conn.close();
  }
}

export = {
  VALID_RELATION_TYPES,
  linkMemories,
  extractDeterministicRelations,
  traverseKnowledgeGraph,
  explainRelation
};
