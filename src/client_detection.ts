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
import canonicalAgents = require('@konoha/kernel');
import db = require('./db');
import { personaMemory } from '@konoha/domain';
import runtimeState = require('@konoha/kernel');
import type KernelApi = require('@konoha/kernel');
type Database = KernelApi.SqliteDatabase;

type RuntimeStateMod = typeof import('@konoha/kernel');
type PersonaMemoryMod = typeof personaMemory;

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

const OMP_STATE_ENV_VARS = Object.freeze([
  'PI_SESSION_FILE',
  'PI_CODING_AGENT_DIR',
  'PI_CODING_AGENT_SESSION_DIR',
  'OMP_SESSION_FILE',
  'OMP_HOME'
]);

function _envPointsAtOmpStateDir(): boolean {
  for (const name of OMP_STATE_ENV_VARS) {
    const raw = process.env[name];
    if (!raw) continue;
    const normalized = String(raw).replace(/\\/g, '/');
    if (normalized === '.omp' || normalized.includes('/.omp/') || normalized.endsWith('/.omp')) return true;
  }
  return false;
}

function _mapActiveClientOverride(activeOverride: string): string {
  if (activeOverride.includes('codex') || activeOverride.includes('openai')) return 'codex';
  if (activeOverride.includes('omp')) return 'omp';
  if (activeOverride.includes('commandcode') || activeOverride.includes('command-code')) return 'commandcode';
  if (activeOverride.includes('opencode')) return 'opencode';
  if (activeOverride.includes('claude')) return 'claudecode';
  if (activeOverride.includes('cursor')) return 'cursor';
  if (activeOverride.includes('pi.dev') || activeOverride === 'pi' || activeOverride.endsWith('-pi') || activeOverride.includes('pi-')) return 'pi';
  if (activeOverride.includes('agy') || activeOverride.includes('antigravity-cli')) return 'antigravity';
  if (activeOverride.includes('antigravity') || activeOverride.includes('ide')) return 'antigravity';
  return activeOverride;
}

