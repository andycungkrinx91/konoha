'use strict';

import fs = require('fs');
import path = require('path');
import crypto = require('crypto');
import { getConfigValue } from './config_access.js';
import { slicePreservingHeadMiddleTail } from './context_budget.js';
import { loadPrimitives } from './primitives_bridge.js';
import { extractStatusLanguageMetadata, type TaskLanguageContract } from './task_language_contract.js';
import { resolvePackageRoot, requireHostModule } from './host_module_loader.js';
import type Database = require('./sqlite_driver.js');

function _loadCheckpointerModule(): CheckpointerModule {
  const domainPackage = '@konoha/domain';
  try {
    return require(domainPackage) as CheckpointerModule;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code && code !== 'MODULE_NOT_FOUND' && code !== 'ERR_MODULE_NOT_FOUND') throw err;
  }
  const distCandidate = path.join(resolvePackageRoot(__dirname), 'packages', 'domain', 'dist', 'langgraph_checkpointer.js');
  if (fs.existsSync(distCandidate)) {
    return require(distCandidate) as CheckpointerModule;
  }
  return requireHostModule<CheckpointerModule>('langgraph_checkpointer');
}

const { redactSecrets: bridgeRedactSecrets } = loadPrimitives();

interface CompactionTodoItem {
  id?: string;
  status?: string;
  agent?: string;
  content?: string;
  task?: string;
}

interface WorkflowStatusLike {
  task_id?: string;
  project_path?: string;
  prompt?: string;
  original_prompt?: string;
  original_prompt_hash?: string;
  language_contract?: TaskLanguageContract;
  client?: string;
  assigned_agent?: string;
  phase?: string;
  plan?: string;
  tasks?: CompactionTodoItem[];
  agent_snapshots?: Record<string, CompactionRecord>;
  compaction?: CompactionMetadata;
  [key: string]: unknown;
}

interface CompactionThreadRef {
  clean_agent: string;
  thread_id: string;
  checkpoint_ns: string;
}

interface CompactionSnapshotTodo {
  id?: string;
  status?: string;
  agent?: string;
  content: string;
}

interface CompactionRecord {
  ts: string;
  trigger: string;
  agent: string;
  task_id: string;
  project_path: string;
  task: string;
  todo: CompactionSnapshotTodo[];
  work: string;
  progress: string;
  latest_condition: string;
  quota_tokens: number;
  observed_input_tokens: number;
  language_contract?: TaskLanguageContract;
  language_anchor?: string;
  [key: string]: unknown;
}

interface CompactionMetadata {
  compacted: boolean;
  compacted_at: string;
  backend: string;
  checkpoint_persisted: boolean;
  trigger: string;
  auto_continue: boolean;
  quota_tokens: number;
  observed_input_tokens: number;
  thread_id: string;
  checkpoint_ns: string;
  checkpoint_id: string | null;
  latest_condition: string;
  preserved_anchors: string[];
  language_contract?: TaskLanguageContract;
  language_anchor?: string;
}

interface CompactionCaptureResult {
  ok: boolean;
  backend: string;
  thread_id: string;
  checkpoint_ns: string;
  checkpoint_id: string | null;
  error?: string;
  record: CompactionRecord;
}

interface CompactionBuildResult {
  compacted: boolean;
  backend: string;
  checkpoint_persisted: boolean;
  auto_continue: boolean;
  quota_tokens: number;
  observed_input_tokens: number;
  thread_id: string;
  checkpoint_ns: string;
  checkpoint_id: string | null;
  latest_condition: string;
  checkpoint_block: string;
  agent_snapshots: Record<string, CompactionRecord>;
  compaction: CompactionMetadata;
}

interface QuotaEvaluationResult {
  triggered: boolean;
  backend?: string;
  checkpoint_persisted?: boolean;
  thread_id?: string;
  checkpoint_ns?: string;
  checkpoint_id?: string | null;
  quota_tokens: number;
  observed_input_tokens: number;
  post_compaction_tokens?: number;
  auto_continue: boolean;
  latest_condition?: string;
  checkpoint_block?: string;
}

