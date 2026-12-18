'use strict';

/**
 * src/mcp/client_detection.ts — Active client, agent, and session detection.
 *
 * CRITICAL INVARIANT (PLAN_REFACTOR.md Section 2):
 * Reads runtime state via runtimeState.getWorkspaceRoot() and runtimeState.getActiveClient().
 * Never exports or imports mutable state by value.
 */
import fs = require('fs');
import path = require('path');
import os = require('os');
import crypto = require('crypto');
import kernel = require('@konoha/kernel');
import db = require('./db');
import type PersonaMemoryProjectsApi = require('@konoha/domain/persona_memory_projects');
import { loadWorkspacePackage } from './workspace_pkg';
const personaMemory = loadWorkspacePackage<typeof PersonaMemoryProjectsApi>('@konoha/domain/persona_memory_projects', 'domain');
const canonicalAgents = kernel;
const runtimeState = kernel;
type Database = kernel.SqliteDatabase;

type RuntimeStateMod = typeof import('@konoha/kernel');

const ANTIGRAVITY_CLI_BRAIN = path.join(runtimeState.GEMINI_DIR, 'antigravity-cli', 'brain');
const ANTIGRAVITY_IDE_BRAIN = path.join(runtimeState.GEMINI_DIR, 'antigravity-ide', 'brain');
const ANTIGRAVITY_ACP_BRAIN = path.join(runtimeState.GEMINI_DIR, 'antigravity-acp', 'brain');
const ANTIGRAVITY_BRAIN = path.join(runtimeState.GEMINI_DIR, 'antigravity', 'brain');

function _getHomeDir(): string {
  return process.env.HOME || process.env.USERPROFILE || os.homedir();
}

function _getClaudeProjectsDir(): string {
  const cfg = process.env.CLAUDE_CONFIG_DIR?.trim();
  return cfg ? path.join(path.resolve(cfg), 'projects') : path.join(_getHomeDir(), '.claude', 'projects');
}

function _getCursorProjectsDir(): string {
  return path.join(_getHomeDir(), '.cursor', 'projects');
}

function getDb(): Database {
  return db.getConnection();
}

function matchesPattern(pattern: string, entry: string): boolean {
  if (pattern.endsWith('*.jsonl') && entry.endsWith('.jsonl')) return true;
  if (pattern.endsWith('*.json') && entry.endsWith('.json')) return true;
  return Boolean(pattern.endsWith('transcript.jsonl') && entry === 'transcript.jsonl');
}

function walkEntry(full: string, entry: string, pattern: string, results: string[]): void {
  try {
    const st = fs.statSync(full);
    if (st.isDirectory()) walkDir(full, pattern, results);
    else if (st.isFile() && matchesPattern(pattern, entry)) results.push(full);
  } catch (_) { /* ignore */ }
}

function walkDir(dir: string, pattern: string, results: string[]): void {
  let entries: string[] = [];
  try { entries = fs.readdirSync(dir); } catch (_) { return; }
  for (const entry of entries) {
    walkEntry(path.join(dir, entry), entry, pattern, results);
  }
}

function globSync(pattern: string): string[] {
  const parts = pattern.split('*');
  if (parts.length === 1) {
    return fs.existsSync(pattern) ? [pattern] : [];
  }
  const baseDir = parts[0];
  if (!fs.existsSync(baseDir)) return [];
  const results: string[] = [];
  walkDir(baseDir, pattern, results);
  return results;
}

function _mapActiveClientOverride(activeOverride: string): string {
  return runtimeState.mapClientName(activeOverride) || activeOverride;
}

function detectActiveClient(): string {
  try {
    const mcpCtx = typeof runtimeState.getMcpContext === 'function' ? runtimeState.getMcpContext() : undefined;
    if (mcpCtx && mcpCtx.client) return mcpCtx.client;

    const active = runtimeState.getActiveClient();
    if (active && active !== 'unattributed' && active !== 'unknown') return active;

    return runtimeState.detectClientFromEnv(process.env);
  } catch (_) {
    return 'unattributed';
  }
}

function _isSandboxRestrictedAppData(): boolean {
  return process.env.KONOHA_TEST_SANDBOX === '1' && process.env.KONOHA_TEST_ALLOW_APPDATA !== '1';
}

