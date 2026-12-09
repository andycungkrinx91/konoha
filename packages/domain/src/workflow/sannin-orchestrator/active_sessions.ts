import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface ActiveWorkflowSessionRecord {
  key: string;
  project_path: string;
  session_id: string;
  task_dir: string;
  phase: string;
  status: string;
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

function _pruneStore(store: ActiveSessionsStore, now: number): void {
  for (const [k, rec] of Object.entries(store.sessions)) {
    if (!rec || typeof rec !== 'object' || typeof rec.updated_at !== 'number') {
      delete store.sessions[k];
      continue;
    }
    const age = now - rec.updated_at;
    if (age > SESSION_TTL_MS || (rec.completed && age > COMPLETED_TTL_MS)) {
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

export function upsertActiveWorkflowSession(input: {
  taskDir?: string;
  projectPath?: string;
  sessionId?: string;
  phase?: string;
  status?: string;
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
  const key = _buildKey(taskDir, projectPath, sessionId);
  const prev = store.sessions[key];

  if (input.preserveWorkflowFieldsIfPresent && prev && !prev.completed) {
    prev.updated_at = now;
    if (sessionId && !prev.session_id) prev.session_id = sessionId;
    if (projectPath && !prev.project_path) prev.project_path = projectPath;
    _writeStoreAtomic(filePath, store);
    return;
  }

  const completed = Boolean(input.completed);
  const next: ActiveWorkflowSessionRecord = {
    key,
    project_path: projectPath || (prev?.project_path ?? ''),
    session_id: sessionId || (prev?.session_id ?? ''),
    task_dir: taskDir || (prev?.task_dir ?? ''),
    phase: typeof input.phase === 'string' ? input.phase : (prev?.phase ?? ''),
    status: typeof input.status === 'string' ? input.status : (prev?.status ?? ''),
    spawn_pending: typeof input.spawnPending === 'boolean' ? input.spawnPending : Boolean(prev?.spawn_pending),
    awaiting_human: typeof input.awaitingHuman === 'boolean' ? input.awaitingHuman : Boolean(prev?.awaiting_human),
    completed,
    pending_agents: Array.isArray(input.pendingAgents) ? input.pendingAgents : (prev?.pending_agents ?? []),
    active_child_dispatches: completed ? 0 : (prev?.active_child_dispatches ?? 0),
    last_child_started_at: completed ? 0 : (prev?.last_child_started_at ?? 0),
    updated_at: now
  };
  store.sessions[key] = next;
  _writeStoreAtomic(filePath, store);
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
  const spawnPending = spawnEntries.length > 0 || rawStatus === 'spawn_pending' || pendingAgents.size > 0;
  const awaitingHuman = Boolean(
    s.hitl_pending || s.hitlPending || rawStatus === 'awaiting_human'
    || phase === 'plan_approval' || phase === 'delivery_signoff' || phase === 'awaiting_human'
  );
  const completed = Boolean(
    phase === 'complete' || rawStatus === 'completed'
    || s.gate2_signed_off === true || s.gate2_approved === true
  );
  upsertActiveWorkflowSession({
    taskDir,
    projectPath: typeof s.project_path === 'string' ? s.project_path : '',
    sessionId: typeof s.session_id === 'string' ? s.session_id : '',
    phase,
    status: rawStatus,
    spawnPending,
    awaitingHuman,
    completed,
    pendingAgents: Array.from(pendingAgents)
  });
}
