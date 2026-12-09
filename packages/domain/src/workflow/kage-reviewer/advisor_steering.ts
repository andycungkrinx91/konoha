/**
 * Always-on idle @advisor supervisor bootstrap, Plan/TODO/Goal drift
 * detection across all active agents, and direct client-native steering.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { loadContextBudget } from '../../host_bridges.js';

const contextBudget = loadContextBudget();

export interface AdvisorViolation {
  type: string;
  file?: string;
  detail: string;
}

export interface AdvisorAuditEntry {
  stage: string;
  status: string;
  approved: boolean;
  tokens_used?: number;
  bytes_used?: number;
  interrupted?: boolean;
  steer_call?: unknown;
  charter_tokens?: number;
  dynamic_context_tokens?: number;
  budget_tokens?: number;
  violations: AdvisorViolation[];
  timestamp?: string;
  checked_at?: string;
}

export interface AdvisorSupervisorState {
  agent: string;
  role: string;
  state: string;
  mode: string;
  started_from_beginning: boolean;
  review_scope: string;
  watch_targets: string[];
  client: string;
  tokens_used: number;
  max_turn_tokens: number;
  goal_anchor: string;
  plan_anchor: string;
  todo_count: number;
  active_agents: string[];
  started_at: string;
  updated_at: string;
  last_steered_agent?: string;
}

export interface WorkflowStatusLike {
  prompt?: string;
  plan?: string;
  edit_discipline?: string;
  tasks?: unknown[];
  advisor_supervisor?: Partial<AdvisorSupervisorState>;
  advisor_audit_log?: AdvisorAuditEntry[];
  advisor_steers?: unknown[];
}

export interface InitAdvisorSupervisorOptions {
  client?: string;
  status?: WorkflowStatusLike | null;
  todos?: unknown[];
  mode?: string;
  maxTurnTokens?: number;
  goal?: string;
  prompt?: string;
  plan?: string;
  activeAgents?: string[];
}

export interface TodoItemLike {
  status?: string;
  agent?: string;
  task?: string;
  title?: string;
}

export interface DriftCheckInput {
  agent?: string;
  status?: string;
  delegatedTodo?: string;
  goal?: string;
  plan?: string;
  todos?: TodoItemLike[];
  summary?: string;
  filesCreated?: string[];
  filesModified?: string[];
}

export interface BuildClientSteerCallOptions {
  client?: string;
  targetAgent?: string;
  targetAgentId?: string | null;
  directive?: string;
  piSubagentSupported?: boolean;
}

export interface ClientSteerCall {
  client: string;
  target_agent: string;
  transport: string;
  tool: string;
  call?: Record<string, unknown>;
  args?: string[];
  command?: string;
  summary: string;
}

export interface AdvisorSteerRecord {
  id: string;
  origin?: string;
  advisor_id?: string | null;
  target_agent: string;
  target_agent_id: string | null;
  task_id: string | null;
  status: string;
  delivered_at?: string;
  violations: AdvisorViolation[];
  directive: string;
  client_steer_call: ClientSteerCall;
  created_at: string;
}

export interface EnqueueAdvisorSteerOptions {
  targetAgent?: string;
  agent?: string;
  targetAgentId?: string | null;
  advisorId?: string | null;
  origin?: string;
  taskId?: string | null;
  taskDir?: string | null;
  client?: string;
  directive?: string;
  piSubagentSupported?: boolean;
  clientSteerCall?: ClientSteerCall;
  violations?: AdvisorViolation[];
  cooldownMs?: number;
  workflowStatus?: WorkflowStatusLike | null;
}

const STEERS_FILENAME = '.konoha_advisor_steers.json';
// A re-flagged violation within this window is the same steer, not a new one.
const ADVISOR_STEER_COOLDOWN_MS = 90000;
// Beyond this the queue stops being a signal and starts being a transcript.
const ADVISOR_STEER_QUEUE_CAP = 30;
const SAFE_AGENT_RE = /^[a-z0-9-]+$/;
const STOP_WORDS = new Set<string>([
  'the', 'and', 'for', 'with', 'into', 'from', 'that', 'this', 'your', 'about',
  'have', 'make', 'task', 'plan', 'todo', 'goal', 'goals', 'agent', 'agents',
  'implement', 'create', 'update', 'build', 'check', 'review', 'file', 'files',
  'code', 'work', 'must', 'should', 'using', 'only', 'after', 'before', 'when',
  'not', 'are', 'but', 'use', 'add', 'fix', 'new', 'all', 'via', 'set', 'run'
]);

function normalizeClientKey(client?: string): string {
  const raw = String(client || 'universal').toLowerCase().trim();
  if (raw === 'agy' || raw === 'antigravity-cli' || raw === 'antigravity-ide') return 'antigravity';
  if (raw === 'claude' || raw === 'claude-code') return 'claudecode';
  if (raw === 'command-code') return 'commandcode';
  return raw || 'universal';
}

function normalizeAgentName(name?: string): string {
  const cleaned = String(name || 'worker').toLowerCase().trim().replace(/^@/, '').replace(/_/g, '-');
  const sanitized = cleaned.replace(/[^a-z0-9-]/g, '');
  return (sanitized && SAFE_AGENT_RE.test(sanitized)) ? sanitized : 'worker';
}

function stripControlChars(value: unknown): string {
  // eslint-disable-next-line no-control-regex -- intentionally strips C0/DEL control bytes from untrusted steering text
  return String(value ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ').trim();
}

function shellQuotePosix(value: unknown): string {
  return `'${String(value ?? '').replace(/'/g, "'\\''")}'`;
}

function extractDomainTokens(text?: string): string[] {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9_./-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
}

function initAdvisorSessionSupervisor(options: InitAdvisorSupervisorOptions = {}): AdvisorSupervisorState {
  const normClient = normalizeClientKey(options.client);
  const status = (options.status && typeof options.status === 'object') ? options.status : null;
  const existing = (status && status.advisor_supervisor && typeof status.advisor_supervisor === 'object')
    ? status.advisor_supervisor
    : {};
  const todos = Array.isArray(options.todos)
    ? options.todos
    : (status && Array.isArray(status.tasks) ? status.tasks : []);

  const supervisor: AdvisorSupervisorState = {
    agent: 'advisor',
    role: 'resident_supervisor',
    state: existing.state || 'idle',
    mode: options.mode || existing.mode || 'realtime-idle',
    started_from_beginning: true,
    review_scope: 'all_agents',
    watch_targets: ['plan', 'todo', 'goals'],
    client: normClient,
    tokens_used: typeof existing.tokens_used === 'number' && Number.isFinite(existing.tokens_used)
      ? existing.tokens_used
      : 0,
    max_turn_tokens: Number(options.maxTurnTokens || existing.max_turn_tokens || 1000),
    goal_anchor: contextBudget.slicePreservingHeadMiddleTail(
      String(options.goal || options.prompt || status?.prompt || existing.goal_anchor || ''),
      400,
      { markerLabel: 'goal-anchor' }
    ),
    plan_anchor: contextBudget.slicePreservingHeadMiddleTail(
      String(options.plan || status?.plan || existing.plan_anchor || ''),
      400,
      { markerLabel: 'plan-anchor' }
    ),
    todo_count: todos.length,
    active_agents: Array.isArray(options.activeAgents)
      ? options.activeAgents
      : (Array.isArray(existing.active_agents) ? existing.active_agents : []),
    started_at: existing.started_at || new Date().toISOString(),
    updated_at: new Date().toISOString()
  };

  if (status) {
    status.advisor_supervisor = supervisor;
    if (!Array.isArray(status.advisor_audit_log) || status.advisor_audit_log.length === 0) {
      status.advisor_audit_log = [{
        stage: 'session_start',
        status: 'IDLE_OK',
        approved: true,
        tokens_used: 0,
        bytes_used: 0,
        violations: [],
        timestamp: supervisor.started_at
      }];
    }
  }

  return supervisor;
}

function checkNegativeConstraints(anchorText: string, summaryText: string): string | null {
  if (!anchorText || !summaryText) return null;
  const negMatches = anchorText.matchAll(
    /\b(?:never|do\s+not|must\s+not|avoid|without)\s+(?:(?:use|using|add|install|create|run|implement|import|modify|switch\s+to)\s+)?([a-z0-9_./-]{3,32})/gi
  );
  const sumLower = summaryText.toLowerCase();
  for (const match of negMatches) {
    const forbidden = String(match[1] || '').toLowerCase();
    if (!forbidden || STOP_WORDS.has(forbidden)) continue;
    const violatedRe = new RegExp(`\\b(?:used|added|installed|created|switched\\s+to|implemented|imported|modified|running)\\s+${forbidden.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    if (violatedRe.test(sumLower)) {
      return forbidden;
    }
  }
  return null;
}

function _evaluateGoalDrift(
  normAgent: string,
  goal: string,
  sumText: string,
  combinedLower: string,
  isExploratory: boolean
): AdvisorViolation | null {
  if (!goal || !sumText) return null;
  if (/\b(ignored\s+the\s+goal|off[- ]goal|unrelated\s+feature|replaced\s+the\s+goal|instead\s+of\s+the\s+user)\b/i.test(sumText)) {
    return { type: 'goal_drift', detail: `@${normAgent} deviated from user goal ("${goal.slice(0, 100)}").` };
  }
  const brokenConstraint = checkNegativeConstraints(goal, sumText);
  if (brokenConstraint) {
    return { type: 'goal_drift', detail: `@${normAgent} violated goal constraint prohibiting "${brokenConstraint}".` };
  }
  if (isExploratory) return null;
  const goalTokens = Array.from(new Set(extractDomainTokens(goal)));
  const sumTokens = extractDomainTokens(sumText);
  if (goalTokens.length >= 4 && sumTokens.length >= 5) {
    const overlapCount = goalTokens.filter((t) => combinedLower.includes(t)).length;
    if (overlapCount < 2) {
      const reason = overlapCount === 0
        ? 'shares zero domain terms'
        : `shares insufficient domain overlap (${overlapCount}/${goalTokens.length}, need >= 2)`;
      return { type: 'goal_drift', detail: `@${normAgent} output ${reason} with user goal ("${goal.slice(0, 100)}").` };
    }
  }
  return null;
}

function _evaluatePlanDrift(normAgent: string, plan: string, sumText: string): AdvisorViolation | null {
  if (!plan || !sumText) return null;
  if (/\b(skipped\s+plan|bypassed\s+(?:the\s+)?plan|ignored\s+plan|abandoned\s+plan|bypassed\s+gate)\b/i.test(sumText)) {
    return { type: 'plan_drift', detail: `@${normAgent} bypassed or contradicted the approved plan.` };
  }
  const brokenPlanRule = checkNegativeConstraints(plan, sumText);
  if (brokenPlanRule) {
    return { type: 'plan_drift', detail: `@${normAgent} violated approved plan constraint prohibiting "${brokenPlanRule}".` };
  }
  return null;
}

function _evaluateTodoDrift(
  normAgent: string,
  primaryTodo: string,
  hasActiveTodoCheck: boolean,
  sumText: string,
  combinedLower: string
): AdvisorViolation | null {
  if (!primaryTodo || !sumText) return null;
  if (/\b(skipped\s+(?:the\s+)?todo|unrelated\s+to\s+todo|abandoned\s+(?:the\s+)?todo|instead\s+of|skipped\s+the\s+requested|unrelated\s+task|abandoned\s+the\s+original)\b/i.test(sumText)) {
    return { type: 'todo_drift', detail: `@${normAgent} deviated from active TODO: "${primaryTodo.slice(0, 120)}".` };
  }
  if (!hasActiveTodoCheck) return null;
  const todoTokens = extractDomainTokens(primaryTodo);
  const sumTokens = extractDomainTokens(sumText);
  if (sumTokens.length >= 4 && todoTokens.length >= 3 && !todoTokens.some((t) => combinedLower.includes(t))) {
    return { type: 'todo_drift', detail: `@${normAgent} output has zero domain overlap with delegated TODO ("${primaryTodo.slice(0, 120)}").` };
  }
  return null;
}

function checkPlanTodoGoalDrift({
  agent = 'worker',
  status = 'in_progress',
  delegatedTodo = '',
  goal = '',
  plan = '',
  todos = [],
  summary = '',
  filesCreated = [],
  filesModified = []
}: DriftCheckInput = {}): AdvisorViolation[] {
  const violations: AdvisorViolation[] = [];
  const normAgent = normalizeAgentName(agent);
  const sumText = String(summary || '');
  const filesText = `${(filesCreated || []).join(' ')} ${(filesModified || []).join(' ')}`.toLowerCase();
  const combinedLower = `${sumText.toLowerCase()} ${filesText}`;
  const isExploratory = ['genin', 'chunin', 'kage', 'advisor'].includes(normAgent);

  const goalViolation = _evaluateGoalDrift(normAgent, goal, sumText, combinedLower, isExploratory);
  if (goalViolation) violations.push(goalViolation);

  const planViolation = _evaluatePlanDrift(normAgent, plan, sumText);
  if (planViolation) violations.push(planViolation);

  const activeTodos = Array.isArray(todos)
    ? todos.filter((t) => t && t.status !== 'completed' && (!t.agent || normalizeAgentName(t.agent) === normAgent))
    : [];
  const primaryTodo = delegatedTodo || (activeTodos[0] && (activeTodos[0].task || activeTodos[0].title)) || '';
  const hasTodoTokenCheck = Boolean(delegatedTodo || (status === 'completed' && activeTodos.length > 0 && !isExploratory));
  const todoViolation = _evaluateTodoDrift(normAgent, primaryTodo, hasTodoTokenCheck, sumText, combinedLower);
  if (todoViolation) violations.push(todoViolation);

  return violations;
}

function buildClientSteerCall(options: BuildClientSteerCallOptions = {}): ClientSteerCall {
  const normClient = normalizeClientKey(options.client);
  const targetAgent = normalizeAgentName(options.targetAgent || 'worker');
  const recipient = options.targetAgentId || targetAgent;
  const directive = String(options.directive || '').trim();
  const piSubagentSupported = Boolean(options.piSubagentSupported);
  const pack = (transport: string, tool: string, call: Record<string, unknown>): ClientSteerCall => ({
    client: normClient,
    target_agent: targetAgent,
    transport,
    tool,
    call,
    summary: `${tool}(target=@${targetAgent}, transport=${transport})`
  });

  if (normClient === 'antigravity') return pack('native_message', 'send_message', { Recipient: recipient, Message: directive });
  if (normClient === 'claudecode') return pack('native_message', 'SendMessage', { to: recipient, message: directive, summary: `Advisor steer -> @${targetAgent}` });
  if (normClient === 'codex') return pack('native_input', 'send_input', { id: recipient, message: directive });
  if (normClient === 'omp') {
    return pack('native_task_steer', 'task', {
      context: `Konoha @advisor steer -> @${targetAgent}`,
      tasks: [{ name: `${targetAgent}-steer`, agent: targetAgent, task: directive, solutionSpace: 'envelope' }]
    });
  }
  if (normClient === 'cursor' || normClient === 'opencode' || normClient === 'commandcode') {
    const toolName = (normClient === 'cursor' || normClient === 'commandcode') ? 'Task' : 'task';
    return pack('native_task_steer', toolName, { subagent_type: targetAgent, prompt: directive });
  }
  if (normClient === 'pi' && piSubagentSupported) return pack('pi_subagent_steer', 'subagent', { agent: targetAgent, task: directive });

  const cleanDirective = stripControlChars(directive);
  const cliEntryPath = path.join(os.homedir(), '.konoha', 'dist', 'bin', 'cli.js');
  const cliArgs = ['node', cliEntryPath, 'run-agent', '--agent', targetAgent, '--execute', '--task', cleanDirective];
  return {
    client: normClient,
    target_agent: targetAgent,
    transport: 'cli_steer',
    tool: 'run_command',
    args: cliArgs,
    command: `rtk node ${shellQuotePosix(cliEntryPath)} run-agent --agent ${targetAgent} --execute --task ${shellQuotePosix(cleanDirective)}`,
    summary: `rtk node ${cliEntryPath} run-agent --agent ${targetAgent} --execute --task "..."`
  };
}

function _getSteerQueuePath(taskDir: string | null | undefined): string | null {
  if (!taskDir || typeof taskDir !== 'string' || taskDir.includes('\0')) return null;
  const resolvedDir = path.resolve(taskDir);
  try {
    if (fs.existsSync(resolvedDir) && fs.lstatSync(resolvedDir).isSymbolicLink()) return null;
  } catch {
    return null;
  }
  const queuePath = path.resolve(resolvedDir, STEERS_FILENAME);
  if (!queuePath.startsWith(resolvedDir + path.sep)) return null;
  return queuePath;
}

function _hasVerifiedAdvisorOrigin(item: unknown): item is AdvisorSteerRecord {
  if (!item || typeof item !== 'object') return false;
  const rec = item as Record<string, unknown>;
  return rec.origin === 'advisor'
    && typeof rec.advisor_id === 'string'
    && rec.advisor_id.trim().length > 0
    && typeof rec.directive === 'string'
    && rec.directive.trim().length > 0;
}

function _readSteerQueue(taskDir: string | null | undefined): AdvisorSteerRecord[] {
  const queuePath = _getSteerQueuePath(taskDir);
  if (!queuePath || !fs.existsSync(queuePath)) return [];
  try {
    if (fs.lstatSync(queuePath).isSymbolicLink()) return [];
    const parsed = JSON.parse(fs.readFileSync(queuePath, 'utf8')) as unknown;
    return Array.isArray(parsed)
      ? (parsed.filter((item) => _hasVerifiedAdvisorOrigin(item)) as AdvisorSteerRecord[])
      : [];
  } catch {
    return [];
  }
}

function _writeSteerQueue(taskDir: string | null | undefined, entries: AdvisorSteerRecord[]): boolean {
  const queuePath = _getSteerQueuePath(taskDir);
  if (!queuePath) return false;
  const tmpPath = `${queuePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  try {
    fs.mkdirSync(path.dirname(queuePath), { recursive: true });
    if (fs.existsSync(queuePath) && fs.lstatSync(queuePath).isSymbolicLink()) return false;
    fs.writeFileSync(tmpPath, JSON.stringify(entries.slice(-30), null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(tmpPath, queuePath);
    return true;
  } catch {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    return false;
  }
}

function _tryBreakStaleLock(lockPath: string): void {
  try {
    if (Date.now() - fs.lstatSync(lockPath).mtimeMs > 5000) fs.unlinkSync(lockPath);
  } catch { /* ignore */ }
}

