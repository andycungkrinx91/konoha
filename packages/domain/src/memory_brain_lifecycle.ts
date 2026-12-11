'use strict';

/**
 * src/memory_brain_lifecycle.ts — Auditable memory lifecycle mutations
 * (correction, supersession, withdrawal/invalidation, verification, and restore).
 */

import crypto = require('crypto');
import path = require('path');
import projects = require('./persona_memory_projects.js');
import type { SqliteDatabase as Database } from '@konoha/kernel';
import { loadKernel } from './workspace_bridge.js';

const { slicePreservingHeadMiddleTail } = loadKernel();

type DbOrPath = string | Database | null;

interface AuditEventInput {
  memoryId?: string | number;
  action?: string;
  actor?: string;
  reason?: string;
  evidenceRef?: string;
  previousState?: unknown;
  newState?: unknown;
  projectHash?: string;
  sessionId?: string;
  reversible?: number | boolean;
}

const VALID_DOMAINS = new Set(['persona', 'project', 'episodic', 'session', 'knowledge', 'shared_task']);
const VALID_VERIFICATION_STATUSES = new Set(['confirmed', 'unverified', 'inferred', 'disputed']);
const VALID_LIFECYCLE_STATUSES = new Set(['active', 'superseded', 'withdrawn', 'invalidated', 'archived']);
const SECRET_BOUNDARY_RE = /(?:-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|AKIA[0-9A-Z]{16}|gh[ps]_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|konoha-web-token\s*=\s*[a-f0-9]{16,})/i;

function _assertNoSecrets(content: string, title?: string | null, sourceRef?: string | null): void {
  const combined = `${String(title || '')}\n${content}\n${String(sourceRef || '')}`;
  if (SECRET_BOUNDARY_RE.test(combined)) {
    throw new Error('MEMORY_BOUNDARY_VIOLATION: credentials, private keys, or session tokens must not be stored in durable knowledge memory.');
  }
}

