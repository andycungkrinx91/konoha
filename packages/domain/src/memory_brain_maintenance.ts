'use strict';

/**
 * src/memory_brain_maintenance.ts — Conservative, traceable, and reversible
 * background maintenance for Konoha's native knowledge brain.
 * Verified/confirmed facts are NEVER silently rewritten or deleted.
 */

import crypto = require('crypto');
import projects = require('./persona_memory_projects.js');
import lifecycle = require('./memory_brain_lifecycle.js');
import type { SqliteDatabase as Database } from '@konoha/kernel';
import { loadKernel } from './workspace_bridge.js';

const { swallow } = loadKernel();

type DbOrPath = string | Database | null;

interface MaintenanceProposal {
  action: string;
  memory_id?: string;
  keeper_id?: string;
  source_id?: string;
  target_id?: string;
  next_lifecycle?: string | null;
  evidence_ref?: string;
  next_salience?: number;
  reason: string;
}

const NEGATION_RE = /\b(never|do not|don't|avoid|disable|forbidden|must not|cannot|can't)\b/i;
const AFFIRM_RE = /\b(always|must|enable|require|use|prefer)\b/i;
const STOPWORDS = new Set([
  'always', 'never', 'must', 'should', 'avoid', 'enable', 'disable', 'use', 'using',
  'with', 'from', 'that', 'this', 'only', 'for', 'and', 'the', 'into', 'when'
]);

function _extractSubjectTokens(text: unknown): string[] {
  return Array.from(new Set(
    String(text || '').toLowerCase()
      .replace(/[^\p{L}\p{N}_-]+/gu, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !STOPWORDS.has(t))
  ));
}

function _parseJson(raw: unknown): Record<string, unknown> {
  try {
    return (raw ? JSON.parse(String(raw)) : {}) as Record<string, unknown>;
  } catch (err) {
    swallow(err, 'memory_brain_maintenance#parseJson', { fatal: true });
    return {};
  }
}

function _findDuplicateProposals(rows: Record<string, unknown>[]): MaintenanceProposal[] {
  const groups = new Map<string, Record<string, unknown>[]>();
  for (const r of rows) {
    const key = `${String(r.agent_name || '')}::${String(r.project_hash || '')}::${String(r.session_id || '')}::${String(r.content || '').trim().toLowerCase()}`;
    const bucket = groups.get(key) || [];
    bucket.push(r);
    groups.set(key, bucket);
  }
  const proposals: MaintenanceProposal[] = [];
  for (const items of groups.values()) {
    if (items.length < 2) continue;
    items.sort((a, b) => {
      const vA = a.verification_status === 'confirmed' ? 1 : 0;
      const vB = b.verification_status === 'confirmed' ? 1 : 0;
      if (vA !== vB) return vB - vA;
      return (Number(b.confidence || 0) - Number(a.confidence || 0)) || String(b.updated_at || '').localeCompare(String(a.updated_at || ''));
    });
    const keeper = items[0];
    const keeperId = String(keeper.id || '');
    for (const dup of items.slice(1)) {
      if (dup.verification_status === 'confirmed') continue;
      proposals.push({ action: 'deduplicate', memory_id: String(dup.id || ''), keeper_id: keeperId, reason: `Duplicate unverified memory of ${keeperId}` });
    }
  }
  return proposals;
}

function _evaluateStaleRow(
  r: Record<string, unknown>,
  { cutoffMs, nowIso, staleDays }: { cutoffMs: number; nowIso: string; staleDays: number }
): MaintenanceProposal | null {
  const memId = String(r.id || '');
  if (typeof r.valid_until === 'string' && r.valid_until && r.valid_until < nowIso) {
    if (r.verification_status === 'confirmed') {
      const meta = _parseJson(r.metadata_json);
      return meta.stale_review ? null : {
        action: 'flag_stale', memory_id: memId, next_lifecycle: null,
        reason: 'valid_until elapsed on confirmed fact (flagged for human review only)'
      };
    }
    return { action: 'flag_stale', memory_id: memId, next_lifecycle: 'archived', reason: 'valid_until elapsed on unverified memory' };
  }
  if (r.verification_status === 'confirmed') return null;
  const ts = Date.parse(String(r.last_verified_at || r.updated_at || r.created_at || ''));
  if (!Number.isFinite(ts) || ts >= cutoffMs) return null;
  const meta = _parseJson(r.metadata_json);
  return meta.stale_review ? null : {
    action: 'flag_stale', memory_id: memId, next_lifecycle: null,
    reason: `Unverified memory older than ${staleDays} days`
  };
}