function _tryAcquireSteerLock(lockPath: string): boolean {
  try {
    const fd = fs.openSync(lockPath, 'wx');
    fs.closeSync(fd);
    return true;
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && (err as { code?: string }).code === 'EEXIST') {
      _tryBreakStaleLock(lockPath);
    }
    return false;
  }
}

function _sleepSyncMs(ms: number): void {
  try {
    if (typeof SharedArrayBuffer !== 'undefined') {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    }
  } catch { /* ignore */ }
}

function _withSteerQueueLock<T>(taskDir: string | null | undefined, fn: () => T, fallback: T): T {
  const queuePath = _getSteerQueuePath(taskDir);
  if (!queuePath) return fn();
  const lockPath = `${queuePath}.lock`;
  let acquired = false;
  try {
    fs.mkdirSync(path.dirname(queuePath), { recursive: true });
    for (let i = 0; i < 60; i++) {
      acquired = _tryAcquireSteerLock(lockPath);
      if (acquired) break;
      _sleepSyncMs(2);
    }
    if (!acquired) return fallback;
    return fn();
  } finally {
    if (acquired) {
      try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
    }
  }
}

function _steerSignature(record: AdvisorSteerRecord): string {
  const target = record.target_agent || '';
  const types = (Array.isArray(record.violations) ? record.violations : [])
    .map((v) => (v && v.type) || '')
    .filter(Boolean)
    .sort()
    .join(',');
  return `${target}\0${types}\0${String(record.directive || '')}`;
}