function _resolveAllowedAppDataDir(): string {
  const raw = process.env.ANTIGRAVITY_APP_DATA_DIR;
  if (!raw || !raw.trim()) return '';
  const resolved = path.resolve(raw.trim());
  if (_isSandboxRestrictedAppData()) {
    const homeResolved = path.resolve(os.homedir());
    if (resolved !== homeResolved && !resolved.startsWith(homeResolved + path.sep)) {
      return '';
    }
  }
  return resolved;
}

function _resolveConvBrainDirs(convId: string): string[] {
  const dirs: string[] = [];
  const appDataDir = _resolveAllowedAppDataDir();
  if (appDataDir) dirs.push(path.join(appDataDir, 'brain', convId));
  for (const base of [ANTIGRAVITY_IDE_BRAIN, ANTIGRAVITY_CLI_BRAIN, ANTIGRAVITY_ACP_BRAIN, ANTIGRAVITY_BRAIN]) {
    const candidate = path.join(base, convId);
    if (!dirs.includes(candidate)) dirs.push(candidate);
  }
  return dirs;
}

function _extractAgentProfileFromConvDir(convDir: string): string | null {
  const profiles = require('./client_detection_profiles') as typeof import('./client_detection_profiles');
  return profiles.extractAgentProfileFromConvDir(convDir)?.agent || null;
}

function _detectOpenBotAgentFromWorkspace(): string | null {
  const profiles = require('./client_detection_profiles') as typeof import('./client_detection_profiles');
  const candidates = [runtimeState.getWorkspaceRoot(), process.cwd()];
  let openbotAgentId = '';
  for (const candidate of candidates) {
    openbotAgentId = profiles.extractOpenBotAgentIdFromPath(candidate);
    if (openbotAgentId) break;
  }
  if (!openbotAgentId) return null;

  const brainRoots: string[] = [];
  const appDataDir = _resolveAllowedAppDataDir();
  if (appDataDir) brainRoots.push(path.join(appDataDir, 'brain'));
  if (!_isSandboxRestrictedAppData() || !appDataDir) {
    for (const base of [ANTIGRAVITY_ACP_BRAIN, ANTIGRAVITY_CLI_BRAIN, ANTIGRAVITY_IDE_BRAIN, ANTIGRAVITY_BRAIN]) {
      if (!brainRoots.includes(base)) brainRoots.push(base);
    }
  }

  const matched = profiles.findOpenBotAgentTranscript(openbotAgentId, brainRoots);
  if (!matched) return null;
  _saveActiveSession(matched.transcriptPath, matched.convId);
  return matched.agent;
}

function _collectClaudeTopLevelJsonl(bDir: string): string[] {
  const found: string[] = [];
  try {
    for (const entry of fs.readdirSync(bDir)) {
      if (!entry.endsWith('.jsonl')) continue;
      const full = path.join(bDir, entry);
      try { if (fs.statSync(full).isFile()) found.push(full); } catch (_) { /* ignore */ }
    }
  } catch (_) { /* ignore */ }
  return found;
}