function _findStaleProposals(rows: Record<string, unknown>[], staleDays: number, nowMs: number): MaintenanceProposal[] {
  const cutoffMs = nowMs - Math.max(1, staleDays) * 24 * 60 * 60 * 1000;
  const nowIso = new Date(nowMs).toISOString();
  const proposals: MaintenanceProposal[] = [];
  for (const r of rows) {
    const prop = _evaluateStaleRow(r, { cutoffMs, nowIso, staleDays });
    if (prop) proposals.push(prop);
  }
  return proposals;
}

function _checkContradictionPair(a: Record<string, unknown>, b: Record<string, unknown>): MaintenanceProposal | null {
  if ((a.project_hash || '') !== (b.project_hash || '')) return null;
  const contentA = String(a.content || '');
  const contentB = String(b.content || '');
  const negA = NEGATION_RE.test(contentA);
  const negB = NEGATION_RE.test(contentB);
  const affA = AFFIRM_RE.test(contentA);
  const affB = AFFIRM_RE.test(contentB);
  if (!((negA && affB && !negB) || (negB && affA && !negA))) return null;
  const tokA = new Set(_extractSubjectTokens(contentA));
  const overlap = _extractSubjectTokens(contentB).filter((t) => tokA.has(t));
  if (overlap.length < 2) return null;
  return {
    action: 'detect_contradictions',
    source_id: String(a.id || ''),
    target_id: String(b.id || ''),
    evidence_ref: `matched tokens: ${overlap.slice(0, 5).join(', ')}`,
    reason: 'Opposite polarity directives sharing subject terms'
  };
}

function _findContradictionProposals(rows: Record<string, unknown>[]): MaintenanceProposal[] {
  const proposals: MaintenanceProposal[] = [];
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const prop = _checkContradictionPair(rows[i], rows[j]);
      if (prop) proposals.push(prop);
    }
  }
  return proposals;
}

function _findSalienceProposals(rows: Record<string, unknown>[], staleDays: number, nowMs: number): MaintenanceProposal[] {
  const cutoffMs = nowMs - Math.max(7, Math.floor(staleDays / 2)) * 24 * 60 * 60 * 1000;
  const proposals: MaintenanceProposal[] = [];
  for (const r of rows) {
    if (r.verification_status === 'confirmed' || Number(r.importance || 1) > 1) continue;
    const curSalience = Number(r.salience ?? 1.0);
    if (curSalience <= 0.35 || Number(r.access_count || 0) > 0) continue;
    const ts = Date.parse(String(r.updated_at || r.created_at || ''));
    if (Number.isFinite(ts) && ts < cutoffMs) {
      proposals.push({
        action: 'decay_salience',
        memory_id: String(r.id || ''),
        next_salience: Number(Math.max(0.25, curSalience * 0.7).toFixed(3)),
        reason: 'Low-importance unused memory salience decay'
      });
    }
  }
  return proposals;
}

function _snapshotRow(row: Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!row) return {};
  const snap: Record<string, unknown> = { ...row };
  delete snap.embedding;
  return snap;
}