interface TodoSyncOutput {
  todos?: CompactionTodoItem[];
  client_todo_directive?: string;
  [key: string]: unknown;
}

interface TodoHelpersLike {
  markAgentTodoInProgress: (status: WorkflowStatusLike, agent: string) => void;
  syncTodoAndWalkthrough: (
    status: WorkflowStatusLike,
    opts: { client: string; taskDir: string; taskId?: string; syncDb: boolean }
  ) => TodoSyncOutput;
  formatTodoSyncBlock: (directive?: string, todos?: CompactionTodoItem[]) => string;
}

interface WorkflowHelpersLike {
  loadWorkflowStatus: (taskDir: string) => WorkflowStatusLike;
  saveWorkflowStatus: (taskDir: string, status: WorkflowStatusLike) => void;
}

interface PrepareTurnEnvelopeInput {
  opts?: {
    taskDir?: string;
    task?: string;
    taskId?: string;
    observedInputTokens?: number;
    agentInputTokenQuota?: number;
  };
  dbAgentName?: string;
  spawnClient?: string;
  resolvedProjPath?: string;
  resolvedSessionId?: string;
  sdlcConfig?: { agent_input_token_quota?: number | string | null } | null;
  effTaskDir?: string;
  instructions?: string;
  extraBytes?: number;
  todoHelpers: TodoHelpersLike;
  workflowHelpers: WorkflowHelpersLike;
}

type DbModule = typeof import('./db.js');
interface CheckpointerSaverLike {
  putCheckpointSync: (opts: {
    threadId: string;
    checkpointNs: string;
    channelValues: Record<string, unknown>;
    metadata: Record<string, unknown>;
  }) => { thread_id: string; checkpoint_ns: string; checkpoint_id: string | null };
  getLatestCheckpointSync: (opts: {
    threadId: string;
    checkpointNs: string;
  }) => (Record<string, unknown> & { checkpoint?: { channel_values?: unknown } }) | null;
}
interface CheckpointerModule {
  KonohaCheckpointSaver: new (conn: Database) => CheckpointerSaverLike;
}
type SwallowedErrorModule = typeof import('./swallowed_error.js');

interface CompactionStateOptions {
  taskDir?: string;
  projectPath?: string;
  sessionId?: string;
  agent?: string;
  task?: string;
  taskId?: string;
  todos?: CompactionTodoItem[] | null;
  work?: string;
  progress?: string;
  contextText?: string;
  latestCondition?: string;
  quotaTokens?: number | null;
  observedInputTokens?: number;
  trigger?: string;
  status?: WorkflowStatusLike | null;
  dbPath?: string | null;
  saveStatusFn?: ((dir: string, s: WorkflowStatusLike) => void) | null;
}

function _redactSecrets(str: unknown): string {
  return bridgeRedactSecrets(typeof str === 'string' ? str : String(str || ''));
}

const DEFAULT_AGENT_INPUT_TOKEN_QUOTA = 100000;
const QUOTA_MIN = 1000;
const QUOTA_MAX = 2000000;
const MAX_AGENT_TOKEN_ENTRIES = 2048;
const UNSAFE_AGENT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const AGENT_INPUT_TOKENS = new Map<string, number>();

function _sanitizeAgentKey(agent: unknown): string {
  const raw = typeof agent === 'string' && agent ? agent : 'sannin';
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]/g, '-').toLowerCase();
  if (!cleaned || UNSAFE_AGENT_KEYS.has(cleaned)) return 'sannin';
  return cleaned;
}

function _setBoundedTokenCount(tokenMap: Map<string, number> | null | undefined, key: string, value: number): void {
  if (!tokenMap || !key) return;
  if (tokenMap.has(key)) tokenMap.delete(key);
  while (tokenMap.size >= MAX_AGENT_TOKEN_ENTRIES) {
    const oldestKey = tokenMap.keys().next().value;
    if (oldestKey === undefined) break;
    tokenMap.delete(oldestKey);
  }
  tokenMap.set(key, value);
}

function resetAgentInputTokens(agentTokenKey: string | null = null): void {
  if (!agentTokenKey) {
    AGENT_INPUT_TOKENS.clear();
    return;
  }
  AGENT_INPUT_TOKENS.delete(agentTokenKey);
}

