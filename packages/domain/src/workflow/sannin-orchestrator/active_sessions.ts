import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface ActiveWorkflowSessionRecord {
  key: string;
  client?: string;
  project_path: string;
  session_id: string;
  task_dir: string;
  phase: string;
  status: string;
  explicit_konoha?: boolean;
  spawn_pending: boolean;
  awaiting_human: boolean;
  completed: boolean;
  pending_agents: string[];
  active_child_dispatches: number;
  last_child_started_at: number;
  updated_at: number;
}

interface ActiveSessionsStore {
  sessions: Record<string, ActiveWorkflowSessionRecord>;
}

const SESSION_TTL_MS = 6 * 60 * 60 * 1000;
const COMPLETED_TTL_MS = 10 * 60 * 1000;

export function resolveKonohaHomeDir(): string {
  const envHome = process.env.KONOHA_HOME;
  if (envHome && envHome.trim()) return path.resolve(envHome.trim());
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  return path.join(home, '.konoha');
}

export function resolveActiveSessionsPath(): string {
  return path.join(resolveKonohaHomeDir(), 'runtime', 'active_sessions.json');
}

export function normalizeSessionProjectPath(rawPath: unknown): string {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return '';
  const resolved = path.resolve(rawPath.trim()).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function _readStoreSafe(filePath: string): ActiveSessionsStore {
  try {
    if (!fs.existsSync(filePath)) return { sessions: {} };
    if (fs.lstatSync(filePath).isSymbolicLink()) return { sessions: {} };
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as ActiveSessionsStore | null;
    if (parsed && typeof parsed === 'object' && parsed.sessions && typeof parsed.sessions === 'object') {
      return { sessions: { ...parsed.sessions } };
    }
  } catch (err) {
    process.stderr.write(`[konoha active_sessions] read fallback: ${err instanceof Error ? err.message : String(err)}\n`);
  }
  return { sessions: {} };
}

export function normalizeSessionClient(rawClient: unknown): string {
  const c = typeof rawClient === 'string' ? rawClient.trim().toLowerCase() : '';
  if (!c || c === 'generic' || c === 'universal' || c === 'unattributed' || c === 'unknown') return '';
  if (c === 'claude' || c === 'claudecode' || c === 'claude-code') return 'claudecode';
  if (c === 'command-code' || c === 'commandcode') return 'commandcode';
  if (c === 'open-code' || c === 'opencode') return 'opencode';
  if (c === 'agy' || c === 'antigravity') return 'antigravity';
  if (c === 'cursor-agent' || c === 'cursor') return 'cursor';
  return c;
}

function _inferClientFromTaskDir(taskDir: string): string {
  if (!taskDir) return '';
  const m = taskDir.replace(/\\/g, '/').match(/(?:^|\/)(?:\.konoha\/tmp|konoha-tmp)\/([a-zA-Z0-9_-]{2,32})\//);
  return m && m[1] ? normalizeSessionClient(m[1]) : '';
}

function _isTaskRecordMissingOnDisk(rec: ActiveWorkflowSessionRecord): boolean {
  const td = typeof rec.task_dir === 'string' ? rec.task_dir.trim() : '';
  if (!td) return false;
  try {
    return !fs.existsSync(path.join(td, 'status.json'));
  } catch {
    return false;
  }
}

function _pruneStore(store: ActiveSessionsStore, now: number): void {
  for (const [k, rec] of Object.entries(store.sessions)) {
    if (!rec || typeof rec !== 'object' || typeof rec.updated_at !== 'number') {
      delete store.sessions[k];
      continue;
    }
    const age = now - rec.updated_at;
    if (age > SESSION_TTL_MS || (rec.completed && age > COMPLETED_TTL_MS) || _isTaskRecordMissingOnDisk(rec)) {
      delete store.sessions[k];
    }
  }
}

function _writeStoreAtomic(filePath: string, store: ActiveSessionsStore): void {
  if (fs.existsSync(filePath) && fs.lstatSync(filePath).isSymbolicLink()) {
    throw new Error(`Refusing to write symlinked active sessions file: ${filePath}`);
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) { /* cleanup best-effort */ }
    throw err;
  }
}

function _buildKey(taskDir: string, projectPath: string, sessionId: string): string {
  if (taskDir) return `task:${normalizeSessionProjectPath(taskDir)}`;
  return `sess:${normalizeSessionProjectPath(projectPath) || 'global'}::${sessionId || 'default'}`;
}

function _isTerminalWorkflowRecord(rec: ActiveWorkflowSessionRecord | undefined): boolean {
  if (!rec || typeof rec !== 'object') return false;
  if (rec.completed) return true;
  if (rec.awaiting_human) return false;
  return (
    rec.phase === 'done'
    || rec.phase === 'complete'
    || rec.phase === 'error'
    || rec.status === 'completed'
    || rec.status === 'done'
    || rec.status === 'error'
    || rec.status === 'failed'
  );
}

function _findMatchingActiveTaskRecords(
  store: ActiveSessionsStore,
  projectPath: string,
  sessionId: string,
  client = ''
): ActiveWorkflowSessionRecord[] {
  const matches: ActiveWorkflowSessionRecord[] = [];
  const normClient = normalizeSessionClient(client);
  for (const rec of Object.values(store.sessions)) {
    if (!rec || typeof rec !== 'object' || _isTerminalWorkflowRecord(rec) || _isTaskRecordMissingOnDisk(rec)) continue;
    const isTaskRecord = Boolean(rec.task_dir && rec.task_dir.trim()) || rec.key?.startsWith('task:');
    if (!isTaskRecord) continue;
    const recClient = normalizeSessionClient(rec.client) || _inferClientFromTaskDir(rec.task_dir || '');
    if (normClient && recClient && recClient !== normClient) continue;
    if (sessionId && rec.session_id) {
      if (rec.session_id !== sessionId) continue;
      if (!projectPath || !rec.project_path || rec.project_path === projectPath) matches.push(rec);
      continue;
    }
    if (projectPath && rec.project_path === projectPath) {
      if (!sessionId || !rec.session_id || rec.session_id === sessionId) matches.push(rec);
      continue;
    }
    if (sessionId && rec.session_id === sessionId) {
      matches.push(rec);
    }
  }
  return matches;
}

function _isAwaitingHumanGate(s: Record<string, unknown>, phase: string, rawStatus: string): boolean {
  if (s.hitl_pending || s.hitlPending) return true;
  if (rawStatus === 'awaiting_human' || rawStatus === 'pending_plan_approval' || rawStatus === 'pending_human_signoff') return true;
  if (phase === 'plan_approval' || phase === 'delivery_signoff' || phase === 'awaiting_human') return true;
  const rawGate = typeof s.hitl_gate === 'string' ? s.hitl_gate.trim() : '';
  if (!rawGate) return false;
  const gateLower = rawGate.toLowerCase();
  if (gateLower === 'none' || gateLower === 'null' || gateLower === 'false') return false;
  if (rawGate === 'Gate 1 (Plan Approval)' || gateLower === 'plan_approval' || gateLower === 'pending_plan_approval') {
    return s.plan_approved !== true;
  }
  if (rawGate === 'Gate 2 (Delivery Sign-Off)' || gateLower === 'delivery_signoff' || gateLower === 'pending_human_signoff') {
    return s.human_signed_off !== true;
  }
  return true;
}

export function upsertActiveWorkflowSession(input: {
  taskDir?: string;
  client?: string;
  projectPath?: string;
  sessionId?: string;
  phase?: string;
  status?: string;
  explicitKonoha?: boolean;
  spawnPending?: boolean;
  awaitingHuman?: boolean;
  completed?: boolean;
  pendingAgents?: string[];
  preserveWorkflowFieldsIfPresent?: boolean;
}): void {
  const filePath = resolveActiveSessionsPath();
  const now = Date.now();
  const store = _readStoreSafe(filePath);
  _pruneStore(store, now);

  const taskDir = typeof input.taskDir === 'string' ? input.taskDir.trim() : '';
  const projectPath = normalizeSessionProjectPath(input.projectPath);
  const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
  const client = normalizeSessionClient(input.client) || _inferClientFromTaskDir(taskDir);
  const key = _buildKey(taskDir, projectPath, sessionId);

  // Follow-up prompt markers (no taskDir) must refresh matching active task:*
  // records instead of writing a shadowing sess:* entry.
  if (!taskDir && input.preserveWorkflowFieldsIfPresent) {
    const activeTasks = _findMatchingActiveTaskRecords(store, projectPath, sessionId, client);
    if (activeTasks.length > 0) {
      for (const rec of activeTasks) {
        rec.updated_at = now;
        if (client && !rec.client) rec.client = client;
        if (sessionId && !rec.session_id) rec.session_id = sessionId;
        if (projectPath && !rec.project_path) rec.project_path = projectPath;
      }
      if (store.sessions[key] && !store.sessions[key].task_dir) {
        delete store.sessions[key];
      }
      _writeStoreAtomic(filePath, store);
      return;
    }
  }

  const prev = store.sessions[key];

  if (input.preserveWorkflowFieldsIfPresent && prev && !prev.completed) {
    prev.updated_at = now;
    if (client && !prev.client) prev.client = client;
    if (input.explicitKonoha) prev.explicit_konoha = true;
    if (sessionId && !prev.session_id) prev.session_id = sessionId;
    if (projectPath && !prev.project_path) prev.project_path = projectPath;
    _writeStoreAtomic(filePath, store);
    return;
  }

  const completed = Boolean(input.completed);
  const next: ActiveWorkflowSessionRecord = {
    key,
    ...(client || prev?.client ? { client: client || prev?.client } : {}),
    project_path: projectPath || (prev?.project_path ?? ''),
    session_id: sessionId || (prev?.session_id ?? ''),
    task_dir: taskDir || (prev?.task_dir ?? ''),
    phase: typeof input.phase === 'string' ? input.phase : (prev?.phase ?? ''),
    status: typeof input.status === 'string' ? input.status : (prev?.status ?? ''),
    ...(input.explicitKonoha || prev?.explicit_konoha ? { explicit_konoha: Boolean(input.explicitKonoha ?? prev?.explicit_konoha) } : {}),
    spawn_pending: typeof input.spawnPending === 'boolean' ? input.spawnPending : Boolean(prev?.spawn_pending),
    awaiting_human: typeof input.awaitingHuman === 'boolean' ? input.awaitingHuman : Boolean(prev?.awaiting_human),
    completed,
    pending_agents: Array.isArray(input.pendingAgents) ? input.pendingAgents : (prev?.pending_agents ?? []),
    active_child_dispatches: completed ? 0 : (prev?.active_child_dispatches ?? 0),
    last_child_started_at: completed ? 0 : (prev?.last_child_started_at ?? 0),
    updated_at: now
  };
  store.sessions[key] = next;
  // Clean up any synthetic sess:* marker for the same (projectPath, sessionId) once a real task:* record exists.
  if (taskDir) {
    const sessKey = _buildKey('', projectPath, sessionId);
    if (store.sessions[sessKey] && !store.sessions[sessKey].task_dir) {
      delete store.sessions[sessKey];
    }
  }
  _writeStoreAtomic(filePath, store);
}

export function resolveLatestActiveTaskDir(opts: {
  projectPath?: string | null;
  sessionId?: string | null;
  client?: string | null;
}): string | null {
  const filePath = resolveActiveSessionsPath();
  const now = Date.now();
  const store = _readStoreSafe(filePath);
  _pruneStore(store, now);
  const projectPath = normalizeSessionProjectPath(opts.projectPath);
  const sessionId = typeof opts.sessionId === 'string' ? opts.sessionId.trim() : '';
  const client = normalizeSessionClient(opts.client);
  const matches = _findMatchingActiveTaskRecords(store, projectPath, sessionId, client);
  if (matches.length === 0) return null;
  matches.sort((a, b) => {
    const aExactSid = (sessionId && a.session_id === sessionId) ? 1 : 0;
    const bExactSid = (sessionId && b.session_id === sessionId) ? 1 : 0;
    if (bExactSid !== aExactSid) return bExactSid - aExactSid;
    return (b.updated_at || 0) - (a.updated_at || 0);
  });
  return matches[0].task_dir || null;
}

export function syncActiveSessionFromWorkflowStatus(taskDir: string, status: unknown): void {
  if (!status || typeof status !== 'object') return;
  const s = status as Record<string, unknown>;
  const tasks = Array.isArray(s.tasks) ? (s.tasks as Array<Record<string, unknown>>) : [];
  const spawnEntries = Array.isArray(s.spawn_pending) ? (s.spawn_pending as Array<Record<string, unknown>>) : [];
  const pendingAgents = new Set<string>();
  for (const t of tasks) {
    if (t && t.status === 'spawn_pending' && typeof t.agent === 'string' && t.agent.trim()) {
      pendingAgents.add(t.agent.trim());
    }
  }
  for (const sp of spawnEntries) {
    if (sp && typeof sp.agent === 'string' && sp.agent.trim()) {
      pendingAgents.add(sp.agent.trim());
    }
  }
  const phase = typeof s.phase === 'string' ? s.phase : '';
  const rawStatus = typeof s.status === 'string' ? s.status : '';
  const isErrorTerminal = phase === 'error' || rawStatus === 'error' || rawStatus === 'failed';
  const spawnPending = !isErrorTerminal && (spawnEntries.length > 0 || rawStatus === 'spawn_pending' || pendingAgents.size > 0);
  const awaitingHuman = !isErrorTerminal && _isAwaitingHumanGate(s, phase, rawStatus);
  const completed = Boolean(
    isErrorTerminal || (
      !awaitingHuman && (
        phase === 'done' || phase === 'complete'
        || rawStatus === 'completed' || rawStatus === 'done'
        || s.gate2_signed_off === true || s.gate2_approved === true
      )
    )
  );
  const resolvedClient = normalizeSessionClient(s.client) || _inferClientFromTaskDir(taskDir);
  upsertActiveWorkflowSession({
    taskDir,
    ...(resolvedClient ? { client: resolvedClient } : {}),
    projectPath: typeof s.project_path === 'string' ? s.project_path : '',
    sessionId: typeof s.session_id === 'string' ? s.session_id : '',
    phase,
    status: rawStatus,
    spawnPending,
    awaitingHuman,
    completed,
    pendingAgents: isErrorTerminal ? [] : Array.from(pendingAgents)
  });
}
