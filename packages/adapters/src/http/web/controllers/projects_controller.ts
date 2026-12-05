'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dbFacade as db, type KernelSqliteDatabaseInstance as Database, swallow } from '@konoha/kernel';
import type { personaMemory } from '@konoha/domain';
import { requireHostModule } from '../../../host_bridges.js';
import { sendSafeError, sendJson, resolveSdlcProjectPath, parseBody, isDeleteConfirmed } from './common';
import type { BroadcastEventFn } from './sdlc_controller';

export interface ProjectRouteDescriptor {
  pathname: string;
  method: string;
  parsedUrl: URL;
}

export interface WorkspaceEntry {
  workspace_root: string;
  project_name: string;
  project_hash: string;
  framework: string;
  styling: string;
  package_manager: string;
  last_active_at: string;
  clients: string[];
  client: string;
}

type PersonaMemoryMod = typeof personaMemory;

function _decodeParam(res: ServerResponse, raw: string, label: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch (_) {
    sendJson(res, 400, { error: `Malformed URL parameter (${label})` });
    return null;
  }
}

function _processWorkspaceRow(
  r: Record<string, unknown>,
  workspaceMap: Map<string, WorkspaceEntry>,
  personaMemory: PersonaMemoryMod,
  conn: Database | null = null
): void {
  const rawRoot = r.workspace_root;
  if (!rawRoot || typeof rawRoot !== 'string') return;
  let pRoot: string = rawRoot;
  try { pRoot = path.resolve(path.normalize(pRoot)); } catch (_) { /* ignore */ }
  const normKey = process.platform === 'win32' ? pRoot.toLowerCase() : pRoot;
  const clientName = String(r.client || 'generic').toLowerCase();
  const lastActive = String(r.last_active_at || '');

  if (!workspaceMap.has(normKey)) {
    let prof = (personaMemory.getProjectProfile as (p: string, c?: unknown) => Record<string, unknown> | null)(pRoot, conn);
    if (!prof && fs.existsSync(pRoot)) {
      const pHash = (personaMemory.saveOrUpdateProject as (p: string, desc: string, meta: unknown, c?: unknown) => string)(pRoot, '', null, conn);
      prof = (personaMemory.getProjectProfile as (p: string, c?: unknown) => Record<string, unknown> | null)(pHash, conn);
    }
    workspaceMap.set(normKey, {
      workspace_root: pRoot,
      project_name: String(prof?.project_name || path.basename(pRoot)),
      project_hash: String(prof?.project_hash || ''),
      framework: String(prof?.framework || 'General'),
      styling: String(prof?.styling || 'CSS'),
      package_manager: String(prof?.package_manager || 'pnpm'),
      last_active_at: lastActive,
      clients: [clientName],
      client: clientName
    });
  } else {
    const existing = workspaceMap.get(normKey);
    if (!existing) return;
    if (!existing.clients.includes(clientName)) existing.clients.push(clientName);
    if (new Date(lastActive) > new Date(existing.last_active_at)) {
      existing.last_active_at = lastActive;
    }
    existing.client = existing.clients.join(', ');
  }
}

function collectActiveWorkspaces(personaMemory: PersonaMemoryMod): WorkspaceEntry[] {
  const activeWorkspaces: WorkspaceEntry[] = [];
  try {
    const conn = db.getConnection(null, false);
    try {
      const rows = conn.prepare(`
        SELECT client, workspace_root, MAX(last_active_at) AS last_active_at
        FROM active_sessions
        WHERE workspace_root IS NOT NULL AND workspace_root != 'unknown' AND workspace_root != ''
        GROUP BY client, workspace_root
        ORDER BY last_active_at DESC
        LIMIT 25
      `).all();
      const workspaceMap = new Map<string, WorkspaceEntry>();
      for (const r of rows) _processWorkspaceRow(r, workspaceMap, personaMemory, conn);
      activeWorkspaces.push(...workspaceMap.values());
    } finally {
      conn.close();
    }
  } catch (err) {
    swallow(err, 'projects_controller:collectActiveWorkspaces');
  }
  return activeWorkspaces;
}

function resolveTargetProjectPath(initialPath: string | null | undefined, activeWorkspaces: WorkspaceEntry[]): string {
  if (initialPath?.trim()) return initialPath;
  if (activeWorkspaces.length > 0) return activeWorkspaces[0].workspace_root;
  try {
    const wsRoot = requireHostModule<{ getWorkspaceRoot?: () => string }>('mcp/runtime_state')?.getWorkspaceRoot?.();
    if (wsRoot && fs.existsSync(wsRoot)) return wsRoot;
  } catch (err) {
    swallow(err, 'projects_controller:getWorkspaceRoot');
  }
  return process.cwd();
}

function _handleGetActiveProjects(res: ServerResponse, parsedUrl: URL): true {
  try {
    const rawQueryPath = parsedUrl.searchParams.get('path');
    let validatedQueryPath: string | null = null;
    if (rawQueryPath !== null && rawQueryPath.trim() !== '') {
      validatedQueryPath = resolveSdlcProjectPath(rawQueryPath);
      if (!validatedQueryPath) {
        return sendJson(res, 400, { error: 'path must be an existing directory inside your home directory' });
      }
    }
    const { personaMemory } = require('@konoha/domain');
    const activeWorkspaces = collectActiveWorkspaces(personaMemory);
    const targetPath = validatedQueryPath || resolveTargetProjectPath(null, activeWorkspaces);

    let profile = personaMemory.getProjectProfile(targetPath);
    if (!profile && fs.existsSync(targetPath)) {
      const pHash = personaMemory.saveOrUpdateProject(targetPath, '', null);
      profile = personaMemory.getProjectProfile(pHash);
    }
    const mems = personaMemory.listMemories({ projectPath: targetPath, allSessions: true, limit: 50 });
    return sendJson(res, 200, { profile: profile || {}, memories: mems || [], active_workspaces: activeWorkspaces });
  } catch (err) {
    return sendSafeError(res, err, 'projects#fail');
  }
}

