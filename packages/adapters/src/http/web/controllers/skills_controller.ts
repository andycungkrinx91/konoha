'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dbFacade as db, type KernelSqliteDatabaseInstance as Database, getConfigValue } from '@konoha/kernel';
import type { personaMemory } from '@konoha/domain';
import { requireHostModule } from '../../../host_bridges.js';
import { sendSafeError, sendJson, parseBody, resolveSdlcProjectPath } from './common';
import type { BroadcastEventFn } from './sdlc_controller';
import {
  collectActiveWorkspaces,
  resolveTargetProjectPath,
  handleProjectRoutes
} from './projects_controller';

export interface SkillsRouteContext {
  broadcastEvent: BroadcastEventFn;
}

interface RouteDescriptor {
  pathname: string;
  method: string;
  parsedUrl: URL;
}

type SkillSearchRow = Record<string, unknown> & { file_path?: unknown; type?: unknown };

interface ParsedSkillChunk {
  id: unknown;
  chunk_index: unknown;
  chunk_text: unknown;
  has_embedding: boolean;
  embedding_dim: number;
  vector_sample: number[];
}

type PersonaMemoryMod = typeof personaMemory;

function _parsePositiveLimit(raw: string | null, fallback = 100, cap = 500): number {
  const parsed = parseInt(raw || String(fallback), 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, cap) : fallback;
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function _decodeSkillParam(res: ServerResponse, raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch (_) {
    sendJson(res, 400, { error: 'Malformed URL parameter' });
    return null;
  }
}

async function _handleVectorRoutes(
  res: ServerResponse,
  pathname: string,
  method: string,
  parsedUrl: URL,
  broadcastEvent: BroadcastEventFn
): Promise<boolean> {
  if (method === 'GET' && pathname === '/api/v1/vectors/stats') {
    try {
      const conn = db.getConnection(null, false);
      let totalChunks = 0;
      let totalEmbedded = 0;
      let skillsCount = 0;
      try {
        totalChunks = (conn.prepare('SELECT count(*) as c FROM skill_chunks').get() as { c?: number } | undefined)?.c ?? 0;
        totalEmbedded = (conn.prepare('SELECT count(*) as c FROM skill_chunks WHERE embedding IS NOT NULL').get() as { c?: number } | undefined)?.c ?? 0;
        skillsCount = (conn.prepare('SELECT count(DISTINCT skill_name) as c FROM skill_chunks').get() as { c?: number } | undefined)?.c ?? 0;
      } finally {
        conn.close();
      }
      return sendJson(res, 200, {
        model: 'IBM Granite Multilingual (384-dim)',
        dimension: 384,
        total_chunks: totalChunks,
        embedded_chunks: totalEmbedded,
        vectorized_skills: skillsCount,
        reranker: 'Neural Cross-Encoder (MS MARCO MiniLM) + Reciprocal Rank Fusion (RRF, k=60)'
      });
    } catch (err) {
      return sendSafeError(res, err, 'skills#fail');
    }
  }

  if (method === 'POST' && (pathname === '/api/v1/skills/reembed' || pathname === '/api/v1/vectors/reembed')) {
    try {
      const { vectorSearch } = require('@konoha/kernel');
      const conn = db.getConnection(null, false);
      try {
        const force = parsedUrl.searchParams.get('force') !== '0';
        const chunks = await vectorSearch.backfillAllEmbeddings(conn, force);
        broadcastEvent('skills_updated', { action: 'reembed', chunks });
        return sendJson(res, 200, {
          ok: true,
          vectorized_chunks: chunks,
          message: `Neural vector embedding successfully completed for ${chunks} chunks.`
        });
      } finally {
        conn.close();
      }
    } catch (err) {
      return sendSafeError(res, err, 'skills#fail');
    }
  }
  return false;
}

function _querySkillsByType(conn: Database, type: string, limit: number): Record<string, unknown>[] {
  const sql = 'SELECT name, skill_name, type, tags, file_path, byte_size, line_count FROM skills WHERE type = ? ORDER BY name ASC LIMIT ?';
  let rows = conn.prepare(sql).all(type, limit * 2) as Record<string, unknown>[];
  if (type === 'documentation' && rows.length === 0) {
    try {
      const { migrateReferences } = require('@konoha/domain') as { migrateReferences: { _migrateDocumentation: (c: unknown, b: boolean) => void } };
      migrateReferences._migrateDocumentation(conn, false);
      rows = conn.prepare(sql).all(type, limit * 2) as Record<string, unknown>[];
    } catch (_) { /* best-effort */ }
  }
  return rows;
}

async function _handleGetSkills(res: ServerResponse, parsedUrl: URL): Promise<true> {
  const q = (parsedUrl.searchParams.get('q') || '').trim();
  const type = (parsedUrl.searchParams.get('type') || '').trim();
  const projectPath = (parsedUrl.searchParams.get('project_path') || '').trim() || null;
  const limit = _parsePositiveLimit(parsedUrl.searchParams.get('limit'), 100, 500);
  const { isPathVisible } = requireHostModule<{ isPathVisible: (p: string, projectPath?: string | null) => boolean }>('mcp/runtime_state');
  let conn: Database | null = null;
  try {
    conn = db.getConnection(null, false);
    const visibleRow = (row: SkillSearchRow): boolean => isPathVisible(String(row.file_path ?? ''), projectPath);
    if (q) {
      const { vectorSearch } = require('@konoha/kernel');
      let results: SkillSearchRow[] = await vectorSearch.findSkillHybrid(conn, q, { topK: limit * 2 }) as SkillSearchRow[];
      if (Array.isArray(results)) {
        results = results.filter(visibleRow);
        if (type) results = results.filter((row) => row.type === type);
        results = results.slice(0, limit);
      }
      return sendJson(res, 200, results);
    }
    if (type) {
      const rows = _querySkillsByType(conn, type, limit).filter(visibleRow).slice(0, limit);
      return sendJson(res, 200, rows.map((row) => ({ ...row, engine: 'all', score: 1.0, similarity: null })));
    }
    const allRows = (conn.prepare(
      'SELECT name, skill_name, type, tags, file_path, byte_size, line_count FROM skills ORDER BY name ASC LIMIT ?'
    ).all(limit * 2) as SkillSearchRow[]).filter(visibleRow).slice(0, limit);
    return sendJson(res, 200, allRows.map((row) => ({ ...row, engine: 'all', score: 1.0, similarity: null })));
  } catch (err) {
    return sendSafeError(res, err, 'skills#fail');
  } finally {
    if (conn) conn.close();
  }
}

async function _handleInstallSkill(req: IncomingMessage, res: ServerResponse, broadcastEvent: BroadcastEventFn): Promise<true> {
  try {
    const body = await parseBody(req);
    let repoUrl = String(body.repo_url || body.repoUrl || '').trim();
    const skillName = String(body.skill_name || body.skillName || body.name || '').trim();
    const nameOrUrl = String(body.name_or_url || repoUrl || skillName || '').trim();

    if (!nameOrUrl) return sendJson(res, 400, { error: 'Missing skill name or repository URL.' });

    if (repoUrl && !repoUrl.startsWith('https://') && !repoUrl.startsWith('git@') && !repoUrl.startsWith('http://') && !repoUrl.startsWith('file://')) {
      if (repoUrl.includes('/') && !repoUrl.includes(' ')) repoUrl = `${String(getConfigValue('github_url'))}/${repoUrl}`;
    }

    const skillManager = requireHostModule<any>('skill_manager');
    const installedPath = (repoUrl && skillName)
      ? await skillManager.addSkillDirect(repoUrl, skillName)
      : await skillManager.addSkill(nameOrUrl, skillName || undefined);

    broadcastEvent('skills_updated', { action: 'install', name: skillName || nameOrUrl });
    return sendJson(res, 200, { ok: true, skill_name: skillName || nameOrUrl, installed_path: installedPath || null });
  } catch (err) {
    const msg = errMessage(err);
    const isGuardianBlock = msg.includes('BLOCKED by Guardian');
    if (isGuardianBlock) {
      // A guardian refusal is actionable: the caller must change what it asked for.
      return sendJson(res, 422, { ok: false, error: msg, guardian_blocked: true });
    }
    return sendSafeError(res, err, 'skills#guardian', { ok: false, guardian_blocked: false });
  }
}

function _skillsWriteRoot(): string {
  try {
    const { personaMemory } = require('@konoha/domain');
    const projectRoot = resolveTargetProjectPath(null, collectActiveWorkspaces(personaMemory as PersonaMemoryMod));
    const projectSkills = path.join(projectRoot, '.agents', 'skills');
    if (projectRoot && fs.existsSync(projectSkills)) return projectSkills;
  } catch (_) { /* fall through to the global mirror */ }
  return path.join(os.homedir(), '.agents', 'skills');
}

function _skillDirFor(name: string): string | null {
  if (typeof name !== 'string' || !/^[a-z0-9_-]+$/.test(name)) return null;
  const root = _skillsWriteRoot();
  const dir = path.join(root, name);
  return dir.startsWith(root + path.sep) ? dir : null;
}

function _writeNewSkillFile(
  name: string,
  description: string,
  tags: string,
  content: string
): { targetDir: string; targetFile: string } {
  const tagsList = tags ? tags.split(',').map((t) => t.trim()).filter(Boolean) : [];
  let fullContent = '---\n' + `name: ${name}\n` + `description: ${description}\n`;
  if (tagsList.length > 0) {
    fullContent += 'tags:\n' + tagsList.map((t) => `  - ${t}\n`).join('');
  }
  fullContent += '---\n\n' + `# ${name.replace(/-/g, ' ').replace(/\b\w/g, (l) => l.toUpperCase())}\n\n` + (content || `${description}\n`);

  const targetDir = path.join(_skillsWriteRoot(), name);

  fs.mkdirSync(targetDir, { recursive: true });
  const targetFile = path.join(targetDir, 'SKILL.md');
  fs.writeFileSync(targetFile, fullContent, 'utf8');
  return { targetDir, targetFile };
}

async function _handleCreateSkill(req: IncomingMessage, res: ServerResponse, broadcastEvent: BroadcastEventFn): Promise<true> {
  try {
    const body = await parseBody(req);
    const name = String(body.name || '').trim().toLowerCase();
    const description = String(body.description || '').trim();
    if (!name || !/^[a-z0-9_-]+$/.test(name)) {
      return sendJson(res, 400, { error: 'Invalid skill name. Only lowercase letters, numbers, hyphens, and underscores are allowed.' });
    }
    if (!description) return sendJson(res, 400, { error: 'Skill description is required.' });

    const { targetDir, targetFile } = _writeNewSkillFile(
      name,
      description,
      String(body.tags || '').trim(),
      String(body.content || '').trim()
    );

    const { migrate } = require('@konoha/domain');
    const conn = db.getConnection(null, false);
    let migrated = 0;
    try {
      migrated = migrate.migrateSkill(conn, name, false, path.dirname(targetDir));
    } finally {
      conn.close();
    }

    let embedded = false;
    let embedError: string | null = null;
    const embedAgent = String(body.embed_agent || body.embedAgent || '').trim();
    if (embedAgent) {
      try {
        const skillManager = requireHostModule<any>('skill_manager');
        embedded = skillManager.embedSkillInAgent(name, embedAgent);
      } catch (embedErr) {
        embedError = errMessage(embedErr);
        process.stderr.write(`[skills_controller] embedSkillInAgent(${name}, ${embedAgent}) failed: ${embedError}\n`);
      }
    }

    broadcastEvent('skills_updated', { action: 'create', name });
    return sendJson(res, 201, {
      ok: true,
      name,
      file_path: targetFile,
      migrated: migrated > 0,
      embedded_in: embedded ? embedAgent : null,
      ...(embedError ? { embed_error: embedError } : {})
    });
  } catch (err) {
    return sendSafeError(res, err, 'skills#fail');
  }
}

async function _handleEmbedSkillInAgent(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  broadcastEvent: BroadcastEventFn
): Promise<true> {
  try {
    const isEmbed = pathname.endsWith('/embed');
    const skillName = _decodeSkillParam(res, pathname.split('/')[4] || '');
    if (skillName === null) return true;
    const body = await parseBody(req);
    const agentName = String(body.agent || body.agent_name || '').trim();
    if (!agentName) return sendJson(res, 400, { error: 'Agent name is required' });

    const skillManager = requireHostModule<any>('skill_manager');
    const result = isEmbed ? skillManager.embedSkillInAgent(skillName, agentName) : skillManager.unembedSkillFromAgent(skillName, agentName);
    broadcastEvent('skills_updated', { action: isEmbed ? 'embed' : 'unembed', skill: skillName, agent: agentName });
    return sendJson(res, 200, { ok: true, skill: skillName, agent: agentName, [isEmbed ? 'embedded' : 'unembedded']: result });
  } catch (err) {
    return sendSafeError(res, err, 'skills#fail');
  }
}

function _parseSkillChunks(conn: Database, skillName: string): ParsedSkillChunk[] {
  const chunkRows = conn.prepare('SELECT id, chunk_index, chunk_text, embedding FROM skill_chunks WHERE skill_name = ? ORDER BY chunk_index ASC').all(skillName) as Array<Record<string, unknown>>;
  return chunkRows.map((c) => {
    let vectorSample: number[] = [];
    const emb = Buffer.isBuffer(c.embedding) ? c.embedding : null;
    if (emb && emb.length >= 20) {
      const f32 = new Float32Array(emb.buffer, emb.byteOffset, Math.min(8, Math.floor(emb.byteLength / 4)));
      vectorSample = Array.from(f32).map((v) => Number(v.toFixed(4)));
    }
    return {
      id: c.id,
      chunk_index: c.chunk_index,
      chunk_text: c.chunk_text,
      has_embedding: Boolean(emb),
      embedding_dim: emb ? Math.floor(emb.byteLength / 4) : 0,
      vector_sample: vectorSample
    };
  });
}

function _handleGetSingleSkill(res: ServerResponse, pathname: string): true {
  const skillName = _decodeSkillParam(res, pathname.slice('/api/v1/skills/'.length));
  if (skillName === null) return true;
  try {
    const conn = db.getConnection(null, false);
    try {
      const skill = conn.prepare('SELECT * FROM skills WHERE name = ?').get(skillName);
      if (!skill) return sendJson(res, 404, { error: 'Skill not found' });
      const chunks = _parseSkillChunks(conn, skillName);
      return sendJson(res, 200, { ...skill, chunks, chunks_count: chunks.length });
    } finally {
      conn.close();
    }
  } catch (err) {
    return sendSafeError(res, err, 'skills#fail');
  }
}

function _handleDeleteSingleSkill(res: ServerResponse, pathname: string, broadcastEvent: BroadcastEventFn): true {
  try {
    const skillName = _decodeSkillParam(res, pathname.slice('/api/v1/skills/'.length));
    if (skillName === null) return true;
    const skillManager = requireHostModule<any>('skill_manager');
    try {
      skillManager.removeSkill(skillName);
    } catch (rmErr) {
      process.stderr.write(`[skills_controller] removeSkill(${skillName}) failed: ${errMessage(rmErr)}\n`);
    }
    const projectDir = _skillDirFor(skillName);
    if (projectDir) fs.rmSync(projectDir, { recursive: true, force: true });
    const conn = db.getConnection(null, false);
    try {
      conn.prepare('DELETE FROM skill_chunks WHERE skill_name = ?').run(skillName);
      conn.prepare('DELETE FROM skills WHERE name = ? OR skill_name = ?').run(skillName, skillName);
    } finally {
      conn.close();
    }
    broadcastEvent('skills_updated', { action: 'delete', name: skillName });
    return sendJson(res, 200, { ok: true, name: skillName });
  } catch (err) {
    return sendSafeError(res, err, 'skills#fail');
  }
}

async function _handleSkillRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  route: RouteDescriptor,
  broadcastEvent: BroadcastEventFn
): Promise<boolean> {
  const { pathname, method, parsedUrl } = route;
  if (method === 'GET' && pathname === '/api/v1/skills') {
    return await _handleGetSkills(res, parsedUrl);
  }
  if (method === 'GET' && pathname === '/api/v1/skills/registry') {
    const q = (parsedUrl.searchParams.get('q') || '').trim();
    if (!q) return sendJson(res, 200, { results: [] });
    try {
      const skillManager = requireHostModule<any>('skill_manager');
      const results = await skillManager.searchRegistry(q);
      return sendJson(res, 200, { results: Array.isArray(results) ? results : [] });
    } catch (err) {
      return sendSafeError(res, err, 'skills#fail');
    }
  }
  if (method === 'POST' && pathname === '/api/v1/skills/install') {
    return await _handleInstallSkill(req, res, broadcastEvent);
  }
  if (method === 'POST' && pathname === '/api/v1/skills') {
    return await _handleCreateSkill(req, res, broadcastEvent);
  }
  if (method === 'POST' && pathname === '/api/v1/skills/reindex') {
    try {
      const { migrate } = require('@konoha/domain');
      const result = await migrate.runMigration({ rebuildEmbeddings: true });
      broadcastEvent('skills_updated', { action: 'reindex' });
      return sendJson(res, 200, {
        ok: Boolean(result && result.ok !== false),
        indexed: result ? result.indexed : 0
      });
    } catch (err) {
      return sendSafeError(res, err, 'skills#fail');
    }
  }
  if (method === 'POST' && pathname.startsWith('/api/v1/skills/') && (pathname.endsWith('/embed') || pathname.endsWith('/unembed'))) {
    return await _handleEmbedSkillInAgent(req, res, pathname, broadcastEvent);
  }
  if (method === 'GET' && pathname.startsWith('/api/v1/skills/')) {
    return _handleGetSingleSkill(res, pathname);
  }
  if (method === 'DELETE' && pathname.startsWith('/api/v1/skills/')) {
    return _handleDeleteSingleSkill(res, pathname, broadcastEvent);
  }
  return false;
}