function _clampQuota(value: unknown, minVal = QUOTA_MIN): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < minVal) return null;
  return Math.min(QUOTA_MAX, Math.max(minVal, Math.floor(num)));
}

/**
 * Resolve the active per-agent input token quota from explicit override,
 * `KONOHA_AGENT_INPUT_TOKEN_QUOTA`, project SDLC config, or global config.
 */
function resolveDynamicInputQuota(
  { explicitQuota, sdlcConfig }: { explicitQuota?: unknown; sdlcConfig?: { agent_input_token_quota?: unknown } | null } = {}
): number {
  const fromExplicit = _clampQuota(explicitQuota, QUOTA_MIN);
  if (fromExplicit !== null) return fromExplicit;
  const fromEnv = _clampQuota(process.env.KONOHA_AGENT_INPUT_TOKEN_QUOTA);
  if (fromEnv !== null) return fromEnv;
  const fromSdlc = _clampQuota(sdlcConfig && sdlcConfig.agent_input_token_quota);
  if (fromSdlc !== null) return fromSdlc;
  const fromCfg = _clampQuota(getConfigValue('agent_input_token_quota', DEFAULT_AGENT_INPUT_TOKEN_QUOTA));
  return fromCfg !== null ? fromCfg : DEFAULT_AGENT_INPUT_TOKEN_QUOTA;
}

function resolveCompactionThreadRef(
  { taskId, taskDir, sessionId, agent }: { taskId?: string; taskDir?: string; sessionId?: string; agent?: string } = {}
): CompactionThreadRef {
  const cleanAgent = _sanitizeAgentKey(agent);
  let threadId: string;
  if (taskId) {
    threadId = String(taskId).slice(0, 128);
  } else if (taskDir) {
    const absDir = path.resolve(taskDir);
    const scopeHash = crypto.createHash('sha256').update(absDir).digest('hex').slice(0, 8);
    threadId = `${path.basename(absDir)}-${scopeHash}`.slice(0, 128);
  } else if (sessionId) {
    threadId = `sess-${String(sessionId)}`.slice(0, 128);
  } else {
    threadId = `anon-${crypto.randomBytes(8).toString('hex')}`;
  }
  return {
    clean_agent: cleanAgent,
    thread_id: threadId,
    checkpoint_ns: `agent:${cleanAgent}`
  };
}

function _summarizeTodoProgress(todos: CompactionTodoItem[] | null | undefined): string {
  if (!Array.isArray(todos) || todos.length === 0) return '0/0 completed';
  const done = todos.filter((t) => t && t.status === 'completed').length;
  const active = todos.filter((t) => t && t.status === 'in_progress').map((t) => t.id || t.content).slice(0, 2);
  return active.length > 0 ? `${done}/${todos.length} completed (active: ${active.join(', ')})` : `${done}/${todos.length} completed`;
}

function _compactField(value: unknown, maxChars: number): string {
  const text = typeof value === 'string' ? value.trim() : (value ? JSON.stringify(value) : '');
  if (!text) return '';
  return text.length > maxChars ? slicePreservingHeadMiddleTail(text, maxChars, { markerLabel: 'quota-compact' }) : text;
}

function _closeQuietly(conn: Database | null): void {
  if (!conn) return;
  try {
    conn.close();
  } catch (_) {
    /* best-effort close */
  }
}

/**
 * Persist a per-agent compaction snapshot directly in LangGraph SQLite checkpoint state
 * (`lg_checkpoints`, namespace `agent:<name>`) and attach it to `status.agent_snapshots`.
 */