function _parseAuditJson(raw: unknown, label = 'json'): Record<string, unknown> | null {
  if (!raw) return null;
  if (typeof raw === 'object') return raw as Record<string, unknown>;
  try {
    return JSON.parse(String(raw)) as Record<string, unknown>;
  } catch (err) {
    throw new Error(`Invalid ${label} JSON in memory audit record: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function _parseJsonObjOrEmpty(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === 'object') return raw as Record<string, unknown>;
  try {
    return (JSON.parse(String(raw)) as Record<string, unknown>) || {};
  } catch {
    return {};
  }
}

function recordAuditEvent(conn: Database, {
  memoryId,
  action,
  actor = 'system',
  reason = '',
  evidenceRef = '',
  previousState = {},
  newState = {},
  projectHash = '',
  sessionId = '',
  reversible = 1
}: AuditEventInput): string {
  const id = `aud_${crypto.randomBytes(8).toString('hex')}`;
  const now = new Date().toISOString();
  conn.prepare(`
    INSERT INTO memory_audit_events (
      id, memory_id, action, actor, reason, evidence_ref,
      previous_state, new_state, project_hash, session_id, reversible, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    String(memoryId || ''),
    action || 'updated',
    actor || 'system',
    reason || '',
    evidenceRef || '',
    typeof previousState === 'string' ? previousState : JSON.stringify(previousState || {}),
    typeof newState === 'string' ? newState : JSON.stringify(newState || {}),
    projectHash || '',
    sessionId || '',
    reversible ? 1 : 0,
    now
  );
  return id;
}

function _snapshotRow(row: Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!row) return {};
  const snap: Record<string, unknown> = { ...row };
  delete snap.embedding;
  return snap;
}

function _insertSupersedesEdge(
  conn: Database,
  { sourceId, targetId, evidenceRef, actor, existingRow }: {
    sourceId: string;
    targetId: string;
    evidenceRef: string;
    actor: string;
    existingRow: Record<string, unknown>;
  }
): string {
  const relId = `rel_${crypto.randomBytes(8).toString('hex')}`;
  const now = new Date().toISOString();
  conn.prepare(`
    INSERT OR REPLACE INTO memory_relations (
      id, source_memory_id, target_memory_id, relation_type,
      evidence_ref, evidence_type, confidence, verified,
      project_hash, session_id, agent_name, created_by, status, created_at
    ) VALUES (?, ?, ?, 'supersedes', ?, 'supersession', 1.0, 1, ?, ?, ?, ?, 'active', ?)
  `).run(
    relId,
    sourceId,
    targetId,
    evidenceRef || 'correction',
    String(existingRow.project_hash || ''),
    String(existingRow.session_id || ''),
    String(existingRow.agent_name || ''),
    actor || 'system',
    now
  );
  return relId;
}

function correctMemory({
  id,
  newContent,
  title = null,
  tags = null,
  importance = null,
  reason = '',
  actor = 'system',
  evidenceRef = '',
  sourceType = null,
  sourceRef = null,
  verificationStatus = 'confirmed',
  confidence = 1.0,
  dbPath = null
}: {
  id?: string | number | null;
  newContent?: string | null;
  title?: string | null;
  tags?: string | null;
  importance?: number | null;
  reason?: string;
  actor?: string;
  evidenceRef?: string;
  sourceType?: string | null;
  sourceRef?: string | null;
  verificationStatus?: string;
  confidence?: number;
  dbPath?: DbOrPath;
}): { ok: boolean; old_id: string; new_id: string; superseded_by: string; relation_id: string; audit_event_ids: string[] } {
  if (!id || !String(id).trim()) throw new Error('Memory id is required for correction.');
  if (!newContent || !String(newContent).trim()) throw new Error('newContent cannot be empty.');
  const rawNewContent = String(newContent).trim();
  _assertNoSecrets(rawNewContent, title, sourceRef || evidenceRef);
  const safeContent = rawNewContent.length > 1000
    ? slicePreservingHeadMiddleTail(rawNewContent, 1000, {
        tailMarker: `\n...[truncated: ${rawNewContent.length}->1000 chars]...\n`
      })
    : rawNewContent;
  const vStatus = VALID_VERIFICATION_STATUSES.has(verificationStatus) ? verificationStatus : 'confirmed';
  const conf = Number.isFinite(Number(confidence)) ? Math.max(0, Math.min(1, Number(confidence))) : 1.0;

  const conn = projects.getDb(dbPath);
  try {
    projects.initMemoryTables(conn);
    const tx = conn.transaction(() => {
      const oldRow = conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(String(id).trim());
      if (!oldRow) throw new Error(`Memory not found: ${id}`);
      if (oldRow.lifecycle_status && oldRow.lifecycle_status !== 'active') {
        throw new Error(`Memory ${id} is already '${String(oldRow.lifecycle_status)}' and cannot be corrected again.`);
      }

      const oldId = String(oldRow.id);
      const now = new Date().toISOString();
      const newId = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
      const nextTitle = title !== null && title !== undefined
        ? title
        : (String(oldRow.title || '') || safeContent.split('\n')[0].slice(0, 60));
      const nextTags = tags !== null && tags !== undefined ? tags : String(oldRow.tags || '');
      const nextImp = importance !== null && importance !== undefined ? Number(importance) : Number(oldRow.importance || 1);
      const nextSourceType = sourceType || String(oldRow.source_type || 'agent');
      const nextSourceRef = sourceRef !== null && sourceRef !== undefined
        ? sourceRef
        : (evidenceRef || String(oldRow.source_ref || ''));

      conn.prepare(`
        INSERT INTO persona_memories (
          id, project_hash, session_id, agent_name, memory_type, title, content, tags, importance,
          domain, source_type, source_ref, creator_agent, confidence, verification_status,
          lifecycle_status, superseded_by, valid_from, valid_until, last_verified_at,
          access_count, salience, metadata_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, '', ?, 0, ?, ?, ?, ?)
      `).run(
        newId, oldRow.project_hash as string | null, String(oldRow.session_id || ''), String(oldRow.agent_name || ''),
        String(oldRow.memory_type || ''), nextTitle, safeContent, nextTags, nextImp,
        String(oldRow.domain || 'persona'), nextSourceType, nextSourceRef,
        actor || String(oldRow.creator_agent || oldRow.agent_name || ''),
        conf, vStatus, now, now, Number(oldRow.salience || 1.0),
        JSON.stringify({ ..._parseJsonObjOrEmpty(oldRow.metadata_json), corrects: oldId, correction_reason: reason || '' }),
        now, now
      );

      conn.prepare(`
        UPDATE persona_memories
        SET lifecycle_status = 'superseded', superseded_by = ?, valid_until = ?, updated_at = ?
        WHERE id = ?
      `).run(newId, now, now, oldId);

      const newRow = conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(newId);
      const oldUpdated = conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(oldId);
      if (newRow) {
        try {
          (require('./memory_brain_graph.js') as typeof import('./memory_brain_graph.js')).extractDeterministicRelations(conn, newRow);
        } catch { /* best-effort deterministic extraction */ }
      }
      const relationId = _insertSupersedesEdge(conn, {
        sourceId: newId,
        targetId: oldId,
        evidenceRef: evidenceRef || reason || 'correction',
        actor,
        existingRow: oldRow
      });
      const supAuditId = recordAuditEvent(conn, {
        memoryId: oldId,
        action: 'superseded',
        actor,
        reason: reason || `Superseded by ${newId}`,
        evidenceRef: evidenceRef || newId,
        previousState: _snapshotRow(oldRow),
        newState: _snapshotRow(oldUpdated),
        projectHash: String(oldRow.project_hash || ''),
        sessionId: String(oldRow.session_id || '')
      });
      const createAuditId = recordAuditEvent(conn, {
        memoryId: newId,
        action: 'corrected',
        actor,
        reason: reason || `Corrects ${oldId}`,
        evidenceRef: evidenceRef || oldId,
        previousState: { supersedes: oldId },
        newState: _snapshotRow(newRow),
        projectHash: String(oldRow.project_hash || ''),
        sessionId: String(oldRow.session_id || '')
      });

      return { ok: true, old_id: oldId, new_id: newId, superseded_by: newId, relation_id: relationId, audit_event_ids: [supAuditId, createAuditId] };
    });
    return tx();
  } finally {
    conn.close();
  }
}

function _executeSupersede(
  conn: Database,
  { oldId, newId, reason, actor, evidenceRef }: {
    oldId: string | number;
    newId: string | number;
    reason: string;
    actor: string;
    evidenceRef: string;
  }
): { ok: boolean; old_id: string; superseded_by: string; relation_id: string; audit_event_id: string } {
  const oldRow = conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(String(oldId).trim());
  const newRow = conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(String(newId).trim());
  if (!oldRow) throw new Error(`Old memory not found: ${oldId}`);
  if (!newRow) throw new Error(`Replacement memory not found: ${newId}`);
  if (oldRow.lifecycle_status && oldRow.lifecycle_status !== 'active') {
    throw new Error(`Old memory ${oldId} is already '${String(oldRow.lifecycle_status)}' and cannot be superseded.`);
  }
  if (newRow.lifecycle_status && newRow.lifecycle_status !== 'active') {
    throw new Error(`Replacement memory ${newId} must be active (found '${String(newRow.lifecycle_status)}').`);
  }
  if ((oldRow.project_hash || '') !== (newRow.project_hash || '')) {
    throw new Error('Cannot supersede across isolated project boundaries.');
  }
  const oldKey = String(oldRow.id);
  const newKey = String(newRow.id);
  // Prevent supersession cycles (e.g. A -> B -> A).
  let cursor: Record<string, unknown> | undefined = newRow;
  const seenChain = new Set<string>([newKey]);
  while (cursor && typeof cursor.superseded_by === 'string' && cursor.superseded_by) {
    if (cursor.superseded_by === oldKey) {
      throw new Error(`Supersession cycle detected between ${oldKey} and ${newKey}.`);
    }
    if (seenChain.has(cursor.superseded_by)) break;
    seenChain.add(cursor.superseded_by);
    cursor = conn.prepare('SELECT id, superseded_by FROM persona_memories WHERE id = ?').get(cursor.superseded_by);
  }
  const now = new Date().toISOString();
  conn.prepare(`
    UPDATE persona_memories
    SET lifecycle_status = 'superseded', superseded_by = ?, valid_until = ?, updated_at = ?
    WHERE id = ?
  `).run(newKey, now, now, oldKey);

  const updatedOld = conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(oldKey);
  const relationId = _insertSupersedesEdge(conn, {
    sourceId: newKey,
    targetId: oldKey,
    evidenceRef: evidenceRef || reason || 'supersedes',
    actor,
    existingRow: oldRow
  });
  const auditId = recordAuditEvent(conn, {
    memoryId: oldKey,
    action: 'superseded',
    actor,
    reason: reason || `Superseded by ${newKey}`,
    evidenceRef: evidenceRef || newKey,
    previousState: _snapshotRow(oldRow),
    newState: _snapshotRow(updatedOld),
    projectHash: String(oldRow.project_hash || ''),
    sessionId: String(oldRow.session_id || '')
  });
  return { ok: true, old_id: oldKey, superseded_by: newKey, relation_id: relationId, audit_event_id: auditId };
}

function supersedeMemory({
  oldId,
  newId = null,
  newContent = null,
  reason = '',
  actor = 'system',
  evidenceRef = '',
  dbPath = null
}: {
  oldId?: string | number | null;
  newId?: string | number | null;
  newContent?: string | null;
  reason?: string;
  actor?: string;
  evidenceRef?: string;
  dbPath?: DbOrPath;
}): Record<string, unknown> {
  if (!oldId) throw new Error('oldId is required.');
  if (!newId && newContent) {
    return correctMemory({ id: oldId, newContent, reason, actor, evidenceRef, dbPath });
  }
  if (!newId) throw new Error('Either newId or newContent is required to supersede a memory.');
  if (String(oldId).trim() === String(newId).trim()) throw new Error('A memory cannot supersede itself.');

  const conn = projects.getDb(dbPath);
  try {
    projects.initMemoryTables(conn);
    const tx = conn.transaction(() => _executeSupersede(conn, { oldId, newId, reason, actor, evidenceRef }));
    return tx();
  } finally {
    conn.close();
  }
}

function withdrawMemory({
  id,
  status = 'withdrawn',
  reason = '',
  actor = 'system',
  evidenceRef = '',
  dbPath = null
}: {
  id?: string | number | null;
  status?: string;
  reason?: string;
  actor?: string;
  evidenceRef?: string;
  dbPath?: DbOrPath;
}): { ok: boolean; found: boolean; id: string; lifecycle_status?: string; audit_event_id?: string } {
  if (!id || !String(id).trim()) throw new Error('Memory id is required.');
  const targetStatus = ['withdrawn', 'invalidated', 'archived'].includes(status) ? status : 'withdrawn';
  const idStr = String(id).trim();
  const conn = projects.getDb(dbPath);
  try {
    projects.initMemoryTables(conn);
    const tx = conn.transaction(() => {
      const existing = conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(idStr);
      if (!existing) return { ok: false, found: false, id: idStr };
      const exId = String(existing.id);
      const now = new Date().toISOString();
      conn.prepare('UPDATE persona_memories SET lifecycle_status = ?, valid_until = ?, updated_at = ? WHERE id = ?')
        .run(targetStatus, now, now, exId);
      const updated = conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(exId);
      const auditId = recordAuditEvent(conn, {
        memoryId: exId,
        action: targetStatus,
        actor,
        reason: reason || `Marked as ${targetStatus}`,
        evidenceRef,
        previousState: _snapshotRow(existing),
        newState: _snapshotRow(updated),
        projectHash: String(existing.project_hash || ''),
        sessionId: String(existing.session_id || '')
      });
      return { ok: true, found: true, id: exId, lifecycle_status: targetStatus, audit_event_id: auditId };
    });
    return tx();
  } finally {
    conn.close();
  }
}

function verifyMemory({
  id,
  verificationStatus = 'confirmed',
  actor = 'system',
  evidenceRef = '',
  confidence = 1.0,
  dbPath = null
}: {
  id?: string | number | null;
  verificationStatus?: string;
  actor?: string;
  evidenceRef?: string;
  confidence?: number;
  dbPath?: DbOrPath;
}): { ok: boolean; id: string; verification_status: string; confidence: number; audit_event_id: string } {
  if (!id) throw new Error('Memory id is required.');
  const nextVerif = VALID_VERIFICATION_STATUSES.has(verificationStatus) ? verificationStatus : 'confirmed';
  const nextConf = Number.isFinite(Number(confidence)) ? Math.max(0, Math.min(1, Number(confidence))) : 1.0;
  const conn = projects.getDb(dbPath);
  try {
    projects.initMemoryTables(conn);
    const tx = conn.transaction(() => {
      const existing = conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(String(id).trim());
      if (!existing) throw new Error(`Memory not found: ${id}`);
      const exId = String(existing.id);
      const now = new Date().toISOString();
      const evRef = evidenceRef || '';
      conn.prepare(`
        UPDATE persona_memories
        SET verification_status = ?, confidence = ?, last_verified_at = ?,
            source_ref = CASE WHEN ? != '' THEN ? ELSE source_ref END, updated_at = ?
        WHERE id = ?
      `).run(nextVerif, nextConf, now, evRef, evRef, now, exId);
      const updated = conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(exId);
      const auditId = recordAuditEvent(conn, {
        memoryId: exId,
        action: 'verified',
        actor,
        reason: `Verification status set to ${nextVerif}`,
        evidenceRef,
        previousState: _snapshotRow(existing),
        newState: _snapshotRow(updated),
        projectHash: String(existing.project_hash || ''),
        sessionId: String(existing.session_id || '')
      });
      return { ok: true, id: exId, verification_status: nextVerif, confidence: nextConf, audit_event_id: auditId };
    });
    return tx();
  } finally {
    conn.close();
  }
}

function _applyRestoreSnapshot(conn: Database, prev: Record<string, unknown>, now: string): Record<string, unknown> | null {
  const prevId = String(prev.id || '');
  if (prev.project_hash) {
    const pHash = String(prev.project_hash);
    conn.prepare(`
      INSERT OR IGNORE INTO projects (project_hash, project_path, project_name, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(pHash, pHash, path.basename(pHash), now, now);
  }
  const existing = conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(prevId);
  if (existing) {
    conn.prepare(`
      UPDATE persona_memories
      SET content = ?, title = ?, tags = ?, importance = ?, domain = ?,
          source_type = ?, source_ref = ?, creator_agent = ?, confidence = ?,
          verification_status = ?, lifecycle_status = ?, superseded_by = ?,
          valid_until = ?, salience = ?, metadata_json = ?, embedding = NULL, updated_at = ?
      WHERE id = ?
    `).run(
      String(prev.content || ''), String(prev.title || ''), String(prev.tags || ''), Number(prev.importance || 1),
      String(prev.domain || 'persona'), String(prev.source_type || 'agent'), String(prev.source_ref || ''),
      String(prev.creator_agent || prev.agent_name || ''), Number(prev.confidence ?? 1.0),
      String(prev.verification_status || 'confirmed'), String(prev.lifecycle_status || 'active'),
      (prev.superseded_by as string | null) || null, String(prev.valid_until || ''), Number(prev.salience ?? 1.0),
      String(prev.metadata_json || '{}'), now, prevId
    );
    return existing;
  }
  conn.prepare(`
    INSERT INTO persona_memories (
      id, project_hash, session_id, agent_name, memory_type, title, content, tags, importance,
      domain, source_type, source_ref, creator_agent, confidence, verification_status,
      lifecycle_status, superseded_by, valid_from, valid_until, last_verified_at,
      access_count, salience, metadata_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    prevId, (prev.project_hash as string | null) || null, String(prev.session_id || ''), String(prev.agent_name || 'sannin'),
    String(prev.memory_type || 'rule'), String(prev.title || ''), String(prev.content || ''), String(prev.tags || ''),
    Number(prev.importance || 1), String(prev.domain || 'persona'), String(prev.source_type || 'agent'),
    String(prev.source_ref || ''), String(prev.creator_agent || prev.agent_name || ''), Number(prev.confidence ?? 1.0),
    String(prev.verification_status || 'confirmed'), String(prev.lifecycle_status || 'active'),
    (prev.superseded_by as string | null) || null, String(prev.valid_from || prev.created_at || now),
    String(prev.valid_until || ''), String(prev.last_verified_at || now), Number(prev.access_count || 0),
    Number(prev.salience ?? 1.0), String(prev.metadata_json || '{}'), String(prev.created_at || now), now
  );
  return null;
}

function _executeRestoreAudit(
  conn: Database,
  { eventId, actor, reason }: { eventId: string | number; actor: string; reason: string }
): { ok: boolean; memory_id: string; restored_from_event: string; audit_event_id: string } {
  const ev = conn.prepare('SELECT * FROM memory_audit_events WHERE id = ?').get(String(eventId).trim());
  if (!ev) throw new Error(`Audit event not found: ${eventId}`);
  if (!ev.reversible) throw new Error(`Audit event ${eventId} is not marked reversible.`);
  if (ev.reverted_at) throw new Error(`Audit event ${eventId} was already reverted at ${String(ev.reverted_at)}.`);

  const prev = _parseAuditJson(ev.previous_state, 'previous_state');
  if (!prev || !prev.id || !prev.content) {
    throw new Error(`Audit event ${eventId} has no restorable previous_state snapshot.`);
  }
  const evId = String(ev.id);
  const prevId = String(prev.id);
  const now = new Date().toISOString();
  const existing = _applyRestoreSnapshot(conn, prev, now);

  conn.prepare('UPDATE memory_audit_events SET reverted_at = ? WHERE id = ?').run(now, evId);
  const restoreAuditId = recordAuditEvent(conn, {
    memoryId: prevId,
    action: 'restored',
    actor,
    reason: reason || `Reverted ${evId}`,
    evidenceRef: evId,
    previousState: _snapshotRow(existing),
    newState: prev,
    projectHash: String(prev.project_hash || ''),
    sessionId: String(prev.session_id || '')
  });
  return { ok: true, memory_id: prevId, restored_from_event: evId, audit_event_id: restoreAuditId };
}

function restoreMemoryFromAudit(
  eventId: string | number | null | undefined,
  { actor = 'system', reason = 'restored_from_audit', dbPath = null }: { actor?: string; reason?: string; dbPath?: DbOrPath } = {}
): { ok: boolean; memory_id: string; restored_from_event: string; audit_event_id: string } {
  if (!eventId) throw new Error('eventId is required.');
  const conn = projects.getDb(dbPath);
  try {
    projects.initMemoryTables(conn);
    const tx = conn.transaction(() => _executeRestoreAudit(conn, { eventId, actor, reason }));
    return tx();
  } finally {
    conn.close();
  }
}

function getMemoryHistory(
  memoryId: string | number | null | undefined,
  { dbPath = null }: { dbPath?: DbOrPath } = {}
): {
  memory: Record<string, unknown> | null;
  audit_events: Record<string, unknown>[];
  supersession_chain: Array<{ id: unknown; title: unknown; lifecycle_status: unknown; updated_at: unknown }>;
} {
  if (!memoryId) return { memory: null, audit_events: [], supersession_chain: [] };
  const conn = projects.getDb(dbPath);
  try {
    projects.initMemoryTables(conn);
    const id = String(memoryId).trim();
    const memory = conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(id) || null;
    const events = conn.prepare('SELECT * FROM memory_audit_events WHERE memory_id = ? ORDER BY created_at ASC, rowid ASC').all(id);

    const chain: Array<{ id: unknown; title: unknown; lifecycle_status: unknown; updated_at: unknown }> = [];
    const visited = new Set([id]);
    let cur = memory;
    while (cur && typeof cur.superseded_by === 'string' && cur.superseded_by && !visited.has(cur.superseded_by) && chain.length < 20) {
      visited.add(cur.superseded_by);
      const next = conn.prepare('SELECT * FROM persona_memories WHERE id = ?').get(cur.superseded_by);
      if (!next) break;
      chain.push({ id: next.id, title: next.title, lifecycle_status: next.lifecycle_status, updated_at: next.updated_at });
      cur = next;
    }

    return {
      memory: memory ? _snapshotRow(memory) : null,
      audit_events: events.map((e) => ({
        ...e,
        previous_state: _parseAuditJson(e.previous_state, 'previous_state') || {},
        new_state: _parseAuditJson(e.new_state, 'new_state') || {}
      })),
      supersession_chain: chain
    };
  } finally {
    conn.close();
  }
}

export = {
  VALID_DOMAINS,
  VALID_VERIFICATION_STATUSES,
  VALID_LIFECYCLE_STATUSES,
  recordAuditEvent,
  correctMemory,
  supersedeMemory,
  withdrawMemory,
  verifyMemory,
  restoreMemoryFromAudit,
  getMemoryHistory
};