function _handleGetSoul(res: ServerResponse, parsedUrl: URL): true {
  try {
    const { personaMemory } = require('@konoha/domain');
    const agentFilter = parsedUrl.searchParams.get('agent') || null;
    const raw = parsedUrl.searchParams.get('raw') === 'true';
    const rawProject = parsedUrl.searchParams.get('project') || null;
    const projectPath = rawProject ? resolveSdlcProjectPath(rawProject) : null;
    if (rawProject && !projectPath) {
      return sendJson(res, 400, { error: 'Project directory must be an existing directory within home directory.' });
    }
    const soul = personaMemory.getSoul({ agentName: agentFilter, projectPath, raw });
    if (raw) {
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
      res.end((soul as { raw_markdown?: string }).raw_markdown || '');
      return true;
    }
    return sendJson(res, 200, { ok: true, soul });
  } catch (err) {
    return sendSafeError(res, err, 'skills#fail');
  }
}

async function _handlePersonaRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  route: RouteDescriptor,
  broadcastEvent: BroadcastEventFn
): Promise<boolean> {
  const { pathname, method, parsedUrl } = route;
  if (method === 'GET' && pathname === '/api/v1/soul') return _handleGetSoul(res, parsedUrl);

  const { personaMemory } = require('@konoha/domain');
  if (method === 'GET' && pathname === '/api/v1/persona') {
    try {
      const agentFilter = parsedUrl.searchParams.get('agent') || null;
      const memoryType = parsedUrl.searchParams.get('type') || null;
      const search = parsedUrl.searchParams.get('search') || null;
      const projectPath = parsedUrl.searchParams.get('projectPath') || parsedUrl.searchParams.get('project_path') || null;
      const limit = _parsePositiveLimit(parsedUrl.searchParams.get('limit'), 100, 500);
      const rawMemories = search
        ? personaMemory.queryMemories({ agentName: agentFilter || 'global', query: search, memoryType: memoryType || undefined, excludeMemoryTypes: memoryType ? undefined : ['flow_skill'], projectPath, allSessions: true, limit })
        : personaMemory.listMemories({ agentName: agentFilter, memoryType: memoryType || undefined, excludeMemoryTypes: memoryType ? undefined : ['flow_skill'], projectPath, allSessions: true, limit });
      const memories = Array.isArray(rawMemories) ? rawMemories : [];
      return sendJson(res, 200, { memories, total: memories.length });
    } catch (err) { return sendSafeError(res, err, 'skills#fail'); }
  }
  if (method === 'POST' && pathname === '/api/v1/persona') {
    try {
      const body = await parseBody(req);
      if (body.action === 'correct' && body.targetId && body.newContent) {
        const resCorrect = personaMemory.correctMemory({
          id: String(body.targetId),
          newContent: String(body.newContent),
          title: typeof body.title === 'string' ? body.title : undefined,
          reason: String(body.reason || ''),
          actor: String(body.actor || body.agentName || 'web'),
          evidenceRef: String(body.evidenceRef || body.sourceRef || '')
        });
        broadcastEvent('persona_updated', { action: 'correct', id: resCorrect.new_id });
        return sendJson(res, 200, resCorrect);
      }
      if (!body.agentName || !body.content) return sendJson(res, 400, { error: 'Missing required fields: agentName, content' });
      let safeProjectPath: string | null = null;
      if (typeof body.projectPath === 'string' && body.projectPath.trim()) {
        safeProjectPath = resolveSdlcProjectPath(body.projectPath);
        if (!safeProjectPath) {
          return sendJson(res, 400, { error: 'Project directory must be an existing directory within home directory.' });
        }
      }
      const saved = personaMemory.remember({
        agentName: String(body.agentName),
        content: String(body.content),
        title: String(body.title || ''),
        memoryType: String(body.memoryType || 'rule'),
        tags: String(body.tags || ''),
        importance: _parsePositiveLimit(String(body.importance ?? 1), 1, 10),
        domain: typeof body.domain === 'string' ? body.domain : undefined,
        sourceType: String(body.sourceType || 'agent'),
        sourceRef: String(body.sourceRef || ''),
        verificationStatus: typeof body.verificationStatus === 'string' ? body.verificationStatus : undefined,
        projectPath: safeProjectPath
      });
      broadcastEvent('persona_updated', { action: 'create', id: saved.id, agent: body.agentName });
      return sendJson(res, 201, { id: saved.id, ok: true, provenance: saved.provenance });
    } catch (err) { return sendSafeError(res, err, 'skills#fail'); }
  }
  if (method === 'DELETE' && pathname.startsWith('/api/v1/persona/')) {
    try {
      const memId = _decodeSkillParam(res, pathname.slice('/api/v1/persona/'.length));
      if (memId === null) return true;
      if (!memId) return sendJson(res, 400, { error: 'Memory ID is required' });
      const deleted = Boolean(personaMemory.deleteMemory(memId));
      if (!deleted) return sendJson(res, 404, { ok: false, error: 'Memory not found' });
      broadcastEvent('persona_updated', { action: 'delete', id: memId });
      return sendJson(res, 200, { ok: true, id: memId });
    } catch (err) { return sendSafeError(res, err, 'skills#fail'); }
  }
  if (method === 'POST' && pathname === '/api/v1/persona/prune') {
    try {
      const body = await parseBody(req);
      const resPrune = personaMemory.pruneMemories(body);
      broadcastEvent('persona_updated', { action: 'prune', ...resPrune });
      return sendJson(res, 200, { ok: true, ...resPrune });
    } catch (err) { return sendSafeError(res, err, 'skills#fail'); }
  }
  return false;
}

async function handleSkillsRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: SkillsRouteContext,
  parsedUrl: URL,
  ...rest: [string, string]
): Promise<boolean> {
  const [pathname, method] = rest;
  const { broadcastEvent } = ctx;

  const vectorRes = await _handleVectorRoutes(res, pathname, method, parsedUrl, broadcastEvent);
  if (vectorRes !== false) return vectorRes;

  const route: RouteDescriptor = { pathname, method, parsedUrl };

  const skillRes = await _handleSkillRoutes(req, res, route, broadcastEvent);
  if (skillRes !== false) return skillRes;

  const personaRes = await _handlePersonaRoutes(req, res, route, broadcastEvent);
  if (personaRes !== false) return personaRes;

  const projectRes = await handleProjectRoutes(req, res, route, broadcastEvent);
  if (projectRes !== false) return projectRes;

  return false;
}

export { handleSkillsRoutes };