function captureLangGraphCompactionState({
  taskDir = '',
  projectPath = '',
  sessionId = '',
  agent = 'sannin',
  task = '',
  taskId = '',
  todos = null,
  work = '',
  progress = '',
  latestCondition = '',
  quotaTokens = DEFAULT_AGENT_INPUT_TOKEN_QUOTA,
  observedInputTokens = 0,
  trigger = 'input_token_quota',
  status = null,
  dbPath = null
}: CompactionStateOptions = {}): CompactionCaptureResult {
  const statusTasks = status && Array.isArray(status.tasks) ? status.tasks : [];
  const effectiveTodos: CompactionTodoItem[] = Array.isArray(todos) ? todos : statusTasks;
  const ref = resolveCompactionThreadRef({ taskId: taskId || (status && status.task_id) || '', taskDir, sessionId, agent });
  const cleanAgent = ref.clean_agent;
  const langMeta = extractStatusLanguageMetadata(status as Record<string, unknown> | null, 'context_compaction');
  const record: CompactionRecord = {
    ts: new Date().toISOString(),
    trigger: trigger || 'input_token_quota',
    agent: cleanAgent,
    task_id: ref.thread_id,
    project_path: _redactSecrets(projectPath || (status && status.project_path) || ''),
    task: _redactSecrets(_compactField(task || (status && status.prompt) || '', 400)),
    todo: effectiveTodos.map((t) => ({
      id: t.id,
      status: t.status,
      agent: t.agent,
      content: _redactSecrets(_compactField(t.content || t.task || '', 120))
    })),
    work: _redactSecrets(_compactField(work || (status && status.plan) || '', 500)),
    progress: _redactSecrets(progress || _summarizeTodoProgress(effectiveTodos)),
    latest_condition: _redactSecrets(_compactField(latestCondition || '', 900)),
    quota_tokens: Number.isFinite(Number(quotaTokens)) ? Number(quotaTokens) : DEFAULT_AGENT_INPUT_TOKEN_QUOTA,
    observed_input_tokens: Number.isFinite(Number(observedInputTokens)) ? Number(observedInputTokens) : 0,
    ...(langMeta ? { language_contract: langMeta.contract, language_anchor: langMeta.anchor } : {})
  };
  if (status && typeof status === 'object') {
    status.agent_snapshots = { ...status.agent_snapshots, [cleanAgent]: record };
  }
  let conn: Database | null = null;
  try {
    const db = require('./db.js') as DbModule;
    const { KonohaCheckpointSaver } = _loadCheckpointerModule();
    conn = db.getDb(dbPath);
    const saver = new KonohaCheckpointSaver(conn);
    const saved = saver.putCheckpointSync({
      threadId: ref.thread_id,
      checkpointNs: ref.checkpoint_ns,
      channelValues: record,
      metadata: {
        source: 'compaction',
        trigger: record.trigger,
        agent: cleanAgent,
        quota_tokens: record.quota_tokens,
        observed_input_tokens: record.observed_input_tokens
      }
    });
    return {
      ok: true,
      backend: 'langgraph_state',
      thread_id: saved.thread_id,
      checkpoint_ns: saved.checkpoint_ns,
      checkpoint_id: saved.checkpoint_id,
      record
    };
  } catch (err) {
    return {
      ok: false,
      backend: 'langgraph_state',
      thread_id: ref.thread_id,
      checkpoint_ns: ref.checkpoint_ns,
      checkpoint_id: null,
      error: err instanceof Error ? err.message : String(err),
      record
    };
  } finally {
    _closeQuietly(conn);
  }
}

function getLatestLangGraphCompactionState({
  taskId = '',
  taskDir = '',
  sessionId = '',
  agent = 'sannin',
  dbPath = null
}: {
  taskId?: string;
  taskDir?: string;
  sessionId?: string;
  agent?: string;
  dbPath?: string | null;
} = {}): (Record<string, unknown> & { state: unknown }) | null {
  const ref = resolveCompactionThreadRef({ taskId, taskDir, sessionId, agent });
  let conn: Database | null = null;
  let row: ReturnType<InstanceType<CheckpointerModule['KonohaCheckpointSaver']>['getLatestCheckpointSync']> = null;
  try {
    const db = require('./db.js') as DbModule;
    const { KonohaCheckpointSaver } = _loadCheckpointerModule();
    conn = db.getDb(dbPath);
    row = new KonohaCheckpointSaver(conn).getLatestCheckpointSync({ threadId: ref.thread_id, checkpointNs: ref.checkpoint_ns });
  } catch (_) {
    return null;
  } finally {
    _closeQuietly(conn);
  }
  if (!row) return null;
  return { ...row, state: (row.checkpoint && row.checkpoint.channel_values) || null };
}

