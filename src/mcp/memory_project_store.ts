'use strict';

import { personaMemory } from '@konoha/domain';
const runtimeState = require('@konoha/kernel') as typeof import('@konoha/kernel');
import type ClientDetectionMod = require('./client_detection');

const RECALL_NOISE_TYPES: readonly string[] = ['flow_skill', 'checkpoint', 'lg_checkpoint', 'lg_write', 'workflow_progress'];

interface BoundedMemoryItem {
  id: unknown;
  agent_name: unknown;
  memory_type: unknown;
  domain?: string;
  verification_status?: string;
  lifecycle_status?: string;
  confidence?: unknown;
  source_type?: string;
  source_ref?: string;
  title: unknown;
  content: unknown;
  updated_at: unknown;
}

interface QueryProjectMemoryOptions {
  query?: string;
  projectPath?: string | null;
  project_path?: string | null;
  agentName?: string | null;
  agent_name?: string | null;
  memoryType?: string | null;
  memory_type?: string | null;
  limit?: number;
  sessionId?: string | null;
  session_id?: string | null;
}

type TechStackInput = Parameters<typeof personaMemory.saveOrUpdateProject>[2];

function formatBoundedMemories(mems: unknown): BoundedMemoryItem[] {
  if (!Array.isArray(mems)) return [];
  return mems.map((item) => {
    const m = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const rawContent = typeof m.content === 'string' ? m.content : null;
    const domain = (typeof m.domain === 'string' && m.domain && m.domain !== 'persona') ? m.domain : undefined;
    const verif = (typeof m.verification_status === 'string' && m.verification_status && m.verification_status !== 'confirmed') ? m.verification_status : undefined;
    const lifecycle = (typeof m.lifecycle_status === 'string' && m.lifecycle_status && m.lifecycle_status !== 'active') ? m.lifecycle_status : undefined;
    const conf = (typeof m.confidence === 'number' && m.confidence !== 1.0) ? m.confidence : undefined;
    const srcType = (typeof m.source_type === 'string' && m.source_type && m.source_type !== 'agent') ? m.source_type : undefined;
    const srcRef = (typeof m.source_ref === 'string' && m.source_ref) ? m.source_ref : undefined;
    return {
      id: m.id,
      agent_name: m.agent_name,
      memory_type: m.memory_type,
      ...(domain ? { domain } : {}),
      ...(verif ? { verification_status: verif } : {}),
      ...(lifecycle ? { lifecycle_status: lifecycle } : {}),
      ...(conf !== undefined ? { confidence: conf } : {}),
      ...(srcType ? { source_type: srcType } : {}),
      ...(srcRef ? { source_ref: srcRef } : {}),
      title: m.title,
      content: rawContent && rawContent.length > 300
        ? runtimeState.slicePreservingHeadMiddleTail(rawContent, 300, { markerLabel: 'truncated' })
        : m.content,
      updated_at: m.updated_at
    };
  });
}

function getProjectContext(projectPath: string | null = null, sessionId: string | null = null): string {
  const pPath = projectPath || runtimeState.getWorkspaceRoot() || process.cwd();
  const cd: typeof ClientDetectionMod = require('./client_detection');
  const sess = sessionId || cd.getActiveSessionId(pPath);
  let profile = personaMemory.getProjectProfile(pPath);
  if (!profile) {
    const pHash = personaMemory.saveOrUpdateProject(pPath);
    profile = personaMemory.getProjectProfile(pHash);
  }
  const mems = personaMemory.listMemories({ projectPath: pPath, sessionId: sess, limit: 5, excludeDomains: ['shared_task'] });
  const boundedMems = formatBoundedMemories(mems);
  const safeProfile = profile ? {
    ...profile,
    context_summary: profile.context_summary && profile.context_summary.length > 500
      ? runtimeState.slicePreservingHeadMiddleTail(profile.context_summary, 500, { markerLabel: 'truncated' })
      : profile.context_summary
  } : null;
  return JSON.stringify({
    status: 'ok',
    project_path: pPath,
    session_id: sess,
    profile: safeProfile,
    memories: boundedMems
  });
}

function saveProjectContext(
  projectPath: string | null = null,
  contextSummary = '',
  techStack: TechStackInput = null,
  sessionId: string | null = null
): string {
  const pPath = projectPath || runtimeState.getWorkspaceRoot() || process.cwd();
  const cd: typeof ClientDetectionMod = require('./client_detection');
  const sess = sessionId || cd.getActiveSessionId(pPath);
  const pHash = personaMemory.saveOrUpdateProject(pPath, contextSummary, techStack);
  return JSON.stringify({
    status: 'saved',
    project_hash: pHash,
    project_path: pPath,
    session_id: sess
  });
}

function queryProjectMemory(
  query = '',
  projectPath: string | null = null,
  agentName: string | null = null,
  memoryType: string | QueryProjectMemoryOptions | null = null,
  ...rest: [number?, (string | null)?]
): string {
  let [limit = 5, sessionId = null] = rest;
  let resolvedType: string | null = typeof memoryType === 'string' ? memoryType : null;
  if (memoryType && typeof memoryType === 'object') {
    const o = memoryType;
    query = o.query ?? query;
    projectPath = o.projectPath || o.project_path || projectPath;
    agentName = o.agentName || o.agent_name || agentName;
    resolvedType = o.memoryType || o.memory_type || null;
    limit = o.limit ?? limit;
    sessionId = o.sessionId || o.session_id || sessionId;
  }
  const pPath = projectPath || runtimeState.getWorkspaceRoot() || process.cwd();
  const cd: typeof ClientDetectionMod = require('./client_detection');
  const sess = sessionId || cd.getActiveSessionId(pPath);
  const effLimit = Math.min(Math.max(parseInt(String(limit), 10) || 5, 1), 10);
  const mems = personaMemory.queryMemories({
    agentName,
    query,
    memoryType: resolvedType,
    excludeMemoryTypes: resolvedType ? null : RECALL_NOISE_TYPES,
    excludeDomains: ['shared_task'],
    projectPath: pPath,
    sessionId: sess,
    limit: effLimit
  });
  const boundedMems = formatBoundedMemories(mems);
  return JSON.stringify({
    status: 'ok',
    project_path: pPath,
    session_id: sess,
    count: boundedMems.length,
    memories: boundedMems
  });
}

export = {
  getProjectContext,
  saveProjectContext,
  queryProjectMemory
};
