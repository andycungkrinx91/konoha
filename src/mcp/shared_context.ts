'use strict';

/**
 * src/mcp/shared_context.ts
 *
 * Cross-agent live task context. A specialist's `report_from_agent` finding is
 * persisted once (reusing `persona_memories`, no new table, no second index) and
 * then handed to sibling specialists at spawn time so they do not re-derive work
 * another agent already did.
 *
 * Scoping: `source_ref` carries the task id, `domain` separates these rows from
 * persona/project knowledge, and `memory_type='finding'` keeps them out of
 * knowledge queries that filter by type.
 */

import path = require('path');
import type WorkflowCommonMod = require('./workflow_common');
import type PersonaItemsMod = require('@konoha/domain');

const SC_DOMAIN = 'shared_task';
const SC_MEMORY_TYPE = 'finding';
const SC_MAX_ITEMS = 5;
const SC_SNIPPET_CHARS = 320;
const SC_MAX_BYTES = 700;
// A block smaller than this cannot carry the header plus one useful finding.
const SC_MIN_LINE_BYTES = 80;

interface ResolveTaskIdInput {
  taskDir?: string;
  workflowStatus?: { task_id?: unknown; root_task_id?: unknown; [key: string]: unknown } | null;
  explicit?: string;
}

interface RecordFindingOptions {
  agent?: string;
  agentName?: string;
  taskId?: string;
  status?: string;
  summary?: string;
  learnings?: unknown[];
  filesCreated?: unknown[];
  filesModified?: unknown[];
  projectPath?: string;
  sessionId?: string;
  verified?: boolean;
}

interface SharedMemoryRow {
  id: string;
  agent_name?: string;
  content?: string;
  metadata_json?: string;
  verification_status?: string;
}

interface SharedContextEntry {
  agent: string;
  status: string;
  summary: string;
  files: number;
  unverified: boolean;
}

interface ReadSharedContextOptions {
  agentName?: string;
  taskId?: string;
  projectPath?: string;
  sessionId?: string;
  excludeAgent?: string;
  limit?: unknown;
}

function _normAgent(name: unknown): string {
  return String(name || '').toLowerCase().trim().replace(/^mcp_/, '').replace(/_/g, '-');
}

/**
 * Root task identity shared by every agent in one workflow. Slices carry their
 * own `task_id`, so keying on the dispatch id would scope context to a single
 * slice and defeat reuse; the root id is what all siblings have in common.
 */
function resolveTaskId({ taskDir = '', workflowStatus = null, explicit = '' }: ResolveTaskIdInput = {}): string {
  const explicitId = String(explicit || '').trim();
  if (explicitId) return explicitId;
  let status = workflowStatus;
  if (!status && taskDir) {
    try {
      const wc: typeof WorkflowCommonMod = require('./workflow_common');
      status = wc.loadWorkflowStatus(taskDir);
    } catch (_) {
      status = null;
    }
  }
  const root = status && (status.task_id || status.root_task_id);
  if (root) return String(root);
  return taskDir ? path.basename(String(taskDir)) : '';
}