/**
 * Compact active context using Head+Middle+Tail slicing, write a LangGraph checkpoint,
 * update `status.compaction` + `status.agent_snapshots`, and build the auto-continue checkpoint block.
 */
function compactAndBuildLatestCondition({
  taskDir = '',
  projectPath = '',
  sessionId = '',
  agent = 'sannin',
  task = '',
  taskId = '',
  todos = null,
  work = '',
  progress = '',
  contextText = '',
  quotaTokens = null,
  observedInputTokens = 0,
  trigger = 'input_token_quota',
  status = null,
  dbPath = null,
  saveStatusFn = null
}: CompactionStateOptions = {}): CompactionBuildResult {
  const effectiveQuota = resolveDynamicInputQuota({ explicitQuota: quotaTokens });
  const observed = Number.isFinite(Number(observedInputTokens)) ? Math.floor(Number(observedInputTokens)) : 0;
  const statusTasks = status && Array.isArray(status.tasks) ? status.tasks : [];
  const effectiveTodos: CompactionTodoItem[] = Array.isArray(todos) ? todos : statusTasks;
  const effProgress = _redactSecrets(progress || _summarizeTodoProgress(effectiveTodos));
  const langMeta = extractStatusLanguageMetadata(status as Record<string, unknown> | null, 'context_compaction');
  const combinedWork = [work, contextText].filter(Boolean).join('\n');
  const rawWork = combinedWork || (status && status.plan) || '';
  const compactedWork = _compactField(rawWork, 650);
  const todoStatusRank = (st?: string): number => (st === 'in_progress' ? 0 : (st === 'completed' ? 3 : (st === 'failed' ? 2 : 1)));
  const prioritizedTodos = [...effectiveTodos].sort((a, b) => todoStatusRank(a?.status) - todoStatusRank(b?.status));
  const todoBrief = prioritizedTodos.slice(0, 6).map((t) => `${t.id}[${t.status}]`).join(', ');
  const rawCondition = [
    `Agent=@${agent || 'sannin'}`,
    langMeta ? `Lang=${langMeta.anchor}` : '',
    `Progress=${effProgress}`,
    todoBrief ? `Todos=${todoBrief}` : '',
    compactedWork ? `Context=${compactedWork}` : ''
  ].filter(Boolean).join(' | ');
  const latestCondition = _redactSecrets(slicePreservingHeadMiddleTail(rawCondition, 900, { markerLabel: 'latest-condition' }));

  const capture = captureLangGraphCompactionState({
    taskDir, projectPath, sessionId, agent, task, taskId,
    todos: effectiveTodos, work: rawWork, progress: effProgress,
    latestCondition, quotaTokens: effectiveQuota, observedInputTokens: observed,
    trigger, status, dbPath
  });

  const safeAgent = _sanitizeAgentKey(agent);
  const compactionMeta: CompactionMetadata = {
    compacted: true,
    compacted_at: new Date().toISOString(),
    backend: 'langgraph_state',
    checkpoint_persisted: capture.ok === true,
    trigger: trigger || 'input_token_quota',
    auto_continue: true,
    quota_tokens: effectiveQuota,
    observed_input_tokens: observed,
    thread_id: capture.thread_id,
    checkpoint_ns: capture.checkpoint_ns,
    checkpoint_id: capture.checkpoint_id || null,
    latest_condition: latestCondition,
    preserved_anchors: ['head', 'middle', 'tail'],
    ...(langMeta ? { language_contract: langMeta.contract, language_anchor: langMeta.anchor } : {})
  };
  if (status && typeof status === 'object') {
    status.compaction = compactionMeta;
    if (typeof saveStatusFn === 'function' && taskDir) {
      // A lost status write leaves the task looking untouched after a compaction.
      try {
        saveStatusFn(taskDir, status);
      } catch (err) {
        (require('./swallowed_error.js') as SwallowedErrorModule).swallow(err, 'context_compaction#saveStatus', { fatal: true });
      }
    }
  }
  const checkpointBlock = [
    '## LATEST CONDITION CHECKPOINT (Auto-Continue)',
    `- Agent: @${safeAgent} | Quota: ${observed}/${effectiveQuota} tokens | Progress: ${effProgress}`,
    `- LangGraph State: thread=${capture.thread_id} ns=${capture.checkpoint_ns}${capture.checkpoint_id ? ` ckpt=${capture.checkpoint_id}` : ''}`,
    langMeta ? `- Language Contract: ${langMeta.anchor}` : '',
    `- Latest Condition: ${latestCondition}`,
    '- Auto-Continue: Context compacted with Head+Middle+Tail preservation. Resume execution immediately from this LangGraph checkpoint.'
  ].filter(Boolean).join('\n');

  return {
    compacted: true,
    backend: 'langgraph_state',
    checkpoint_persisted: capture.ok === true,
    auto_continue: true,
    quota_tokens: effectiveQuota,
    observed_input_tokens: observed,
    thread_id: capture.thread_id,
    checkpoint_ns: capture.checkpoint_ns,
    checkpoint_id: capture.checkpoint_id || null,
    latest_condition: latestCondition,
    checkpoint_block: checkpointBlock,
    agent_snapshots: status && status.agent_snapshots ? status.agent_snapshots : { [safeAgent]: capture.record },
    compaction: compactionMeta
  };
}