function detectActiveClient(): string {
  try {
    const active = runtimeState.getActiveClient();
    if (active && active !== 'unattributed' && active !== 'unknown') return active;

    const activeOverride = (process.env.ACTIVE_CLIENT || process.env.KONOHA_CLIENT || '').toLowerCase().trim();
    if (activeOverride) {
      const mapped = _mapActiveClientOverride(activeOverride);
      if (mapped && mapped !== 'unattributed' && mapped !== 'unknown') return mapped;
    }

    if (process.env.CODEX_SESSION || process.env.CODEX_THREAD_ID || process.env.CODEX_CI) return 'codex';
    if (process.env.OMP_SESSION || process.env.OMP_SESSION_ID || process.env.OMP_CLIENT || process.env.OMP_AGENT) return 'omp';
    if (process.env.OPENCODE_CLIENT === '1' || process.env.OPENCODE_SESSION === '1' || process.env.OPENCODE_SESSION_ID) return 'opencode';
    if (process.env.COMMANDCODE_CLIENT === '1' || process.env.COMMANDCODE_SESSION === '1' || process.env.COMMANDCODE_SESSION_ID) return 'commandcode';
    if (process.env.CLAUDE_CODE_CHILD_SESSION === '1' || process.env.CLAUDE_CONVERSATION_ID || process.env.CLAUDE_CODE_HOOK || process.env.CLAUDE_CODE_SESSION || process.env.CLAUDECODE) return 'claudecode';
    if (_envPointsAtOmpStateDir()) return 'omp';
    if (process.env.PI_CODING_AGENT || process.env.PI_SESSION_FILE || process.env.PI_SESSION_ID) return 'pi';
    if (process.env.CURSOR_SESSION_ID || process.env.CURSOR_SESSION || process.env.CURSOR_TRACE_ID) return 'cursor';

    const convId = process.env.ANTIGRAVITY_CONVERSATION_ID || process.env.ANTIGRAVITY_SESSION;
    const hasAgyEnv = Object.keys(process.env).some((k) => k.startsWith('AGY_') || k.startsWith('ANTIGRAVITY_'));
    if (convId || hasAgyEnv) {
      if (process.env.PI_CODING_AGENT || process.env.PI_SESSION_FILE || process.env.PI_SESSION_ID) return 'pi';
      return 'antigravity';
    }

    return 'unattributed';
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

function _detectFromTranscriptFile(fpath: string, convDir: string): string | null {
  const isDirectTranscript = (/(?:^|[\\/])agent-transcripts(?:$|[\\/])/.test(fpath) || /(?:^|[\\/])\.?claude(?:$|[\\/])/i.test(fpath)) && fpath.endsWith('.jsonl');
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
  if (parts.includes('claude')) return path.parse(fpath).name;
  return null;
}

function computeAndSaveProjectHash(wsRoot: string): string {
  if (!wsRoot || wsRoot === 'unknown' || !fs.existsSync(wsRoot)) return '';
  try {
    const pm = require('@konoha/domain').personaMemory as PersonaMemoryMod;
    const pHash = pm.computeProjectHash(wsRoot) || '';
    pm.saveOrUpdateProject(wsRoot);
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

    const actClient = runtimeState.getActiveClient() || 'unknown';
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

function _detectFromSessionDb(): string | null {
  const wsRoot = runtimeState.getWorkspaceRoot();
  if (!wsRoot) return null;
  let conn: Database | null = null;
  try {
    conn = getDb();
    const row = conn.prepare(`
      SELECT session_id, transcript_path FROM active_sessions WHERE client = ? AND workspace_root = ?
    `).get(runtimeState.getActiveClient() || 'unknown', wsRoot) as { session_id?: string; transcript_path?: string } | undefined;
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
    const visitedDirs = new Set<string>();

    for (const fpath of existingFiles) {
      const convDir = path.normalize(resolveConvDir(fpath));
      if (visitedDirs.has(convDir)) continue;
      visitedDirs.add(convDir);

      const detected = _detectFromTranscriptFile(fpath, convDir);
      if (detected) {
        _saveActiveSession(fpath, convId);
        return detected;
      }
      if (visitedDirs.size >= 15) break;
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
  if (curClient === 'antigravity') return process.env.ANTIGRAVITY_CONVERSATION_ID || '';
  if (curClient === 'claudecode') return process.env.CLAUDE_CONVERSATION_ID || process.env.CLAUDE_CODE_SESSION_ID || process.env.KONOHA_PARENT_SESSION_ID || '';
  if (curClient === 'pi') {
    if (process.env.PI_SESSION_ID) return process.env.PI_SESSION_ID;
    if (process.env.PI_SESSION_FILE) {
      try {
        const bn = path.basename(process.env.PI_SESSION_FILE, path.extname(process.env.PI_SESSION_FILE));
        if (bn) return bn;
      } catch (_) { /* intentional best-effort fallback */ }
    }
    return '';
  }
  if (curClient === 'cursor') return process.env.CURSOR_SESSION_ID || '';
  if (curClient === 'opencode') return process.env.OPENCODE_SESSION_ID || '';
  if (curClient === 'commandcode') return process.env.COMMANDCODE_SESSION_ID || '';
  if (curClient === 'codex') return process.env.CODEX_THREAD_ID || process.env.CODEX_SESSION || '';
  if (curClient === 'omp') return process.env.OMP_SESSION_ID || process.env.OMP_AGENT_ID || '';
  return process.env.SESSION_ID || process.env.KONOHA_SESSION_ID || '';
}

function getActiveSessionId(workspaceRoot: string | null = null, client: string | null = null): string {
  try {
    const runtimeState = require('@konoha/kernel') as RuntimeStateMod;
    if (runtimeState.getActiveSessionId) {
      const explicit = runtimeState.getActiveSessionId();
      if (explicit) return explicit;
    }
  } catch (_) { /* intentional best-effort fallback */ }

  const curClient = client || runtimeState.getActiveClient() || detectActiveClient() || '';
  const envSess = _sessionIdFromEnv(curClient);
  if (envSess) return envSess;

  let conn: Database | null = null;
  try {
    conn = getDb();
    const ws = workspaceRoot || runtimeState.getWorkspaceRoot() || 'unknown';
    const cl = curClient || 'unknown';
    let pHash = '';
    try {
      const pm = require('@konoha/domain').personaMemory as PersonaMemoryMod;
      pHash = ws !== 'unknown' ? pm.computeProjectHash(ws) : '';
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
    const pm = require('@konoha/domain').personaMemory as PersonaMemoryMod;
    pHash = pm.computeProjectHash(pPath);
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
  SESSION_TURNS,
  SESSION_TURN_LAST_ACCESS,
  SESSION_IDLE_RESET_SECONDS,
  globSync
};