function _clip(text: unknown, max: number): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, Math.max(0, max - 1))}…` : clean;
}

function _fileCount(filesCreated: unknown, filesModified: unknown): number {
  return (Array.isArray(filesCreated) ? filesCreated.length : 0) + (Array.isArray(filesModified) ? filesModified.length : 0);
}

/**
 * Record (or replace) one agent's finding for a task. A re-report for the same
 * (task, agent) supersedes the previous row instead of appending, so the shared
 * block never accumulates stale duplicates.
 */
function recordFinding(options: RecordFindingOptions = {}): string | null {
  const agent = _normAgent(options.agent || options.agentName);
  const taskId = String(options.taskId || '').trim();
  if (!agent || !taskId) return null;

  const personaMemory: typeof PersonaItemsMod = require('@konoha/domain');
  const status = String(options.status || 'completed').trim();
  const summary = _clip(options.summary, SC_SNIPPET_CHARS);
  if (!summary) return null;
  const extractLearningText = (entry: unknown): string => {
    if (typeof entry === 'string') return entry.trim();
    if (entry && typeof entry === 'object' && typeof (entry as { content?: unknown }).content === 'string') {
      return String((entry as { content: string }).content).trim();
    }
    return '';
  };
  const learnings = Array.isArray(options.learnings)
    ? options.learnings.map(extractLearningText).filter(Boolean)
    : [];
  const files = _fileCount(options.filesCreated, options.filesModified);
  const content = _clip(
    `${agent} · ${status} · ${summary}${files > 0 ? ` · files=${files}` : ''}${learnings.length > 0 ? ` · learnings=${_clip(learnings.join('; '), 120)}` : ''}`,
    SC_SNIPPET_CHARS
  );

  const scope = { agentName: agent, taskId, projectPath: options.projectPath, sessionId: options.sessionId };
  for (const prior of _recallFindings(scope, 20)) {
    if (prior.agent_name !== agent) continue;
    if (prior.content === content) return prior.id;
    try { personaMemory.deleteMemory(prior.id); } catch (_) { /* best effort */ }
  }

  return personaMemory.saveMemory({
    agentName: agent,
    content,
    title: `shared:${taskId}:${agent}`,
    memoryType: SC_MEMORY_TYPE,
    domain: SC_DOMAIN,
    sourceType: 'agent',
    sourceRef: taskId,
    creatorAgent: agent,
    projectPath: options.projectPath,
    sessionId: options.sessionId,
    confidence: options.verified === false ? 0.6 : 1.0,
    verificationStatus: options.verified === false ? 'unverified' : 'confirmed',
    importance: 2,
    metadata: {
      task_id: taskId,
      status,
      files,
      learnings: learnings.slice(0, 3).map((l) => _clip(l, 160))
    }
  });
}

function _isSharedMemoryRow(val: unknown): val is SharedMemoryRow {
  return Boolean(val && typeof val === 'object' && typeof (val as { id?: unknown }).id === 'string');
}

function _recallFindings(
  { agentName, taskId, projectPath, sessionId }: ReadSharedContextOptions = {},
  limit = SC_MAX_ITEMS
): SharedMemoryRow[] {
  try {
    const personaMemory: typeof PersonaItemsMod = require('@konoha/domain');
    const rows = personaMemory.queryMemories({
      agentName: agentName || 'all',
      memoryType: SC_MEMORY_TYPE,
      domain: SC_DOMAIN,
      sourceRef: taskId,
      projectPath,
      sessionId,
      allSessions: true,
      limit
    });
    return Array.isArray(rows) ? rows.filter(_isSharedMemoryRow) : [];
  } catch (_) {
    return [];
  }
}

/** Sibling findings for this task, caller excluded, newest first. */
function readSharedContext(options: ReadSharedContextOptions = {}): SharedContextEntry[] {
  const excludeAgent = _normAgent(options.excludeAgent);
  const limit = Math.min(Math.max(parseInt(String(options.limit ?? SC_MAX_ITEMS), 10) || SC_MAX_ITEMS, 1), 20);
  return _recallFindings(options, limit + 1)
    .filter((row) => row && row.agent_name !== excludeAgent)
    .slice(0, limit)
    .map((row) => {
      let meta: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(row.metadata_json || '{}');
        if (parsed && typeof parsed === 'object') meta = parsed as Record<string, unknown>;
      } catch (_) {
        meta = {};
      }
      return {
        agent: _normAgent(row.agent_name),
        status: String(meta.status || 'reported'),
        summary: _clip(String(row.content || '').replace(/^[^·]*·\s*[^·]*·\s*/, ''), 200),
        files: Number(meta.files || 0),
        unverified: row.verification_status === 'unverified'
      };
    });
}

/** Prompt block for sibling findings, or '' when the task has none yet. */
function formatSharedContextBlock(rows: readonly SharedContextEntry[], maxBytes = SC_MAX_BYTES): string {
  if (!Array.isArray(rows) || rows.length === 0) return '';
  const cap = Number(maxBytes) > 0 ? Math.min(Number(maxBytes), SC_MAX_BYTES) : 0;
  const header = '### Shared Task Context (do not re-derive)';
  const headerBytes = Buffer.byteLength(header, 'utf8') + 1;
  if (cap < headerBytes + SC_MIN_LINE_BYTES) return '';
  const lines: string[] = [];
  let bytes = headerBytes;
  for (const row of rows) {
    const line = `- @${row.agent} (${row.status}${row.unverified ? ', unverified' : ''}): ${row.summary}${row.files > 0 ? ` · files=${row.files}` : ''}`;
    const lineBytes = Buffer.byteLength(line, 'utf8') + 1;
    if (bytes + lineBytes > cap) break;
    lines.push(line);
    bytes += lineBytes;
  }
  if (lines.length === 0) return '';
  return `${header}\n${lines.join('\n')}`;
}

export = {
  SC_DOMAIN,
  SC_MEMORY_TYPE,
  SC_MAX_ITEMS,
  SC_MAX_BYTES,
  SC_MIN_LINE_BYTES,
  resolveTaskId,
  recordFinding,
  readSharedContext,
  formatSharedContextBlock
};