function evaluateAgentQuotaTurn({
  tokenMap,
  agentTokenKey,
  observedInputTokens,
  explicitQuota,
  sdlcConfig,
  taskDir,
  projectPath,
  sessionId,
  agent,
  task,
  taskId,
  todos,
  work,
  contextText,
  status,
  dbPath,
  saveStatusFn
}: {
  tokenMap?: Map<string, number>;
  agentTokenKey: string;
  observedInputTokens?: number;
  explicitQuota?: number;
  sdlcConfig?: { agent_input_token_quota?: number | string | null } | null;
  taskDir?: string;
  projectPath?: string;
  sessionId?: string;
  agent?: string;
  task?: string;
  taskId?: string;
  todos?: CompactionTodoItem[] | null;
  work?: string;
  contextText?: string;
  status?: WorkflowStatusLike | null;
  dbPath?: string | null;
  saveStatusFn?: ((dir: string, s: WorkflowStatusLike) => void) | null;
}): QuotaEvaluationResult {
  const quotaTokens = resolveDynamicInputQuota({ explicitQuota, sdlcConfig });
  const prev = tokenMap ? (tokenMap.get(agentTokenKey) || 0) : 0;
  const accumulated = prev + Math.max(0, Number(observedInputTokens) || 0);
  if (accumulated < quotaTokens) {
    _setBoundedTokenCount(tokenMap, agentTokenKey, accumulated);
    return { triggered: false, quota_tokens: quotaTokens, observed_input_tokens: accumulated, auto_continue: false };
  }
  const compacted = compactAndBuildLatestCondition({
    taskDir, projectPath, sessionId, agent, task, taskId, todos, work, contextText,
    quotaTokens, observedInputTokens: accumulated, trigger: 'input_token_quota', status, dbPath, saveStatusFn
  });
  const postCompactionTokens = Math.max(1, Math.ceil(Buffer.byteLength(compacted.checkpoint_block || '', 'utf8') / 3.5));
  _setBoundedTokenCount(tokenMap, agentTokenKey, postCompactionTokens);
  return {
    triggered: true,
    backend: 'langgraph_state',
    checkpoint_persisted: compacted.checkpoint_persisted === true,
    thread_id: compacted.thread_id,
    checkpoint_ns: compacted.checkpoint_ns,
    checkpoint_id: compacted.checkpoint_id,
    quota_tokens: quotaTokens,
    observed_input_tokens: accumulated,
    post_compaction_tokens: postCompactionTokens,
    auto_continue: true,
    latest_condition: compacted.latest_condition,
    checkpoint_block: compacted.checkpoint_block
  };
}

