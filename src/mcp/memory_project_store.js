'use strict';

const personaMemory = require('../persona_memory');
const { getWorkspaceRoot } = require('./runtime_state');

const RECALL_NOISE_TYPES = ['flow_skill', 'checkpoint', 'lg_checkpoint', 'lg_write', 'workflow_progress'];

function formatBoundedMemories(mems) {
  return (mems || []).map(m => ({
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
    content: m.content && m.content.length > 300 ? m.content.substring(0, 300) + '...' : m.content,
    updated_at: m.updated_at
  }));
}

function getProjectContext(projectPath = null, sessionId = null) {
  const pPath = projectPath || getWorkspaceRoot() || process.cwd();
  const cd = require('./client_detection');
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
      ? profile.context_summary.substring(0, 500) + '...'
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

function saveProjectContext(projectPath = null, contextSummary = '', techStack = null, sessionId = null) {
  const pPath = projectPath || getWorkspaceRoot() || process.cwd();
  const cd = require('./client_detection');
  const sess = sessionId || cd.getActiveSessionId(pPath);
  const pHash = personaMemory.saveOrUpdateProject(pPath, contextSummary, techStack);
  return JSON.stringify({
    status: 'saved',
    project_hash: pHash,
    project_path: pPath,
    session_id: sess
  });
}

function queryProjectMemory(query = '', projectPath = null, agentName = null, memoryType = null, ...rest) {
  let [limit = 5, sessionId = null] = rest;
  if (memoryType && typeof memoryType === 'object') {
    const o = memoryType;
    query = o.query ?? query;
    projectPath = o.projectPath || o.project_path || projectPath;
    agentName = o.agentName || o.agent_name || agentName;
    memoryType = o.memoryType || o.memory_type || null;
    limit = o.limit ?? limit;
    sessionId = o.sessionId || o.session_id || sessionId;
  }
  const pPath = projectPath || getWorkspaceRoot() || process.cwd();
  const cd = require('./client_detection');
  const sess = sessionId || cd.getActiveSessionId(pPath);
  const effLimit = Math.min(Math.max(parseInt(limit, 10) || 5, 1), 10);
  const mems = personaMemory.queryMemories({
    agentName,
    query,
    memoryType,
    excludeMemoryTypes: memoryType ? null : RECALL_NOISE_TYPES,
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

module.exports = {
  getProjectContext,
  saveProjectContext,
  queryProjectMemory
};
