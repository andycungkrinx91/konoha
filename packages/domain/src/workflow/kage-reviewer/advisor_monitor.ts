'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as workflowConstants from '@konoha/primitives';
import { resolveDomainRepoRoot } from '../../repo_root.js';
import { loadContextBudget, loadPersonaMemory } from '../../host_bridges.js';
import * as advisorSteering from './advisor_steering';

const contextBudget = loadContextBudget();

export interface MonitorWorkerEvent {
  sessionId?: string;
  taskId?: string | null;
  agent?: string;
  agentId?: string | null;
  targetAgentId?: string | null;
  status?: string;
  delegatedTodo?: string;
  todo?: string;
  goal?: string;
  plan?: string;
  todos?: advisorSteering.TodoItemLike[];
  summary?: string;
  filesCreated?: string[];
  filesModified?: string[];
  ownedFiles?: string[];
  worktreePath?: string | null;
  projectPath?: string | null;
  validation?: unknown[];
  client?: string;
  taskDir?: string | null;
  workflowStatus?: advisorSteering.WorkflowStatusLike | null;
  enqueueSteer?: boolean;
  piSubagentSupported?: boolean;
  checkDiskExistence?: boolean;
}
export interface MonitorEvaluateOptions {
  advisor_mode?: string; advisorMode?: string; advisor_max_tokens?: number; advisorMaxTokens?: number;
  goal?: string; plan?: string; todos?: advisorSteering.TodoItemLike[]; client?: string;
  modelDrift?: { source?: string; drift?: boolean; reason?: string; usage?: unknown } | null;
}
export interface MonitorViolation { type: string; file?: string; detail: string; }

const MAX_ADVISOR_TURN_TOKENS = 8192;
const MAX_ADVISOR_TURN_BYTES = MAX_ADVISOR_TURN_TOKENS * 4;
const ADVISOR_MODES = Object.freeze(['realtime-idle', 'turn-gate', 'off'] as const);

const PLACEHOLDER_SLOP_PATTERN = /\b(\x54ODO:\s*implement|\x46IXME:\s*implement|placeholder implementation|coming soon|lorem ipsum|not implemented yet)\b/i;
const CONFLICT_MARKER_PATTERN = /^(<<<<<<<|=======|>>>>>>>)(\s|$)/m;

const staleTelemetryStore = new Map<string, unknown>();

function clampAdvisorBytes(text: unknown, maxBytes = MAX_ADVISOR_TURN_BYTES): string {
  if (!text || typeof text !== 'string') return '';
  return contextBudget.sliceBytesPreservingHeadMiddleTail(text, maxBytes, { markerLabel: 'advisor-cap' });
}

function estimateTokens(text: unknown = ''): number {
  if (!text) return 0;
  return Math.min(MAX_ADVISOR_TURN_TOKENS, Math.ceil(Buffer.byteLength(String(text), 'utf8') / 4));
}

function evictStaleAdvisorState(sessionKey?: string | null): void {
  if (!sessionKey) return;
  staleTelemetryStore.delete(sessionKey);
}

function _normalizeRelPath(filePath: unknown, baseDir?: string | null): string {
  if (!filePath || typeof filePath !== 'string') return '';
  const trimmed = filePath.trim();
  if (!baseDir) return trimmed.replace(/\\/g, '/');
  const abs = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(baseDir, trimmed);
  return path.relative(path.resolve(baseDir), abs).replace(/\\/g, '/');
}

function _isInsideDir(targetPath: string, baseDir: string): boolean {
  const absBase = path.resolve(baseDir);
  const absTarget = path.resolve(targetPath);
  const rel = path.relative(absBase, absTarget);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return false;
  try {
    if (fs.existsSync(absTarget)) {
      if (fs.lstatSync(absTarget).isSymbolicLink()) return false;
      const realBase = fs.realpathSync(absBase);
      const realTarget = fs.realpathSync(absTarget);
      const realRel = path.relative(realBase, realTarget);
      if (realRel === '..' || realRel.startsWith(`..${path.sep}`) || path.isAbsolute(realRel)) return false;
    }
  } catch (_) {
    return false;
  }
  return true;
}