function _collectBrainFiles(client: string, convId: string | null | undefined): string[] {
  const profiles = require('./client_detection_profiles') as typeof import('./client_detection_profiles');
  const brainDirs: string[] = [];
  const wsRoot = runtimeState.getWorkspaceRoot();
  if (convId) {
    for (const d of _resolveConvBrainDirs(convId)) {
      if (!brainDirs.includes(d)) brainDirs.push(d);
    }
  } else if (client === 'claudecode') {
    brainDirs.push(...profiles.resolveScopedProjectBrainDirs(_getClaudeProjectsDir(), 'claudecode', wsRoot));
  } else if (client === 'cursor') {
    brainDirs.push(...profiles.resolveScopedProjectBrainDirs(_getCursorProjectsDir(), 'cursor', wsRoot));
  } else if (client === 'antigravity') {
    if (process.env.OPENBOT_AGENT_PROCESS === '1') return [];
    for (const d of [
      ...profiles.resolveScopedProjectBrainDirs(_getCursorProjectsDir(), 'cursor', wsRoot),
      ...profiles.resolveScopedProjectBrainDirs(_getClaudeProjectsDir(), 'claudecode', wsRoot),
      ANTIGRAVITY_IDE_BRAIN, ANTIGRAVITY_CLI_BRAIN, ANTIGRAVITY_ACP_BRAIN, ANTIGRAVITY_BRAIN
    ]) {
      if (!brainDirs.includes(d)) brainDirs.push(d);
    }
  } else if (!['opencode', 'commandcode', 'omp', 'codex', 'pi'].includes(client)) {
    for (const d of [
      ...profiles.resolveScopedProjectBrainDirs(_getCursorProjectsDir(), 'cursor', wsRoot),
      ...profiles.resolveScopedProjectBrainDirs(_getClaudeProjectsDir(), 'claudecode', wsRoot)
    ]) {
      if (!brainDirs.includes(d)) brainDirs.push(d);
    }
  }

  const allFiles: string[] = [];
  for (const bDir of brainDirs) {
    if (!fs.existsSync(bDir)) continue;
    if (/(?:^|[\\/])\.?claude(?:$|[\\/])/i.test(bDir)) {
      allFiles.push(..._collectClaudeTopLevelJsonl(bDir));
    } else if (/(?:^|[\\/])\.?cursor(?:$|[\\/])/i.test(bDir)) {
      allFiles.push(...globSync(path.join(bDir, '*.jsonl')));
    } else if (
      convId &&
      (bDir.endsWith(path.sep + convId) || /(?:^|[\\/])antigravity(?:-ide|-cli|-acp)?(?:$|[\\/])/i.test(bDir))
    ) {
      const p2 = path.join(bDir, '.system_generated', 'logs', 'transcript.jsonl');
      if (fs.existsSync(p2)) allFiles.push(p2);
    } else {
      allFiles.push(...globSync(path.join(bDir, '*', 'transcript.jsonl')));
    }
  }

  const existingFiles = allFiles.filter((f) => fs.existsSync(f));
  existingFiles.sort((a, b) => {
    try { return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs; } catch (_) { return 0; }
  });
  return existingFiles;
}

interface ContentBlock {
  type?: string;
  text?: string;
  name?: string;
  input?: { subagent_type?: string };
}

function extractContentFromBlocks(blocks: ContentBlock[]): { subagentType: string | null; text: string } {
  let text = '';
  let subagentType: string | null = null;
  for (const block of blocks) {
    if (block?.type === 'text') text += ' ' + (block.text || '');
    else if (block?.type === 'tool_use' && (block.name === 'Task' || block.name === 'Agent') && block.input?.subagent_type) {
      const rawSub = String(block.input.subagent_type).trim().replace(/^@+/, '').split(':').pop() || '';
      const normSub = rawSub.toLowerCase().replace(/[\s_]+/g, '-');
      if (canonicalAgents.getCanonicalAgentNames().includes(normSub) || normSub === 'orchestrator') {
        subagentType = normSub;
      }
    }
  }
  return subagentType ? { subagentType, text: '' } : { subagentType: null, text };
}

function _parseTranscriptLine(line: string): string | null {
  try {
    const data = JSON.parse(line) as { content?: string; message?: { content?: ContentBlock[] } };
    let content = data?.content || '';
    if (data?.message?.content && Array.isArray(data.message.content)) {
      const extracted = extractContentFromBlocks(data.message.content);
      if (extracted.subagentType) return extracted.subagentType;
      content = extracted.text;
    }
    if (!content) return null;

    const lower = content.toLowerCase();
    if (lower.includes('[konoha] orchestrator active') || lower.includes('[konoha] active') || lower.includes('orchestrator active')) {
      return 'orchestrator';
    }
    const match = content.match(/\[([^\]]+)\]\s+active/);
    if (match) {
      const parts = match[1].trim().split(/\s+/);
      const name = parts[parts.length - 1].toLowerCase().replace(/_/g, '-');
      if (canonicalAgents.getCanonicalAgentNames().includes(name)) return name;
      if (['antigravity', 'orchestrator'].includes(name)) return 'orchestrator';
    }
  } catch (_) { /* ignore */ }
  return null;
}

