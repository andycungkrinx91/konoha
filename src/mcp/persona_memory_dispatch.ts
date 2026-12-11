'use strict';

/**
 * src/mcp/persona_memory_dispatch.ts — Dispatcher for persona memory and SOUL MCP tools.
 */

import { personaMemory } from '@konoha/domain';
const runtimeState = require('@konoha/kernel') as typeof import('@konoha/kernel');
const clientDetection = require('./client_detection') as typeof import('./client_detection');

interface PersonaDispatchArgs {
  agent_name?: string;
  agent?: string;
  content?: string;
  action?: string;
  target_id?: string;
  reason?: string;
  title?: string;
  source_ref?: string;
  source_type?: string;
  memory_type?: string;
  tags?: string;
  importance?: string | number;
  domain?: string;
  verification_status?: string;
  confidence?: number;
  project_path?: string;
  session_id?: string;
  query?: string;
  confirmed_only?: boolean;
  include_inactive?: boolean;
  all_sessions?: boolean;
  allSessions?: boolean;
  limit?: string | number;
  id?: string;
  raw?: boolean;
}

type MemRecord = Record<string, unknown> & {
  id?: unknown; agent_name?: unknown; memory_type?: unknown; domain?: unknown;
  verification_status?: unknown; lifecycle_status?: unknown; confidence?: unknown;
  source_type?: unknown; source_ref?: unknown; title?: unknown; content?: unknown;
  updated_at?: unknown;
};

function _defaultBoundPersonaMemories(mems: unknown): MemRecord[] {
  return ((mems as MemRecord[]) || []).map((m) => ({
    id: m.id,
    agent_name: m.agent_name,
    memory_type: m.memory_type,
    domain: m.domain || 'persona',
    verification_status: m.verification_status || 'confirmed',
    lifecycle_status: m.lifecycle_status || 'active',
    confidence: m.confidence ?? 1.0,
    source_type: m.source_type || 'agent',
    source_ref: m.source_ref || '',
    title: m.title,
    content: m.content && String(m.content).length > 300
      ? runtimeState.slicePreservingHeadMiddleTail(String(m.content), 300, { markerLabel: 'truncated' })
      : m.content,
    updated_at: m.updated_at
  }));
}