function prepareAgentTurnEnvelope({
  opts = {},
  dbAgentName = 'sannin',
  spawnClient = 'universal',
  resolvedProjPath = '',
  resolvedSessionId = 'default',
  sdlcConfig = null,
  effTaskDir = '',
  instructions = '',
  extraBytes = 0,
  todoHelpers,
  workflowHelpers
}: PrepareTurnEnvelopeInput): { instructions: string; todoSync: TodoSyncOutput; quotaCheck: QuotaEvaluationResult } {
  const hasExplicitTaskDir = Boolean(opts.taskDir && effTaskDir);
  const statusFile = hasExplicitTaskDir ? path.join(effTaskDir, 'status.json') : '';
  const hasStatusFile = Boolean(statusFile && fs.existsSync(statusFile));
  const wfStatus: WorkflowStatusLike = hasStatusFile
    ? workflowHelpers.loadWorkflowStatus(effTaskDir)
    : { prompt: opts.task || '', client: spawnClient, assigned_agent: dbAgentName, phase: 'execute' };
  if (!wfStatus.prompt && opts.task) wfStatus.prompt = opts.task;
  if (!wfStatus.client) wfStatus.client = spawnClient;
  todoHelpers.markAgentTodoInProgress(wfStatus, dbAgentName);
  const todoSync = todoHelpers.syncTodoAndWalkthrough(wfStatus, {
    client: spawnClient,
    taskDir: hasExplicitTaskDir ? effTaskDir : '',
    taskId: opts.taskId,
    syncDb: Boolean(opts.taskId)
  });
  if (hasStatusFile) {
    try {
      workflowHelpers.saveWorkflowStatus(effTaskDir, wfStatus);
    } catch (err) {
      (require('./swallowed_error.js') as SwallowedErrorModule).swallow(err, 'context_compaction#saveWorkflowStatus', { fatal: true });
    }
  }

  const rawObserved = Number.isFinite(Number(opts.observedInputTokens)) && Number(opts.observedInputTokens) > 0
    ? Number(opts.observedInputTokens)
    : Math.max(1, Math.ceil((Buffer.byteLength(instructions || '', 'utf8') + extraBytes) / 3.5));
  const quotaCheck = evaluateAgentQuotaTurn({
    tokenMap: AGENT_INPUT_TOKENS,
    agentTokenKey: `${resolvedSessionId}:${dbAgentName}`,
    observedInputTokens: rawObserved,
    explicitQuota: opts.agentInputTokenQuota,
    sdlcConfig,
    taskDir: effTaskDir,
    projectPath: resolvedProjPath,
    sessionId: resolvedSessionId,
    agent: dbAgentName,
    task: opts.task || '',
    taskId: opts.taskId || '',
    todos: todoSync.todos,
    work: wfStatus.plan || '',
    contextText: instructions,
    status: hasStatusFile ? wfStatus : null,
    saveStatusFn: hasStatusFile ? workflowHelpers.saveWorkflowStatus : null
  });

  const hasActiveWorkflowContext = hasExplicitTaskDir || hasStatusFile || Boolean(opts.taskId);
  const todoLine = hasActiveWorkflowContext
    ? todoHelpers.formatTodoSyncBlock(todoSync.client_todo_directive, todoSync.todos)
    : '';
  let nextInstructions = instructions;
  if (quotaCheck.triggered && quotaCheck.checkpoint_block) {
    nextInstructions = `${quotaCheck.checkpoint_block}\n\n${slicePreservingHeadMiddleTail(instructions, 1800, { markerLabel: 'quota-body' })}`;
  }
  if (todoLine && !nextInstructions.includes('[TODO SYNC]')) {
    nextInstructions = `${nextInstructions}\n\n${todoLine}`;
  }
  return { instructions: nextInstructions, todoSync, quotaCheck };
}

export = {
  DEFAULT_AGENT_INPUT_TOKEN_QUOTA, QUOTA_MIN, QUOTA_MAX, AGENT_INPUT_TOKENS, resetAgentInputTokens,
  resolveDynamicInputQuota, resolveCompactionThreadRef, captureLangGraphCompactionState,
  getLatestLangGraphCompactionState, compactAndBuildLatestCondition, evaluateAgentQuotaTurn, prepareAgentTurnEnvelope
};