function _isDirectTranscriptFile(fpath: string): boolean {
  return (/(?:^|[\\/])agent-transcripts(?:$|[\\/])/.test(fpath) || /(?:^|[\\/])\.?claude(?:$|[\\/])/i.test(fpath)) && fpath.endsWith('.jsonl');
}

function _detectFromTranscriptFile(fpath: string, convDir: string): string | null {
  const isDirectTranscript = _isDirectTranscriptFile(fpath);
  const transcriptPath = isDirectTranscript ? fpath : path.join(convDir, '.system_generated', 'logs', 'transcript.jsonl');
  if (!fs.existsSync(transcriptPath)) return null;

  try {
    const lines = fs.readFileSync(transcriptPath, 'utf8').split(/\r?\n/).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      const detected = _parseTranscriptLine(lines[i]);
      if (detected) return detected;
    }
  } catch (_) { /* ignore */ }
  return null;
}

function resolveSessionIdForPath(fpath: string, convId: string | null | undefined): string | null {
  if (convId) return convId;
  const parts = path.normalize(fpath).split(path.sep);
  const idx = parts.indexOf('agent-transcripts');
  if (idx !== -1 && idx + 1 < parts.length) return parts[idx + 1];
  if (parts.some((p) => { const lp = p.toLowerCase(); return lp === '.claude' || lp === 'claude'; })) return path.parse(fpath).name;
  return null;
}

function computeAndSaveProjectHash(wsRoot: string): string {
  if (!wsRoot || wsRoot === 'unknown' || !fs.existsSync(wsRoot)) return '';
  try {
    const pHash = personaMemory.computeProjectHash(wsRoot) || '';
    personaMemory.saveOrUpdateProject(wsRoot);
    return pHash;
  } catch (_) {
    return '';
  }
}

function _saveActiveSession(fpath: string, convId: string | null | undefined): void {
  const sessId = resolveSessionIdForPath(fpath, convId);
  if (!sessId) return;

  let conn: Database | null = null;
  try {
    conn = getDb();
    conn.prepare(`
      CREATE TABLE IF NOT EXISTS active_sessions (
        client TEXT NOT NULL, workspace_root TEXT NOT NULL, session_id TEXT NOT NULL,
        project_hash TEXT, transcript_path TEXT, last_active_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (client, workspace_root, session_id)
      )
    `).run();

    const actClient = detectActiveClient() || 'unknown';
    const wsRoot = runtimeState.getWorkspaceRoot() || 'unknown';
    const pHash = computeAndSaveProjectHash(wsRoot);

    conn.prepare(`
      INSERT INTO active_sessions (client, workspace_root, session_id, project_hash, transcript_path, last_active_at)
      VALUES (?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(client, workspace_root, session_id) DO UPDATE SET
        last_active_at = excluded.last_active_at,
        project_hash = COALESCE(excluded.project_hash, active_sessions.project_hash),
        transcript_path = COALESCE(excluded.transcript_path, active_sessions.transcript_path)
    `).run(actClient, wsRoot, sessId, pHash, fpath);
  } catch (err) {
    process.stderr.write(`  [Warning] Failed to write active session: ${(err as Error).message}\n`);
  } finally {
    if (conn) {
      try { conn.close(); } catch (_) { /* best-effort */ }
    }
  }
}