function _applySingleProposal(
  conn: Database,
  { proposal: p, rowById, actor, runId, now }: {
    proposal: MaintenanceProposal;
    rowById: Map<string, Record<string, unknown>>;
    actor: string;
    runId: string;
    now: string;
  }
): string | null {
  if (p.action === 'deduplicate' && p.memory_id) {
    const dup = (conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(p.memory_id) || rowById.get(p.memory_id)) as Record<string, unknown> | undefined;
    if (!dup || dup.verification_status === 'confirmed' || dup.lifecycle_status !== 'active') return null;
    const dupId = String(dup.id);
    conn.prepare("UPDATE persona_memories SET lifecycle_status = 'superseded', superseded_by = ?, updated_at = ? WHERE id = ?")
      .run(p.keeper_id || null, now, dupId);
    const updated = conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(dupId);
    return lifecycle.recordAuditEvent(conn, {
      memoryId: dupId, action: 'maintenance_deduplicate', actor, reason: `${p.reason} [run:${runId}]`,
      evidenceRef: runId, previousState: _snapshotRow(dup), newState: _snapshotRow(updated),
      projectHash: String(dup.project_hash || ''), sessionId: String(dup.session_id || '')
    });
  }
  if (p.action === 'flag_stale' && p.memory_id) {
    const row = (conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(p.memory_id) || rowById.get(p.memory_id)) as Record<string, unknown> | undefined;
    // Re-check live lifecycle_status so an earlier deduplicate in the same run is never reverted back to active.
    if (!row || row.lifecycle_status !== 'active') return null;
    const rowId = String(row.id);
    const meta = { ..._parseJson(row.metadata_json), stale_review: true, stale_reason: p.reason, flagged_at: now };
    const nextLife = p.next_lifecycle && row.verification_status !== 'confirmed'
      ? p.next_lifecycle
      : String(row.lifecycle_status || 'active');
    conn.prepare('UPDATE persona_memories SET lifecycle_status = ?, metadata_json = ?, updated_at = ? WHERE id = ?')
      .run(nextLife, JSON.stringify(meta), now, rowId);
    const updated = conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(rowId);
    return lifecycle.recordAuditEvent(conn, {
      memoryId: rowId, action: 'maintenance_flag_stale', actor, reason: `${p.reason} [run:${runId}]`,
      evidenceRef: runId, previousState: _snapshotRow(row), newState: _snapshotRow(updated),
      projectHash: String(row.project_hash || ''), sessionId: String(row.session_id || '')
    });
  }
  if (p.action === 'detect_contradictions' && p.source_id && p.target_id) {
    const src = rowById.get(p.source_id);
    const relId = `rel_${crypto.randomBytes(8).toString('hex')}`;
    const res = conn.prepare(`
      INSERT OR IGNORE INTO memory_relations (
        id, source_memory_id, target_memory_id, relation_type,
        evidence_ref, evidence_type, confidence, verified,
        project_hash, session_id, agent_name, created_by, status, created_at
      ) VALUES (?, ?, ?, 'contradicts', ?, 'contradiction_candidate', 0.6, 0, ?, ?, ?, ?, 'active', ?)
    `).run(
      relId, p.source_id, p.target_id, p.evidence_ref || '',
      String((src && src.project_hash) || ''), String((src && src.session_id) || ''),
      String((src && src.agent_name) || ''), actor, now
    );
    if (Number(res.changes || 0) > 0) {
      return lifecycle.recordAuditEvent(conn, {
        memoryId: p.source_id, action: 'maintenance_contradiction', actor, reason: `${p.reason} [run:${runId}]`,
        evidenceRef: runId, previousState: {}, newState: { relation_id: relId, source_id: p.source_id, target_id: p.target_id },
        projectHash: String((src && src.project_hash) || ''), sessionId: String((src && src.session_id) || ''), reversible: 0
      });
    }
    return null;
  }
  if (p.action === 'decay_salience' && p.memory_id) {
    const row = (conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(p.memory_id) || rowById.get(p.memory_id)) as Record<string, unknown> | undefined;
    if (!row || row.verification_status === 'confirmed' || row.lifecycle_status !== 'active') return null;
    const rowId = String(row.id);
    conn.prepare('UPDATE persona_memories SET salience = ?, updated_at = ? WHERE id = ?').run(p.next_salience ?? 0.7, now, rowId);
    const updated = conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(rowId);
    return lifecycle.recordAuditEvent(conn, {
      memoryId: rowId, action: 'maintenance_decay_salience', actor, reason: `${p.reason} [run:${runId}]`,
      evidenceRef: runId, previousState: _snapshotRow(row), newState: _snapshotRow(updated),
      projectHash: String(row.project_hash || ''), sessionId: String(row.session_id || '')
    });
  }
  return null;
}