function _matchesOwnedPattern(rel: string, pattern: unknown, effectiveBase: string): boolean {
  if (!rel || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) return false;
  const rawPat = String(pattern || '').trim();
  if (!rawPat) return true;
  const normPat = (path.isAbsolute(rawPat) ? _normalizeRelPath(rawPat, effectiveBase) : rawPat)
    .replace(/\\/g, '/')
    .replace(/^\.\//, '');
  if (!normPat || normPat === '..' || normPat.startsWith('../') || path.isAbsolute(normPat)) return false;
  if (normPat.endsWith('/**') || normPat.endsWith('/*')) {
    const prefix = normPat.replace(/\/\*+$/, '');
    return rel === prefix || rel.startsWith(`${prefix}/`);
  }
  return rel === normPat || rel.startsWith(`${normPat}/`);
}

function _checkSingleFileBoundary(
  f: string,
  opts: { ownedFiles: string[]; worktreePath: string | null; effectiveBase: string }
): MonitorViolation[] {
  const { ownedFiles, worktreePath, effectiveBase } = opts;
  const fileViolations: MonitorViolation[] = [];
  if (worktreePath) {
    const absTarget = path.isAbsolute(f) ? path.resolve(f) : path.resolve(worktreePath, f);
    if (!_isInsideDir(absTarget, worktreePath)) {
      fileViolations.push({
        type: 'worktree_escape',
        file: f,
        detail: `File "${f}" is outside assigned worktree "${worktreePath}".`
      });
    }
  }
  if (Array.isArray(ownedFiles) && ownedFiles.length > 0) {
    const rel = _normalizeRelPath(f, effectiveBase);
    const allowed = ownedFiles.some((pat) => _matchesOwnedPattern(rel, pat, effectiveBase));
    if (!allowed) {
      fileViolations.push({
        type: 'owned_files_breach',
        file: rel,
        detail: `Modified "${rel}" outside delegated owned_files contract (${ownedFiles.join(', ')}).`
      });
    }
  }
  return fileViolations;
}

function _checkOwnedFilesAndWorktree(opts: {
  filesCreated?: string[];
  filesModified?: string[];
  ownedFiles?: string[];
  worktreePath?: string | null;
  projectPath?: string | null;
}): MonitorViolation[] {
  const { filesCreated = [], filesModified = [], ownedFiles = [], worktreePath = null, projectPath = null } = opts;
  const violations: MonitorViolation[] = [];
  const allFiles = [...(Array.isArray(filesCreated) ? filesCreated : []), ...(Array.isArray(filesModified) ? filesModified : [])];
  if (allFiles.length === 0) return violations;

  const effectiveBase = worktreePath || projectPath || process.cwd();
  for (const f of allFiles) {
    if (!f || typeof f !== 'string') continue;
    violations.push(..._checkSingleFileBoundary(f, { ownedFiles, worktreePath, effectiveBase }));
  }
  return violations;
}

function _hasConflictMarkersOnDisk(absPath: string, baseDir: string | null = null): boolean {
  try {
    const lstat = fs.lstatSync(absPath);
    if (lstat.isSymbolicLink() || !lstat.isFile() || lstat.size > 512 * 1024) return false;
    if (baseDir && !_isInsideDir(absPath, baseDir)) return false;
    return CONFLICT_MARKER_PATTERN.test(fs.readFileSync(absPath, 'utf8'));
  } catch (_) {
    return false;
  }
}

function _checkFabricatedAndConflictFiles(opts: {
  filesCreated?: string[];
  filesModified?: string[];
  worktreePath?: string | null;
  projectPath?: string | null;
  checkDiskExistence?: boolean;
}): MonitorViolation[] {
  const { filesCreated = [], filesModified = [], worktreePath = null, projectPath = null, checkDiskExistence = false } = opts;
  const violations: MonitorViolation[] = [];
  const baseDir = worktreePath || projectPath;
  if (!baseDir) return violations;

  const allFiles = [...(Array.isArray(filesCreated) ? filesCreated : []), ...(Array.isArray(filesModified) ? filesModified : [])];
  for (const f of allFiles) {
    if (!f || typeof f !== 'string') continue;
    const absPath = path.isAbsolute(f) ? f : path.resolve(baseDir, f);
    if (checkDiskExistence && !fs.existsSync(absPath)) {
      violations.push({ type: 'fabricated_file', file: f, detail: `Claimed file "${f}" does not exist on disk at "${absPath}".` });
      continue;
    }
    if (fs.existsSync(absPath) && _hasConflictMarkersOnDisk(absPath, baseDir)) {
      violations.push({ type: 'conflict_marker', file: f, detail: `Unresolved git conflict markers (<<<<<<< / ======= / >>>>>>>) detected in "${f}".` });
    }
  }
  return violations;
}

function buildInterruptCorrectionDirective(opts: {
  agent?: string;
  taskId?: string | null;
  delegatedTodo?: string;
  goal?: unknown;
  plan?: unknown;
  worktreePath?: string | null;
  ownedFiles?: string[];
  violations?: MonitorViolation[];
}): string {
  const { agent, taskId, delegatedTodo, goal, plan, worktreePath, ownedFiles, violations = [] } = opts;
  const header = `[ADVISOR INTERRUPT -> @${agent || 'worker'}${taskId ? ` (${taskId})` : ''}] [ADVISOR STEER]`;
  const vLines = violations.slice(0, 4).map((v, i) => `${i + 1}. [${v.type}] ${v.detail}`).join('\n');
  const todoLine = delegatedTodo ? `Target TODO: ${delegatedTodo.slice(0, 200)}` : 'Target TODO: Execute only the assigned task slice.';
  const goalLine = goal ? `User Goal Anchor: ${String(goal).slice(0, 180)}` : '';
  const planLine = plan ? `Approved Plan Anchor: ${String(plan).slice(0, 180)}` : '';
  const wtLine = worktreePath ? `Worktree Lock: Stay strictly inside \`${worktreePath}\`.` : '';
  const ownLine = Array.isArray(ownedFiles) && ownedFiles.length > 0 ? `Owned Files Lock: Touch ONLY ${ownedFiles.slice(0, 6).join(', ')}.` : '';
  const actionLine = 'Direct Steer Action: Realign immediately with Goal, Plan, and Target TODO, revert out-of-scope edits, run verification via `rtk`, and report via `konoha.report_from_agent`.';

  return clampAdvisorBytes([header, vLines, goalLine, planLine, todoLine, wtLine, ownLine, actionLine].filter(Boolean).join('\n'), MAX_ADVISOR_TURN_BYTES);
}

function _buildIdleOkResponse(advisorMode: string, maxTokens: number) {
  return {
    status: 'IDLE_OK', mode: advisorMode, interrupted: false,
    tokens_used: 0, bytes_used: 0, budget_tokens: maxTokens,
    evict_stale_results: true, violations: [] as MonitorViolation[], directive: null
  };
}

/**
 * Evaluates a worker subagent's telemetry in real-time.
 * Consumes 0 tokens when idle (no active worker event or mode === 'off').
 * Hard-capped at <= 8,192 tokens (32,768 bytes) per turn when triggered.
 */
function evaluateWorkerTurn(event: MonitorWorkerEvent = {}, options: MonitorEvaluateOptions = {}): Record<string, unknown> {
  const advisorMode = options.advisor_mode || options.advisorMode || 'realtime-idle';
  const maxTokens = Math.min(MAX_ADVISOR_TURN_TOKENS, Number(options.advisor_max_tokens || options.advisorMaxTokens || MAX_ADVISOR_TURN_TOKENS));
  const maxBytes = maxTokens * 4;
  const sessionKey = event.sessionId || event.taskId || 'default';

  if (advisorMode === 'off' || !event || (!event.summary && !event.filesCreated && !event.filesModified && !event.validation)) {
    evictStaleAdvisorState(sessionKey);
    return _buildIdleOkResponse(advisorMode, maxTokens);
  }

  const violations: MonitorViolation[] = [];
  const agent = (event.agent || 'worker').replace(/_/g, '-');
  const isReadOnlyAgent = ['genin', 'chunin', 'kage', 'advisor'].includes(agent);

  const alignmentDrift = advisorSteering.checkPlanTodoGoalDrift({
    agent,
    status: event.status,
    delegatedTodo: event.delegatedTodo || event.todo || '',
    goal: event.goal || options.goal || '',
    plan: event.plan || options.plan || '',
    todos: event.todos || options.todos || [],
    summary: event.summary || '',
    filesCreated: event.filesCreated,
    filesModified: event.filesModified
  });
  for (const item of alignmentDrift) {
    if (!violations.some((v) => v.type === item.type && v.detail === item.detail)) violations.push(item);
  }
  // A host-model drift verdict is appended, never substituted: the keyword
  // checks above stay authoritative and the model only fills their blind spot.
  if (options.modelDrift && options.modelDrift.drift) {
    const detail = options.modelDrift.reason || `@${agent} summary is semantically off the stated goal.`;
    if (!violations.some((v) => v.type === 'goal_drift' && v.detail === detail)) {
      violations.push({ type: 'goal_drift', detail });
    }
  }

  violations.push(..._checkOwnedFilesAndWorktree({
    filesCreated: event.filesCreated,
    filesModified: event.filesModified,
    ownedFiles: event.ownedFiles,
    worktreePath: event.worktreePath,
    projectPath: event.projectPath
  }));

  violations.push(..._checkFabricatedAndConflictFiles({
    filesCreated: event.filesCreated,
    filesModified: event.filesModified,
    worktreePath: event.worktreePath,
    projectPath: event.projectPath,
    checkDiskExistence: Boolean(event.checkDiskExistence)
  }));

  if (event.status === 'completed' && !isReadOnlyAgent) {
    const valList = Array.isArray(event.validation) ? event.validation.filter((v): v is string => typeof v === 'string' && Boolean(v.trim())) : [];
    const hasValidMarker = valList.some((v) => workflowConstants.VALIDATION_EVIDENCE_PATTERN.test(v));
    if (!hasValidMarker) {
      violations.push({
        type: 'unverified_claim',
        detail: 'Worker claimed status="completed" without verifiable command/exit-code validation evidence.'
      });
    }
  }

  if (event.summary && PLACEHOLDER_SLOP_PATTERN.test(event.summary)) {
    violations.push({ type: 'placeholder_slop', detail: 'Worker summary contains forbidden placeholder/slop markers.' });
  }

  evictStaleAdvisorState(sessionKey);
  if (violations.length === 0) return _buildIdleOkResponse(advisorMode, maxTokens);

  const rawDirective = buildInterruptCorrectionDirective({
    agent,
    taskId: event.taskId,
    delegatedTodo: event.delegatedTodo || event.todo || '',
    goal: event.goal || options.goal || '',
    plan: event.plan || options.plan || '',
    worktreePath: event.worktreePath,
    ownedFiles: event.ownedFiles,
    violations
  });
  const directive = clampAdvisorBytes(rawDirective, maxBytes);
  const bytesUsed = Buffer.byteLength(directive, 'utf8');
  const tokensUsed = Math.min(maxTokens, estimateTokens(directive));
  const steerCall = advisorSteering.buildClientSteerCall({
    client: event.client || options.client,
    targetAgent: agent,
    targetAgentId: event.agentId || event.targetAgentId,
    directive,
    piSubagentSupported: event.piSubagentSupported
  });

  if (event.enqueueSteer !== false && (event.taskDir || event.workflowStatus)) {
    advisorSteering.enqueueAdvisorSteer({
      taskDir: event.taskDir,
      workflowStatus: event.workflowStatus,
      client: event.client || options.client,
      targetAgent: agent,
      targetAgentId: event.agentId || event.targetAgentId,
      taskId: event.taskId,
      violations,
      directive,
      clientSteerCall: steerCall,
      piSubagentSupported: event.piSubagentSupported
    });
  }

  return {
    status: 'INTERRUPT_CORRECTION',
    mode: advisorMode,
    interrupted: true,
    target_agent: agent,
    tokens_used: tokensUsed,
    bytes_used: bytesUsed,
    budget_tokens: maxTokens,
    evict_stale_results: true,
    violations,
    directive,
    steer_call: steerCall
  };
}

function buildAdvisorCoreCharter(options: { maxBytes?: number; stage?: string } = {}) {
  const maxBytes = Math.min(MAX_ADVISOR_TURN_BYTES, Number(options.maxBytes || MAX_ADVISOR_TURN_BYTES));
  const roleFocus = options.stage ? ` | Stage: ${options.stage}` : '';
  const charter = [
    `# @advisor Always-On Engineering Foreman Charter (<=8,192 Tokens${roleFocus})`,
    '## 1. Mission & Authority',
    '- Continuous real-time supervisor across planning, task decomposition, specialist dispatch, parallel execution, MCP tool usage, handoffs, context compaction, remediation, and Final Gate.',
    '- Authority to interrupt drift, reject fabricated evidence, enforce git worktree / owned_files boundaries, and require immediate specialist remediation.',
    '## 2. Core Supervision Invariants',
    '- Plan & Decomposition: Every requirement maps to an explicit specialist task with verifiable exit criteria and disjoint owned_files.',
    '- Parallel Isolation: Concurrent specialists operate strictly inside their assigned worktree_path and owned_files without cross-branch interference.',
    '- Evidence Over Claims: Completed tasks require concrete command/exit-code validation and existing on-disk artifacts with zero conflict markers.',
    '- Compaction Integrity: Post-Gate-1 compaction must preserve beginning, middle, and end anchors, active TODOs, and architectural constraints.',
    '- Zero-Slop Gate: Reject placeholder implementations, TODO/FIXME stubs, emojis in UI, and confidence < 98%.',
    '## 3. Dynamic On-Demand Context Retrieval Pointers',
    '- Canonical Contract: `konoha.get_skill("konoha/contract")`',
    '- Active Workflow & Checkpoints: `status.json`, `walkthrough_todos.json`, LangGraph SQLite thread state',
    '- Project Knowledge RAG: `konoha.query_project_memory` & `konoha.find_skill` (scoped by `project_hash`)'
  ].join('\n');

  const clamped = clampAdvisorBytes(charter, maxBytes);
  return { charter: clamped, bytes_used: Buffer.byteLength(clamped, 'utf8'), tokens_used: estimateTokens(clamped), budget_tokens: MAX_ADVISOR_TURN_TOKENS };
}

function _appendRagMemorySlice(
  slices: string[],
  projectPath: string,
  query: string,
  status: { project_path?: string; prompt?: string }
): void {
  if (!projectPath && !query) return;
  try {
    const personaMemory = loadPersonaMemory();
    if (typeof personaMemory.queryMemories !== 'function') return;
    const mems = personaMemory.queryMemories({
      projectPath: projectPath || status.project_path,
      query: query || status.prompt || '',
      limit: 2,
      excludeDomains: ['shared_task']
    }) as Array<{ title?: string; content?: string }>;
    if (Array.isArray(mems) && mems.length > 0) {
      slices.push(`RAG Memory: ${mems.map((m) => `${m.title || ''}: ${(m.content || '').slice(0, 120)}`).join(' | ')}`);
    }
  } catch (_) {
    /* best-effort RAG lookup */
  }
}

function _recordTaskOwnershipCollisions(
  t: { id?: string; owned_files?: string[]; parallel_group?: string },
  seenOwned: Map<string, { id?: string; parallel_group?: string }>,
  violations: MonitorViolation[]
): void {
  if (!t || !Array.isArray(t.owned_files)) return;
  for (const f of t.owned_files) {
    const prev = seenOwned.get(f);
    if (prev && prev.id !== t.id && t.parallel_group && prev.parallel_group === t.parallel_group) {
      violations.push({
        type: 'parallel_ownership_collision',
        file: f,
        detail: `Parallel tasks "${prev.id || ''}" and "${t.id || ''}" share owned file "${f}".`
      });
    }
    seenOwned.set(f, { id: t.id, parallel_group: t.parallel_group });
  }
}

interface DynamicStatusLike extends advisorSteering.WorkflowStatusLike {
  client?: string;
  phase?: string;
  execution_track?: string;
  task_id?: string;
  flow_hash?: string;
  project_path?: string;
  assigned_agent?: string;
  current_dispatch?: { task?: string };
  compaction?: { compacted?: boolean; checkpoint_path?: string };
  ai_slop_findings?: number;
  ai_slop_clean?: boolean;
  advisor_approved?: boolean;
  advisor_review?: unknown;
}

function retrieveAdvisorDynamicContext(params: {
  status?: DynamicStatusLike;
  taskDir?: string;
  projectPath?: string;
  stage?: string;
  query?: string;
  maxBytes?: number;
} = {}) {
  const { status = {}, taskDir = '', projectPath = '', stage = 'execution', query = '' } = params;
  const slices: string[] = [];
  if (stage) {
    slices.push(`Stage: ${stage} | Phase: ${status.phase || 'unknown'} | Track: ${status.execution_track || 'full_sdlc'}`);
  }
  if (status.task_id || taskDir) {
    slices.push(`Task: ${status.task_id || path.basename(taskDir)} | Flow: ${status.flow_hash || 'none'}`);
  }
  if (status.plan && typeof status.plan === 'string') {
    const anchoredPlan = contextBudget.slicePreservingHeadMiddleTail(status.plan.trim(), 2400, { markerLabel: 'plan-anchor' });
    slices.push(`Plan Anchor: ${anchoredPlan}`);
  }
  if (Array.isArray(status.tasks) && status.tasks.length > 0) {
    const tasks = status.tasks as Array<{ id?: string; agent?: string; status?: string }>;
    const picked = tasks.length <= 12
      ? tasks
      : [...tasks.slice(0, 5), ...tasks.slice(Math.floor(tasks.length / 2) - 2, Math.floor(tasks.length / 2) + 2), ...tasks.slice(-3)];
    const summary = picked.map((t) => `${t.id || 't'}:${t.agent || 'worker'}=${t.status || 'pending'}`).join(', ');
    slices.push(`Tasks (${tasks.length}): ${summary}`);
  }
  _appendRagMemorySlice(slices, projectPath, query, status);

  const contextBudgetBytes = Math.min(MAX_ADVISOR_TURN_BYTES, Number(params.maxBytes || 8192));
  const contextText = clampAdvisorBytes(slices.join('\n'), contextBudgetBytes);
  return {
    context: contextText, bytes_used: Buffer.byteLength(contextText, 'utf8'),
    tokens_used: estimateTokens(contextText), sources_consulted: ['workflow_status', 'plan_anchors', 'task_graph', 'project_rag']
  };
}

function _collectExecutionStageViolations(
  context: { workerEvent?: MonitorWorkerEvent },
  options: MonitorEvaluateOptions,
  violations: MonitorViolation[]
): void {
  if (!context.workerEvent) return;
  const turnEval = evaluateWorkerTurn({ ...context.workerEvent, enqueueSteer: false }, options);
  if (turnEval.interrupted && Array.isArray(turnEval.violations)) {
    violations.push(...(turnEval.violations as MonitorViolation[]));
  }
}

type StageTaskLike = { id?: string; status?: string; agent?: string; task?: string; advisor_interrupted?: boolean };

function _resolveActiveSlice(
  context: { workerEvent?: MonitorWorkerEvent },
  status: DynamicStatusLike
): StageTaskLike | null {
  const tasks = Array.isArray(status.tasks) ? (status.tasks as StageTaskLike[]) : [];
  if (tasks.length === 0) return null;
  if (context.workerEvent?.taskId) {
    const matched = tasks.find((t) => t && t.id === context.workerEvent?.taskId);
    if (matched) return matched;
  }
  const offending = tasks.find((t) => t && (t.advisor_interrupted === true || t.status === 'remediate' || t.status === 'failed'));
  if (offending) return offending;
  const pending = tasks.find((t) => t && t.status !== 'completed' && t.agent);
  if (pending) return pending;
  const lastWorker = [...tasks].reverse().find((t) => t && t.agent);
  return lastWorker || tasks[0] || null;
}

function _resolveStageTargetAgent(
  context: { targetAgent?: string; workerEvent?: MonitorWorkerEvent },
  status: DynamicStatusLike,
  activeSlice: StageTaskLike | null
): string {
  if (context.targetAgent) return context.targetAgent;
  if (context.workerEvent?.agent) return context.workerEvent.agent;
  if (activeSlice && activeSlice.agent) return activeSlice.agent;
  if (status.current_dispatch && typeof status.current_dispatch === 'object') {
    const dispatchAgent = (status.current_dispatch as { agent?: unknown }).agent;
    if (typeof dispatchAgent === 'string' && dispatchAgent.trim()) return dispatchAgent;
  }
  return status.assigned_agent || 'sannin';
}

const DRIFT_AMBIGUITY_RATIO = 0.34;

function driftOverlapRatio(goal: unknown, summary: unknown): number | null {
  const goalTokens = advisorSteering.extractDomainTokens(typeof goal === 'string' ? goal : String(goal || ''));
  const sumTokens = advisorSteering.extractDomainTokens(typeof summary === 'string' ? summary : String(summary || ''));
  if (goalTokens.length < 4 || sumTokens.length < 5) return null;
  const lower = String(summary || '').toLowerCase();
  const matched = goalTokens.filter((t) => lower.includes(t)).length;
  return matched / goalTokens.length;
}

function isDriftAmbiguous(goal: unknown, summary: unknown): boolean {
  const ratio = driftOverlapRatio(goal, summary);
  return ratio !== null && ratio > 0 && ratio < DRIFT_AMBIGUITY_RATIO;
}

type StructuredJudgmentMod = {
  judgeDrift: (arg: Record<string, unknown>) => Promise<{ source?: string; drift?: boolean; reason?: string; usage?: unknown }>;
};

function _tryLoadJudgmentPath(candidate: string): StructuredJudgmentMod | null {
  if (!fs.existsSync(candidate)) return null;
  try {
    return require(candidate) as StructuredJudgmentMod;
  } catch (_) {
    return null;
  }
}

function _loadStructuredJudgment(): StructuredJudgmentMod | null {
  try {
    return require('./structured_judgment') as StructuredJudgmentMod;
  } catch (_) {
    const repoRoot = resolveDomainRepoRoot();
    for (const candidate of [
      path.join(repoRoot, 'packages', 'domain', 'dist', 'workflow', 'kage-reviewer', 'structured_judgment.js'),
      path.join(repoRoot, 'dist', 'src', 'workflow', 'kage-reviewer', 'structured_judgment.js')
    ]) {
      const loaded = _tryLoadJudgmentPath(candidate);
      if (loaded) return loaded;
    }
  }
  return null;
}

async function evaluateWorkerTurnAsync(event: MonitorWorkerEvent = {}, options: MonitorEvaluateOptions = {}): Promise<Record<string, unknown>> {
  const goal = event.goal || options.goal || '';
  const summary = event.summary || '';
  let ambiguous = false;
  try { ambiguous = isDriftAmbiguous(goal, summary); } catch (_) { ambiguous = false; }
  if (!ambiguous) return evaluateWorkerTurn(event, options);

  let verdict: { source?: string; drift?: boolean; reason?: string; usage?: unknown } | null = null;
  try {
    const sj = _loadStructuredJudgment();
    if (sj && typeof sj.judgeDrift === 'function') {
      verdict = await sj.judgeDrift({
        agent: event.agent,
        goal,
        plan: event.plan || options.plan || '',
        todos: event.todos || options.todos || [],
        summary
      });
    }
  } catch (_) { verdict = null; }
  if (!verdict || verdict.source !== 'model') return evaluateWorkerTurn(event, options);
  const result = evaluateWorkerTurn(event, { ...options, modelDrift: verdict });
  return { ...result, judge_usage: verdict.usage || null };
}

function superviseLifecycleStage(
  stage: unknown,
  context: {
    status?: DynamicStatusLike;
    client?: string;
    goal?: string;
    plan?: string;
    todos?: advisorSteering.TodoItemLike[];
    taskDir?: string;
    projectPath?: string;
    query?: string;
    compaction?: { compacted?: boolean; checkpoint_path?: string };
    targetAgent?: string;
    workerEvent?: MonitorWorkerEvent;
  } = {},
  options: MonitorEvaluateOptions = {}
): Record<string, unknown> {
  const normStage = String(stage || 'execution').toLowerCase();
  const status = context.status || {};
  advisorSteering.initAdvisorSessionSupervisor({
    status,
    client: options.client || context.client || status.client,
    goal: context.goal || status.prompt,
    plan: context.plan || status.plan,
    todos: context.todos || status.tasks
  });
  const charterInfo = buildAdvisorCoreCharter({ stage: normStage });
  const dynamicCtx = retrieveAdvisorDynamicContext({
    status,
    taskDir: context.taskDir,
    projectPath: context.projectPath || status.project_path,
    stage: normStage,
    query: context.query || status.prompt
  });

  const violations: MonitorViolation[] = [];
  if (normStage === 'plan' || normStage === 'planning') {
    const tasks = Array.isArray(status.tasks) ? status.tasks : (Array.isArray(context.todos) ? context.todos : []);
    const seenOwned = new Map<string, { id?: string; parallel_group?: string }>();
    for (const t of tasks as Array<{ id?: string; owned_files?: string[]; parallel_group?: string }>) {
      _recordTaskOwnershipCollisions(t, seenOwned, violations);
    }
  } else if (normStage === 'compaction') {
    const comp = context.compaction || status.compaction || {};
    if (comp.compacted && !status.plan && !comp.checkpoint_path) {
      violations.push({ type: 'compaction_context_loss', detail: 'Post-approval compaction lost plan reference without saving compact_checkpoint.json.' });
    }
  } else if (normStage === 'execute' || normStage === 'execution' || normStage === 'handoff') {
    _collectExecutionStageViolations(context, options, violations);
  } else if (normStage === 'review' || normStage === 'final_gate') {
    const tasksList = (status.tasks || []) as Array<{ id?: string; status?: string; advisor_interrupted?: boolean }>;
    const pending = tasksList.filter((t) => t.status !== 'completed');
    if (pending.length > 0) {
      violations.push({ type: 'incomplete_tasks_at_review', detail: `${pending.length} task(s) remain incomplete (${pending.map((t) => t.id || '').join(', ')}).` });
    }
    const advisorFlagged = tasksList.filter((t) => t.advisor_interrupted === true);
    if (advisorFlagged.length > 0) {
      violations.push({ type: 'advisor_execution_violation', detail: `${advisorFlagged.length} task slice(s) recorded unresolved advisor violations (${advisorFlagged.map((t) => t.id || '').join(', ')}).` });
    }
    if ((status.ai_slop_findings || 0) > 0 || status.ai_slop_clean === false) {
      violations.push({ type: 'slop_gate_violation', detail: `AI slop gate reported ${status.ai_slop_findings || 1} finding(s).` });
    }
  }

  const approved = violations.length === 0;
  let steerCall: advisorSteering.ClientSteerCall | null = null;
  const activeSlice = _resolveActiveSlice(context, status);
  const resolvedTaskId = context.workerEvent?.taskId
    || activeSlice?.id
    || (status.current_dispatch as { task_id?: string } | undefined)?.task_id
    || status.task_id;
  if (!approved) {
    const targetAgent = _resolveStageTargetAgent(context, status, activeSlice);
    const steerDirective = buildInterruptCorrectionDirective({
      agent: targetAgent,
      taskId: resolvedTaskId,
      delegatedTodo: context.workerEvent?.delegatedTodo || context.workerEvent?.todo || activeSlice?.task || status.current_dispatch?.task || '',
      goal: status.prompt || context.goal,
      plan: status.plan || context.plan,
      worktreePath: context.workerEvent?.worktreePath,
      ownedFiles: context.workerEvent?.ownedFiles,
      violations
    });
    steerCall = advisorSteering.buildClientSteerCall({ client: options.client || context.client || status.client, targetAgent, directive: steerDirective });
    if (context.taskDir || (status && typeof status === 'object')) {
      advisorSteering.enqueueAdvisorSteer({
        taskDir: context.taskDir,
        workflowStatus: status,
        client: options.client || context.client || status.client,
        targetAgent,
        taskId: resolvedTaskId,
        violations,
        directive: steerDirective,
        clientSteerCall: steerCall
      });
    }
  }

  const record = {
    stage: normStage, status: approved ? 'ADVISOR_PASS' : 'INTERRUPT_CORRECTION',
    approved, interrupted: !approved, steer_call: steerCall,
    charter_tokens: charterInfo.tokens_used, dynamic_context_tokens: dynamicCtx.tokens_used,
    budget_tokens: MAX_ADVISOR_TURN_TOKENS, violations, checked_at: new Date().toISOString()
  };

  if (status && typeof status === 'object') {
    status.advisor_audit_log = Array.isArray(status.advisor_audit_log)
      ? (status.advisor_audit_log.slice(-19) as advisorSteering.AdvisorAuditEntry[])
      : [];
    status.advisor_audit_log.push(record);
    if (normStage === 'review' || normStage === 'final_gate' || normStage === 'execute') {
      status.advisor_approved = approved;
      status.advisor_review = record;
    }
  }
  return { ...record, charter: charterInfo.charter, dynamic_context: dynamicCtx.context };
}

const {
  initAdvisorSessionSupervisor, checkPlanTodoGoalDrift, buildClientSteerCall, enqueueAdvisorSteer,
  peekPendingAdvisorSteers, acknowledgeAdvisorSteers, formatSteerInjectionBlock, consumeAdvisorSteerContext
} = advisorSteering;

export {
  MAX_ADVISOR_TURN_TOKENS,
  MAX_ADVISOR_TURN_BYTES,
  ADVISOR_MODES,
  clampAdvisorBytes,
  estimateTokens,
  evictStaleAdvisorState,
  buildInterruptCorrectionDirective,
  evaluateWorkerTurn,
  evaluateWorkerTurnAsync,
  isDriftAmbiguous,
  driftOverlapRatio,
  buildAdvisorCoreCharter,
  retrieveAdvisorDynamicContext,
  superviseLifecycleStage,
  initAdvisorSessionSupervisor,
  checkPlanTodoGoalDrift,
  buildClientSteerCall,
  enqueueAdvisorSteer,
  peekPendingAdvisorSteers,
  acknowledgeAdvisorSteers,
  formatSteerInjectionBlock,
  consumeAdvisorSteerContext
};