function removeActiveSession(opts: {
  sessionId?: string | null;
  workspaceRoot?: string | null;
  taskId?: string | null;
} = {}): number {
  const sessionId = typeof opts.sessionId === 'string' ? opts.sessionId.trim() : '';
  const workspaceRoot = typeof opts.workspaceRoot === 'string' ? opts.workspaceRoot.trim() : '';
  const taskId = typeof opts.taskId === 'string' ? opts.taskId.trim() : '';
  const effectiveSessionId = sessionId || taskId;
  if (!effectiveSessionId && !workspaceRoot) return 0;

  let conn: Database | null = null;
  try {
    conn = getDb();
    const tableRow = conn.prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND name='active_sessions'`
    ).get() as { name?: string } | undefined;
    if (!tableRow?.name) return 0;

    if (effectiveSessionId && workspaceRoot) {
      const info = conn.prepare(
        `DELETE FROM active_sessions WHERE session_id = ? AND workspace_root = ?`
      ).run(effectiveSessionId, workspaceRoot) as { changes?: number };
      if ((info.changes || 0) > 0 || !taskId || taskId === effectiveSessionId) {
        return info.changes || 0;
      }
      const fallbackInfo = conn.prepare(
        `DELETE FROM active_sessions WHERE session_id = ? AND workspace_root = ?`
      ).run(taskId, workspaceRoot) as { changes?: number };
      return fallbackInfo.changes || 0;
    }

    if (effectiveSessionId) {
      const info = conn.prepare(
        `DELETE FROM active_sessions WHERE session_id = ?`
      ).run(effectiveSessionId) as { changes?: number };
      return info.changes || 0;
    }

    const info = conn.prepare(
      `DELETE FROM active_sessions WHERE workspace_root = ?`
    ).run(workspaceRoot) as { changes?: number };
    return info.changes || 0;
  } catch (err) {
    process.stderr.write(`  [Warning] Failed to remove active session: ${(err as Error).message}\n`);
    return 0;
  } finally {
    if (conn) {
      try { conn.close(); } catch (_) { /* best-effort */ }
    }
  }
}

function _detectFromSessionDb(): string | null {
  const wsRoot = runtimeState.getWorkspaceRoot();
  if (!wsRoot) return null;
  let conn: Database | null = null;
  try {
    conn = getDb();
    const row = conn.prepare(`
      SELECT session_id, transcript_path FROM active_sessions
      WHERE client = ? AND workspace_root = ?
      ORDER BY last_active_at DESC LIMIT 1
    `).get(detectActiveClient() || 'unknown', wsRoot) as { session_id?: string; transcript_path?: string } | undefined;
    if (row?.transcript_path && fs.existsSync(row.transcript_path)) {
      const lines = fs.readFileSync(row.transcript_path, 'utf8').split(/\r?\n/).filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) {
        const detected = _parseTranscriptLine(lines[i]);
        if (detected) return detected;
      }
    }
  } catch (_) { /* ignore */ } finally {
    if (conn) {
      try { conn.close(); } catch (_) { /* best-effort */ }
    }
  }
  return null;
}

function resolveConvDir(fpath: string): string {
  if (/(?:^|[\\/])agent-transcripts(?:$|[\\/])/.test(fpath)) return path.dirname(path.dirname(fpath));
  if (/(?:^|[\\/])\.?claude(?:$|[\\/])/i.test(fpath)) return path.dirname(fpath);
  return path.dirname(path.dirname(path.dirname(fpath)));
}

function _detectFromConvDirsProfile(convId: string): string | null {
  for (const convDir of _resolveConvBrainDirs(convId)) {
    if (!fs.existsSync(convDir)) continue;
    const profileAgent = _extractAgentProfileFromConvDir(convDir);
    if (!profileAgent) continue;
    const tPath = path.join(convDir, '.system_generated', 'logs', 'transcript.jsonl');
    _saveActiveSession(tPath, convId);
    return profileAgent;
  }
  return null;
}

function _resolveConvIdForActiveClient(): { client: string; convId: string | null | undefined } {
  const client = detectActiveClient();
  const activeClient = runtimeState.getActiveClient() || '';
  let convId: string | null | undefined = client === 'antigravity' ? process.env.ANTIGRAVITY_CONVERSATION_ID : null;
  const explicitClients = ['cursor', 'claudecode', 'opencode', 'commandcode', 'omp', 'codex', 'pi'];
  if (explicitClients.includes(activeClient) || explicitClients.includes(client)) {
    convId = null;
  }
  return { client, convId };
}

function detectExplicitAgent(opts: { includeSessionOverride?: boolean } = {}): string | null {
  try {
    const liveActivity = require('@konoha/kernel') as typeof import('@konoha/kernel');
    const { isCanonicalAgent, normalizeAgentName } = liveActivity;
    const envAgentRaw = process.env.KONOHA_AGENT
      || process.env.KONOHA_CHILD_AGENT
      || process.env.KONOHA_DISPATCH_AGENT
      || process.env.OPENBOT_AGENT_NAME
      || '';
    if (envAgentRaw && !liveActivity.isUnattributedAgent(envAgentRaw)) {
      const normEnv = normalizeAgentName(envAgentRaw);
      if (isCanonicalAgent(normEnv)) return normEnv;
    }

    const { convId } = _resolveConvIdForActiveClient();
    if (convId) {
      const profileDetected = _detectFromConvDirsProfile(convId);
      if (profileDetected) return profileDetected;
    }

    const openbotWorkspaceAgent = _detectOpenBotAgentFromWorkspace();
    if (openbotWorkspaceAgent) return openbotWorkspaceAgent;

    if (opts.includeSessionOverride !== false) {
      const override = liveActivity.getSessionAgentOverride();
      if (override) return override;
    }
    return null;
  } catch {
    return null;
  }
}

function detectActiveAgent(): string | null {
  try {
    const explicit = detectExplicitAgent({ includeSessionOverride: true });
    if (explicit) return explicit;

    const { client, convId } = _resolveConvIdForActiveClient();
    const existingFiles = _collectBrainFiles(client, convId);
    const visitedKeys = new Set<string>();

    for (const fpath of existingFiles) {
      const convDir = path.normalize(resolveConvDir(fpath));
      const visitKey = _isDirectTranscriptFile(fpath) ? path.normalize(fpath) : convDir;
      if (visitedKeys.has(visitKey)) continue;
      visitedKeys.add(visitKey);

      const detected = _detectFromTranscriptFile(fpath, convDir);
      if (detected) {
        _saveActiveSession(fpath, convId);
        return detected;
      }
      if (visitedKeys.size >= 15) break;
    }

    const dbDetected = _detectFromSessionDb();
    if (dbDetected) return dbDetected;

    process.stderr.write('[mcp konoha] detect_active_agent: no agent detected, returning null\n');
    return null;
  } catch (e) {
    process.stderr.write(`[mcp konoha] detect_active_agent: fatal error: ${(e as Error).message}\n`);
    return null;
  }
}

function _sessionIdFromEnv(curClient: string): string {
  return runtimeState.resolveSessionIdForClientEnv(curClient, process.env);
}

function getActiveSessionId(workspaceRoot: string | null = null, client: string | null = null): string {
  const requestedRaw = client ? (runtimeState.mapClientName(client) || client.trim()) : null;
  const activeClient = runtimeState.getActiveClient();
  try {
    const rt = require('@konoha/kernel') as RuntimeStateMod;
    if (rt.getActiveSessionId) {
      const explicit = rt.getActiveSessionId();
      if (explicit && (!requestedRaw || !activeClient || requestedRaw === activeClient)) return explicit;
    }
  } catch (_) { /* intentional best-effort fallback */ }

  const curClient = requestedRaw
    || (activeClient && activeClient !== 'unattributed' ? activeClient : '')
    || detectActiveClient()
    || '';
  const envSess = _sessionIdFromEnv(curClient);
  if (envSess) return envSess;

  let conn: Database | null = null;
  try {
    conn = getDb();
    const ws = workspaceRoot || runtimeState.getWorkspaceRoot() || 'unknown';
    const cl = curClient || 'unknown';
    let pHash = '';
    try {
      pHash = ws !== 'unknown' ? personaMemory.computeProjectHash(ws) : '';
    } catch (_) { /* ignore */ }
    const row = conn.prepare(`
      SELECT session_id FROM active_sessions
      WHERE client = ? AND (workspace_root = ? OR (project_hash != '' AND project_hash = ?))
      ORDER BY last_active_at DESC LIMIT 1
    `).get(cl, ws, pHash || '') as { session_id?: string } | undefined;
    if (row && row.session_id) return row.session_id;
  } catch (_) { /* ignore */ } finally {
    if (conn) {
      try { conn.close(); } catch (_) { /* intentional best-effort fallback */ }
    }
  }
  return '';
}

function _pickNonPlaceholderClient(...candidates: unknown[]): string {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const trimmed = candidate.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (lower === 'unattributed' || lower === 'unknown') continue;
    return trimmed;
  }
  return '';
}

function getKonohaTmpRoot(
  projectPath: string | null = null,
  sessionId: string | null = null,
  clientOverride: string | null = null
): string {
  const client = _pickNonPlaceholderClient(
    clientOverride,
    runtimeState.getActiveClient(),
    detectActiveClient()
  ) || 'unknown';
  const pPath = projectPath || runtimeState.getWorkspaceRoot() || process.cwd();
  const pHash = personaMemory.computeProjectHash(pPath) || 'global';
  let sess = sessionId || '';
  if (!sess) {
    try {
      sess = getActiveSessionId(pPath, client);
    } catch (_) { /* ignore */ }
  }
  if (!sess) sess = 'default';

  try {
    const target = path.join(runtimeState.KONOHA_DIR, 'tmp', client, pHash, sess);
    fs.mkdirSync(target, { recursive: true });
    const probe = path.join(target, '.write_probe');
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return target;
  } catch (_) { /* ignore */ }

  const fallback = path.join(os.tmpdir(), `konoha-${client}-${pHash}-${sess}`);
  try {
    fs.mkdirSync(fallback, { recursive: true });
    return fallback;
  } catch (_) {
    return os.tmpdir();
  }
}

const SESSION_TURNS = new Map<string, number>();
const SESSION_TURN_LAST_ACCESS = new Map<string, number>();
const SESSION_IDLE_RESET_SECONDS = 30 * 60;

function getSessionKey(projectPath: string | null = null, sessionId: string | null = null): string {
  const rawPath = projectPath || runtimeState.getWorkspaceRoot() || process.cwd();
  let pPath = rawPath;
  try {
    pPath = path.resolve(rawPath);
    if (fs.existsSync(pPath)) {
      pPath = fs.realpathSync(pPath);
    }
  } catch (_) { /* ignore */ }
  let pHash = '';
  try {
    pHash = personaMemory.computeProjectHash(pPath);
  } catch (_) { /* ignore */ }
  if (!pHash) {
    pHash = crypto.createHash('sha256').update(String(pPath), 'utf8').digest('hex').substring(0, 12);
  }
  const client = _pickNonPlaceholderClient(runtimeState.getActiveClient(), detectActiveClient()) || 'universal';
  const sess = sessionId || getActiveSessionId(pPath, client) || 'default';
  return `${client}:${pHash}:${sess}`;
}

function getAndIncrementSessionTurn(sessionKey: string): number {
  const now = Date.now() / 1000;
  const last = SESSION_TURN_LAST_ACCESS.get(sessionKey);
  if (last !== undefined && (now - last) > SESSION_IDLE_RESET_SECONDS) {
    SESSION_TURNS.set(sessionKey, 0);
  }
  SESSION_TURN_LAST_ACCESS.set(sessionKey, now);
  const current = (SESSION_TURNS.get(sessionKey) || 0) + 1;
  SESSION_TURNS.set(sessionKey, current);
  return current;
}

function resolveDetectedSpawnClient(client: unknown, fallback = 'universal'): string {
  if (typeof client !== 'string') return fallback;
  const trimmed = client.trim();
  if (!trimmed || trimmed.toLowerCase() === 'unattributed') return fallback;
  return trimmed;
}

function pickRawClient(candidates: unknown = []): string {
  if (!Array.isArray(candidates)) {
    return typeof candidates === 'string' ? candidates.trim() : '';
  }
  let fallback = '';
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      const trimmed = candidate.trim();
      const lower = trimmed.toLowerCase();
      if (lower !== 'unattributed' && lower !== 'unknown') return trimmed;
      if (!fallback) fallback = trimmed;
    }
  }
  return fallback;
}

function resolveFirstSpawnClient(candidates: unknown = [], fallback = 'universal'): string {
  return resolveDetectedSpawnClient(pickRawClient(candidates), fallback);
}

export = {
  detectActiveClient,
  detectActiveAgent,
  detectExplicitAgent,
  pickRawClient,
  resolveDetectedSpawnClient,
  resolveFirstSpawnClient,
  getActiveSessionId,
  getKonohaTmpRoot,
  getSessionKey,
  getAndIncrementSessionTurn,
  removeActiveSession,
  SESSION_TURNS,
  SESSION_TURN_LAST_ACCESS,
  SESSION_IDLE_RESET_SECONDS,
  globSync
};
