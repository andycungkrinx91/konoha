/**
 * Always-on idle @advisor supervisor bootstrap, Plan/TODO/Goal drift
 * detection across all active agents, and direct client-native steering.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  AdvisorViolation,
  WorkflowStatusLike,
  checkPlanTodoGoalDrift,
  extractDomainTokens,
  initAdvisorSessionSupervisor,
  normalizeAgentName,
  normalizeClientKey,
  shellQuotePosix,
  stripControlChars
} from './advisor_drift';

const STEERS_FILENAME = '.konoha_advisor_steers.json';
// A re-flagged violation within this window is the same steer, not a new one.
const ADVISOR_STEER_COOLDOWN_MS = 90000;
// Beyond this the queue stops being a signal and starts being a transcript.
const ADVISOR_STEER_QUEUE_CAP = 30;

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
    summary: `${tool}(${JSON.stringify(call)})`
  });

  if (normClient === 'antigravity') return pack('native_message', 'send_message', { Recipient: recipient, Message: directive });
  if (normClient === 'claudecode') return pack('native_message', 'SendMessage', { to: recipient, message: directive, summary: `Advisor steer -> @${targetAgent}` });
  if (normClient === 'codex') return pack('native_input', 'send_input', { id: recipient, message: directive });
  if (normClient === 'omp') return pack('native_task_steer', 'task', { tasks: [{ name: `${targetAgent}-steer`, agent: targetAgent, task: directive }] });
  if (normClient === 'cursor' || normClient === 'opencode' || normClient === 'commandcode') {
    return pack('native_task_steer', normClient === 'cursor' ? 'Task' : 'task', { subagent_type: targetAgent, prompt: directive });
  }
  if (normClient === 'pi' && piSubagentSupported) return pack('pi_subagent_steer', 'subagent', { agent: targetAgent, task: directive });

  const cleanDirective = stripControlChars(directive);
  const cliArgs = ['node', '~/.konoha/bin/cli.js', 'run-agent', '--agent', targetAgent, '--task', cleanDirective];
  return {
    client: normClient,
    target_agent: targetAgent,
    transport: 'cli_steer',
    tool: 'run_command',
    args: cliArgs,
    command: `rtk node ~/.konoha/bin/cli.js run-agent --agent ${targetAgent} --task ${shellQuotePosix(cleanDirective)}`,
    summary: `rtk node ~/.konoha/bin/cli.js run-agent --agent ${targetAgent} --task "..."`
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

function _readSteerQueue(taskDir: string | null | undefined): AdvisorSteerRecord[] {
  const queuePath = _getSteerQueuePath(taskDir);
  if (!queuePath || !fs.existsSync(queuePath)) return [];
  try {
    if (fs.lstatSync(queuePath).isSymbolicLink()) return [];
    const parsed = JSON.parse(fs.readFileSync(queuePath, 'utf8')) as unknown;
    return Array.isArray(parsed) ? (parsed as AdvisorSteerRecord[]) : [];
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

  const record: AdvisorSteerRecord = {
    id: `steer-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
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

function peekPendingAdvisorSteers(taskDir: string | null | undefined, targetAgent: string | null = null): AdvisorSteerRecord[] {
  const queue = _readSteerQueue(taskDir);
  const norm = targetAgent ? normalizeAgentName(targetAgent) : null;
  return queue.filter((s) => s && s.status === 'pending' && (!norm || s.target_agent === norm));
}

function acknowledgeAdvisorSteers(
  taskDir: string | null | undefined,
  targetAgent: string | null = null,
  steerIds: string[] | null = null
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
      const matchAgent = !norm || item.target_agent === norm;
      const matchId = !idSet || idSet.has(item.id);
      if (matchAgent && matchId) {
        item.status = 'delivered';
        item.delivered_at = now;
        acked.push(item);
      }
    }
    if (acked.length > 0) _writeSteerQueue(taskDir, queue);
    return acked;
  }, []);
}

function formatSteerInjectionBlock(steers: AdvisorSteerRecord[] = []): string {
  if (!Array.isArray(steers) || steers.length === 0) return '';
  const items = steers.slice(-3).map((s) => `- ${s.directive}`).join('\n');
  return `[ADVISOR STEER DIRECTIVE — MANDATORY COURSE CORRECTION]\n${items}\nAcknowledge and realign immediately with the approved Plan, TODOs, and User Goals.`;
}

function consumeAdvisorSteerContext(
  taskDir: string | null | undefined,
  targetAgent: string | null = null
): { pending: AdvisorSteerRecord[]; block: string } {
  if (!taskDir) return { pending: [], block: '' };
  const norm = targetAgent ? normalizeAgentName(targetAgent) : null;
  const delivered = _withSteerQueueLock(taskDir, () => {
    const queue = _readSteerQueue(taskDir);
    const matched: AdvisorSteerRecord[] = [];
    const now = new Date().toISOString();
    for (const item of queue) {
      if (!item || item.status !== 'pending') continue;
      if (norm && item.target_agent !== norm) continue;
      item.status = 'delivered';
      item.delivered_at = now;
      matched.push({ ...item });
    }
    if (matched.length > 0) _writeSteerQueue(taskDir, queue);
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