function _queryOrList<TOpts>(
  fn: (opts: TOpts) => unknown,
  verb: string,
  opts: TOpts,
  agentHeader: string | null,
  boundFn: (mems: unknown) => unknown[]
): string {
  try {
    const mems = fn(opts);
    const bounded = boundFn(mems);
    return JSON.stringify({
      ...(agentHeader ? { agent: agentHeader } : {}),
      count: bounded.length,
      memories: bounded
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return JSON.stringify({ error: `Failed to ${verb} memories: ${msg}` });
  }
}

/**
 * Handles persona memory CRUD/correction/withdrawal and SOUL retrieval tools.
 */
function dispatchPersonaMemory(
  toolName: string,
  args: PersonaDispatchArgs,
  agent: string | null,
  boundPersonaMemories: (mems: unknown) => unknown[] = _defaultBoundPersonaMemories
): string | null {
  if (toolName === 'save_persona_memory') {
    const targetAgent = args.agent_name || agent;
    const content = args.content || '';
    const action = args.action || 'create';
    if (action === 'withdraw' && args.target_id) {
      try {
        return JSON.stringify(personaMemory.withdrawMemory({
          id: args.target_id, reason: args.reason || content, actor: targetAgent || agent
        }));
      } catch (e) {
        return JSON.stringify({ error: `Failed to withdraw memory: ${e instanceof Error ? e.message : String(e)}` });
      }
    }
    if (action === 'correct' && args.target_id) {
      if (!content) return JSON.stringify({ error: 'content is required to correct a memory.' });
      try {
        return JSON.stringify(personaMemory.correctMemory({
          id: args.target_id, newContent: content, title: args.title, reason: args.reason || '',
          actor: targetAgent || agent, evidenceRef: args.source_ref || '', sourceType: args.source_type
        }));
      } catch (e) {
        return JSON.stringify({ error: `Failed to correct memory: ${e instanceof Error ? e.message : String(e)}` });
      }
    }
    if (!targetAgent || !content) return JSON.stringify({ error: 'agent_name and content are required.' });
    try {
      const parsedImportance = Math.min(Math.max(parseInt(String(args.importance ?? 1), 10) || 1, 1), 10);
      const saved = personaMemory.remember({
        agentName: targetAgent, content, title: args.title || '', memoryType: args.memory_type || 'rule',
        tags: args.tags || '', importance: parsedImportance,
        domain: args.domain, sourceType: args.source_type || 'agent', sourceRef: args.source_ref || '',
        creatorAgent: targetAgent, verificationStatus: args.verification_status,
        confidence: args.confidence,
        projectPath: args.project_path || runtimeState.getWorkspaceRoot(), sessionId: args.session_id
      });
      return JSON.stringify({
        status: 'saved', id: saved.id, agent: targetAgent,
        domain: saved.domain, verification_status: saved.verification_status, lifecycle_status: saved.lifecycle_status
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return JSON.stringify({ error: `Failed to save memory: ${msg}` });
    }
  }
  if (toolName === 'query_persona_memory') {
    const targetAgent = args.agent_name || agent;
    const projectPath = args.project_path || runtimeState.getWorkspaceRoot();
    const effLimit = Math.min(Math.max(parseInt(String(args.limit ?? 5), 10) || 5, 1), 10);
    return _queryOrList(personaMemory.queryMemories, 'query', {
      agentName: targetAgent, query: args.query || '', memoryType: args.memory_type,
      domain: args.domain, confirmedOnly: Boolean(args.confirmed_only), includeInactive: Boolean(args.include_inactive),
      excludeDomains: args.domain ? undefined : ['shared_task'],
      projectPath, sessionId: args.session_id || clientDetection.getActiveSessionId(projectPath),
      allSessions: Boolean(args.all_sessions || args.allSessions), limit: effLimit
    }, targetAgent, boundPersonaMemories);
  }
  if (toolName === 'list_persona_memories') {
    const projectPath = args.project_path || runtimeState.getWorkspaceRoot();
    const effLimit = Math.min(Math.max(parseInt(String(args.limit ?? 10), 10) || 10, 1), 20);
    return _queryOrList(personaMemory.listMemories, 'list', {
      agentName: args.agent_name, memoryType: args.memory_type,
      domain: args.domain, confirmedOnly: Boolean(args.confirmed_only), includeInactive: Boolean(args.include_inactive),
      excludeDomains: args.domain ? undefined : ['shared_task'],
      projectPath, sessionId: args.session_id || clientDetection.getActiveSessionId(projectPath),
      allSessions: Boolean(args.all_sessions || args.allSessions), limit: effLimit
    }, null, boundPersonaMemories);
  }
  if (toolName === 'delete_persona_memory') {
    if (!args.id) return JSON.stringify({ error: 'Memory id is required.' });
    try {
      const deleted = personaMemory.deleteMemory(args.id);
      return JSON.stringify({ status: deleted ? 'deleted' : 'not_found', id: args.id });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return JSON.stringify({ error: `Failed to delete memory: ${msg}` });
    }
  }
  if (toolName === 'get_soul') {
    const agentName = args.agent_name || args.agent || null;
    const projectPath = args.project_path || runtimeState.getWorkspaceRoot();
    const raw = Boolean(args.raw);
    try {
      const soul = personaMemory.getSoul({ agentName, projectPath, raw });
      return raw ? (soul.raw_markdown || '') : JSON.stringify(soul);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return JSON.stringify({ error: `Failed to load soul: ${msg}` });
    }
  }
  return null;
}

export = { dispatchPersonaMemory };