function _isDuplicateSteer(queue: AdvisorSteerRecord[], record: AdvisorSteerRecord, cooldownMs: number): boolean {
  if (!(cooldownMs > 0)) return false;
  const sig = _steerSignature(record);
  const now = Date.now();
  for (let i = queue.length - 1; i >= 0; i -= 1) {
    const prev = queue[i];
    if (!prev || _steerSignature(prev) !== sig) continue;
    const at = Date.parse(prev.created_at);
    if (Number.isFinite(at) && now - at < cooldownMs) return true;
  }
  return false;
}

function _enqueueSteerRecord(taskDir: string, record: AdvisorSteerRecord, cooldownMs: number): AdvisorSteerRecord {
  return _withSteerQueueLock(taskDir, () => {
    const queue = _readSteerQueue(taskDir);
    if (_isDuplicateSteer(queue, record, cooldownMs)) {
      return queue.filter((s) => s && _steerSignature(s) === _steerSignature(record)).pop() || record;
    }
    queue.push(record);
    _writeSteerQueue(taskDir, queue.slice(-ADVISOR_STEER_QUEUE_CAP));
    return record;
  }, record);
}

function enqueueAdvisorSteer(options: EnqueueAdvisorSteerOptions = {}): AdvisorSteerRecord {
  const targetAgent = normalizeAgentName(options.targetAgent || options.agent || 'worker');
  const steerCall = options.clientSteerCall || buildClientSteerCall({
    client: options.client,
    targetAgent,
    targetAgentId: options.targetAgentId,
    directive: options.directive,
    piSubagentSupported: options.piSubagentSupported
  });

  const advisorId = (typeof options.advisorId === 'string' && options.advisorId.trim())
    ? options.advisorId.trim()
    : 'advisor';
  const record: AdvisorSteerRecord = {
    id: `steer-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    origin: 'advisor',
    advisor_id: advisorId,
    target_agent: targetAgent,
    target_agent_id: options.targetAgentId || null,
    task_id: options.taskId || null,
    status: 'pending',
    violations: Array.isArray(options.violations) ? options.violations : [],
    directive: String(options.directive || ''),
    client_steer_call: steerCall,
    created_at: new Date().toISOString()
  };

  const cooldownMs = options.cooldownMs === undefined ? ADVISOR_STEER_COOLDOWN_MS : Number(options.cooldownMs);
  const enqueued = options.taskDir ? _enqueueSteerRecord(options.taskDir, record, cooldownMs) : record;
  if (enqueued !== record) return enqueued;
  if (options.workflowStatus && typeof options.workflowStatus === 'object') {
    const existing = Array.isArray(options.workflowStatus.advisor_steers) ? options.workflowStatus.advisor_steers : [];
    options.workflowStatus.advisor_steers = [...existing.slice(-19), record];
    if (options.workflowStatus.advisor_supervisor) {
      options.workflowStatus.advisor_supervisor.state = 'steering';
      options.workflowStatus.advisor_supervisor.last_steered_agent = targetAgent;
      options.workflowStatus.advisor_supervisor.updated_at = record.created_at;
    }
  }
  return record;
}

export interface SteerMatchOptions {
  taskId?: string | null;
  includeBroadcast?: boolean;
  workflowStatus?: WorkflowStatusLike | null;
}

function _syncDeliveredSteersToStatus(
  workflowStatus: WorkflowStatusLike | null | undefined,
  delivered: AdvisorSteerRecord[],
  now: string
): void {
  if (!workflowStatus || !Array.isArray(workflowStatus.advisor_steers) || delivered.length === 0) return;
  const ids = new Set(delivered.map((d) => d.id));
  for (const entry of workflowStatus.advisor_steers) {
    if (entry && typeof entry === 'object' && ids.has(String((entry as { id?: unknown }).id || ''))) {
      (entry as { status?: string; delivered_at?: string }).status = 'delivered';
      (entry as { status?: string; delivered_at?: string }).delivered_at = now;
    }
  }
}

const GENERIC_STEER_TARGETS = new Set(['sannin', 'worker']);

function _matchesSteerTarget(
  item: AdvisorSteerRecord,
  normTarget: string | null,
  options: SteerMatchOptions = {}
): boolean {
  if (!_hasVerifiedAdvisorOrigin(item)) return false;
  const itemAgent = item.target_agent ? normalizeAgentName(item.target_agent) : '';
  if (!itemAgent) return false;
  if (!normTarget) return itemAgent !== 'all';
  if (itemAgent === normTarget) return true;
  if (options.taskId && item.task_id && item.task_id === options.taskId) return true;
  if (options.includeBroadcast !== false && GENERIC_STEER_TARGETS.has(itemAgent)) return true;
  return false;
}

function peekPendingAdvisorSteers(
  taskDir: string | null | undefined,
  targetAgent: string | null = null,
  options: SteerMatchOptions = {}
): AdvisorSteerRecord[] {
  const queue = _readSteerQueue(taskDir);
  const norm = targetAgent ? normalizeAgentName(targetAgent) : null;
  return queue.filter((s) => s && s.status === 'pending' && _matchesSteerTarget(s, norm, options));
}

function acknowledgeAdvisorSteers(
  taskDir: string | null | undefined,
  targetAgent: string | null = null,
  steerIds: string[] | null = null,
  options: SteerMatchOptions = {}
): AdvisorSteerRecord[] {
  if (!taskDir) return [];
  return _withSteerQueueLock(taskDir, () => {
    const queue = _readSteerQueue(taskDir);
    const norm = targetAgent ? normalizeAgentName(targetAgent) : null;
    const idSet = Array.isArray(steerIds) ? new Set(steerIds) : null;
    const acked: AdvisorSteerRecord[] = [];
    const now = new Date().toISOString();
    for (const item of queue) {
      if (!item || item.status !== 'pending') continue;
      const matchAgent = _matchesSteerTarget(item, norm, options);
      const matchId = !idSet || idSet.has(item.id);
      if (matchAgent && matchId) {
        item.status = 'delivered';
        item.delivered_at = now;
        acked.push(item);
      }
    }
    if (acked.length > 0) {
      _writeSteerQueue(taskDir, queue);
      _syncDeliveredSteersToStatus(options.workflowStatus, acked, now);
    }
    return acked;
  }, []);
}

function formatSteerInjectionBlock(steers: AdvisorSteerRecord[] = []): string {
  if (!Array.isArray(steers) || steers.length === 0) return '';
  const verified = steers.filter((s) => _hasVerifiedAdvisorOrigin(s));
  if (verified.length === 0) return '';
  const items = verified.slice(-3).map((s) => `- ${s.directive}`).join('\n');
  return `[ADVISOR STEER DIRECTIVE — MANDATORY COURSE CORRECTION]\n${items}\nAcknowledge and realign immediately with the approved Plan, TODOs, and User Goals.`;
}

function consumeAdvisorSteerContext(
  taskDir: string | null | undefined,
  targetAgent: string | null = null,
  options: SteerMatchOptions = {}
): { pending: AdvisorSteerRecord[]; block: string } {
  if (!taskDir) return { pending: [], block: '' };
  const norm = targetAgent ? normalizeAgentName(targetAgent) : null;
  const delivered = _withSteerQueueLock(taskDir, () => {
    const queue = _readSteerQueue(taskDir);
    const matched: AdvisorSteerRecord[] = [];
    const now = new Date().toISOString();
    for (const item of queue) {
      if (!item || item.status !== 'pending') continue;
      if (!_matchesSteerTarget(item, norm, options)) continue;
      item.status = 'delivered';
      item.delivered_at = now;
      matched.push({ ...item });
    }
    if (matched.length > 0) {
      _writeSteerQueue(taskDir, queue);
      _syncDeliveredSteersToStatus(options.workflowStatus, matched, now);
    }
    return matched;
  }, []);
  if (!delivered || delivered.length === 0) return { pending: [], block: '' };
  return { pending: delivered, block: formatSteerInjectionBlock(delivered) };
}

export {
  STEERS_FILENAME,
  initAdvisorSessionSupervisor,
  checkPlanTodoGoalDrift,
  buildClientSteerCall,
  enqueueAdvisorSteer,
  peekPendingAdvisorSteers,
  acknowledgeAdvisorSteers,
  formatSteerInjectionBlock,
  consumeAdvisorSteerContext,
  extractDomainTokens
};