function runMemoryMaintenance({
  projectPath = null,
  projectHash = null,
  dryRun = true,
  actions = ['deduplicate', 'flag_stale', 'detect_contradictions', 'decay_salience'],
  staleDays = 90,
  actor = 'maintenance',
  dbPath = null
}: {
  projectPath?: string | null;
  projectHash?: string | null;
  dryRun?: boolean;
  actions?: string[];
  staleDays?: number;
  actor?: string;
  dbPath?: DbOrPath;
} = {}): {
  run_id: string;
  dry_run: boolean;
  project_hash: string | null;
  proposed: MaintenanceProposal[];
  applied: number;
  audit_event_ids: string[];
} {
  const pHash = projectHash || (projectPath ? projects.computeProjectHash(projectPath) : '');
  const runId = `maint_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const actionSet = new Set(Array.isArray(actions) ? actions : []);
  const conn = projects.getDb(dbPath);
  try {
    projects.initMemoryTables(conn);
    const rows = pHash
      ? conn.prepare("SELECT * FROM persona_memories WHERE lifecycle_status = 'active' AND project_hash = ? ORDER BY created_at ASC").all(pHash)
      : conn.prepare("SELECT * FROM persona_memories WHERE lifecycle_status = 'active' ORDER BY created_at ASC").all();
    const rowById = new Map(rows.map((r) => [String(r.id || ''), r]));
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const proposed = [
      ...(actionSet.has('deduplicate') ? _findDuplicateProposals(rows) : []),
      ...(actionSet.has('flag_stale') ? _findStaleProposals(rows, staleDays, nowMs) : []),
      ...(actionSet.has('detect_contradictions') ? _findContradictionProposals(rows) : []),
      ...(actionSet.has('decay_salience') ? _findSalienceProposals(rows, staleDays, nowMs) : [])
    ];

    if (dryRun || proposed.length === 0) {
      return { run_id: runId, dry_run: true, project_hash: pHash || null, proposed, applied: 0, audit_event_ids: [] };
    }

    const auditEventIds: string[] = [];
    conn.transaction(() => {
      for (const p of proposed) {
        const auditId = _applySingleProposal(conn, { proposal: p, rowById, actor, runId, now: nowIso });
        if (auditId) auditEventIds.push(auditId);
      }
    })();
    return {
      run_id: runId,
      dry_run: false,
      project_hash: pHash || null,
      proposed,
      applied: auditEventIds.length,
      audit_event_ids: auditEventIds
    };
  } finally {
    conn.close();
  }
}

function _collectUnrevertedRunEventIds(runId: string | number, dbPath: DbOrPath): string[] {
  const conn = projects.getDb(dbPath);
  try {
    projects.initMemoryTables(conn);
    const rows = conn.prepare(
      "SELECT id FROM memory_audit_events WHERE evidence_ref = ? AND reverted_at = '' AND reversible = 1 ORDER BY created_at DESC, rowid DESC"
    ).all(String(runId).trim());
    return rows.map((r) => String(r.id || ''));
  } finally {
    conn.close();
  }
}

function revertMaintenanceRun({
  runId = null,
  auditEventIds = null,
  actor = 'maintenance_revert',
  dbPath = null
}: {
  runId?: string | number | null;
  auditEventIds?: string[] | null;
  actor?: string;
  dbPath?: DbOrPath;
} = {}): { ok: boolean; reverted_count: number; reverted: Array<ReturnType<typeof lifecycle.restoreMemoryFromAudit>> } {
  // Caller-supplied `auditEventIds` are in ascending creation order, so reverse them to newest-first;
  // `_collectUnrevertedRunEventIds` is already ordered newest-first (`DESC`) and must NOT be reversed.
  const orderedIds: string[] = [];
  if (Array.isArray(auditEventIds)) {
    for (const evId of [...auditEventIds].reverse()) {
      if (!orderedIds.includes(evId)) orderedIds.push(evId);
    }
  }
  if (runId) {
    for (const evId of _collectUnrevertedRunEventIds(runId, dbPath)) {
      if (!orderedIds.includes(evId)) orderedIds.push(evId);
    }
  }
  const reverted: Array<ReturnType<typeof lifecycle.restoreMemoryFromAudit>> = [];
  for (const evId of orderedIds) {
    reverted.push(lifecycle.restoreMemoryFromAudit(evId, { actor, reason: `Revert maintenance ${runId || evId}`, dbPath }));
  }
  return { ok: true, reverted_count: reverted.length, reverted };
}

export = {
  runMemoryMaintenance,
  revertMaintenanceRun
};