async function handleProjectRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  route: ProjectRouteDescriptor,
  broadcastEvent: BroadcastEventFn
): Promise<boolean> {
  const { pathname, method, parsedUrl } = route;
  const { personaMemory } = require('@konoha/domain');
  if (method === 'GET' && pathname === '/api/v1/projects') {
    try { return sendJson(res, 200, { projects: personaMemory.listProjects(50) || [] }); } catch (err) { return sendSafeError(res, err, 'projects#fail'); }
  }
  if (method === 'GET' && (pathname === '/api/v1/projects/current' || pathname === '/api/v1/projects/active')) {
    return _handleGetActiveProjects(res, parsedUrl);
  }
  if (method === 'POST' && pathname === '/api/v1/projects') {
    try {
      const body = await parseBody(req);
      const rawPath = body.projectPath || body.project_path || process.cwd();
      const safePath = resolveSdlcProjectPath(rawPath);
      if (!safePath) {
        return sendJson(res, 400, { error: 'projectPath must be an existing directory inside your home directory' });
      }
      const techStack = body.techStack && typeof body.techStack === 'object' ? (body.techStack as Record<string, unknown>) : null;
      const hash = personaMemory.saveOrUpdateProject(safePath, String(body.contextSummary || ''), techStack);
      broadcastEvent('projects_updated', { action: 'update', hash, path: safePath });
      return sendJson(res, 200, { ok: true, project_hash: hash, project_path: safePath });
    } catch (err) { return sendSafeError(res, err, 'projects#fail'); }
  }
  if (method === 'DELETE' && pathname.startsWith('/api/v1/projects/') && pathname.includes('/memories/')) {
    try {
      const parts = pathname.split('/');
      const projectHash = _decodeParam(res, parts[4] || '', 'project_hash');
      if (projectHash === null) return true;
      const memId = _decodeParam(res, parts[6] || '', 'memory_id');
      if (memId === null) return true;
      if (!memId) return sendJson(res, 400, { error: 'Memory ID is required' });
      const deleted = Boolean(personaMemory.deleteMemory(memId));
      if (!deleted) return sendJson(res, 404, { ok: false, deleted: false, error: 'Memory not found' });
      broadcastEvent('projects_updated', { action: 'memory_delete', hash: projectHash, memId });
      broadcastEvent('persona_updated', { action: 'delete', id: memId });
      return sendJson(res, 200, { ok: true, deleted, id: memId, project_hash: projectHash });
    } catch (err) { return sendSafeError(res, err, 'projects#fail'); }
  }
  if (method === 'POST' && ((pathname.startsWith('/api/v1/projects/') && pathname.endsWith('/prune')) || pathname === '/api/v1/projects/prune')) {
    try {
      const body = await parseBody(req);
      const parts = pathname.split('/');
      let projectHash: string;
      if (pathname !== '/api/v1/projects/prune') {
        const decoded = _decodeParam(res, parts[4] || '', 'project_hash');
        if (decoded === null) return true;
        projectHash = decoded;
      } else {
        projectHash = String(body.projectHash || body.projectPath || process.cwd());
      }
      const result = personaMemory.pruneProjectMemories(projectHash, body);
      broadcastEvent('projects_updated', { action: 'prune', ...result });
      broadcastEvent('persona_updated', { action: 'prune', ...result });
      return sendJson(res, 200, { ok: true, ...result });
    } catch (err) { return sendSafeError(res, err, 'projects#fail'); }
  }
  if (method === 'DELETE' && (pathname === '/api/v1/projects' || pathname === '/api/v1/projects/')) {
    try {
      if (!(await isDeleteConfirmed(req, parsedUrl))) return sendJson(res, 400, { error: 'Confirmation required: body must contain { confirm: true } to delete all projects' });
      const result = personaMemory.pruneAllProjects({ keepCurrent: parsedUrl.searchParams.get('keepCurrent') === 'true', currentHash: parsedUrl.searchParams.get('currentHash') || '' });
      broadcastEvent('projects_updated', { action: 'prune_all', ...result });
      return sendJson(res, 200, { ok: true, ...result });
    } catch (err) { return sendSafeError(res, err, 'projects#fail'); }
  }
  if (method === 'DELETE' && pathname.startsWith('/api/v1/projects/')) {
    try {
      if (!(await isDeleteConfirmed(req, parsedUrl))) return sendJson(res, 400, { error: 'Confirmation required: request must provide ?confirm=true or body { confirm: true } to delete project' });
      const hash = _decodeParam(res, pathname.slice('/api/v1/projects/'.length), 'project_hash');
      if (hash === null) return true;
      if (!hash) return sendJson(res, 400, { error: 'Project hash is required' });
      const deleted = personaMemory.deleteProject(hash);
      if (!deleted) return sendJson(res, 404, { ok: false, error: 'Project not found' });
      broadcastEvent('projects_updated', { action: 'delete', hash });
      return sendJson(res, 200, { ok: true, hash });
    } catch (err) { return sendSafeError(res, err, 'projects#fail'); }
  }
  return false;
}

export { collectActiveWorkspaces, resolveTargetProjectPath, handleProjectRoutes };
