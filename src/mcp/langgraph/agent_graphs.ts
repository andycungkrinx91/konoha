'use strict';

import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { END, MemorySaver, StateGraph } from '@langchain/langgraph';
import { swallow } from '@konoha/kernel';
import {
  AGENT_GRAPH_SPECS,
  AgentWorkflowState,
  SPECIALIST_AGENT_IDS,
  type AgentGraphSpec,
  type SpecialistAgentId
} from './agent_graph_specs';
import { KonohaCheckpointSaver } from './checkpointer';

const { getDb, registerDbCloseListener } = require('../../db') as typeof import('../../db');

export const ALL_AGENT_GRAPH_IDS: readonly string[] = Object.freeze(['sannin', ...SPECIALIST_AGENT_IDS]);

export type SpecialistRunnerFn = (agentName: string, options: Record<string, unknown>) => string | Promise<string>;

export interface RunSpecialistGraphInput {
  task?: unknown;
  context?: unknown;
  constraints?: unknown;
  skills?: unknown;
  tasteDials?: unknown;
  projectPath?: string | null;
  taskDir?: string | null;
  sessionId?: string | null;
  flowHash?: string | null;
  taskId?: string | null;
  client?: string | null;
  worktree?: unknown;
  callerIdentity?: string | null;
  parentThreadId?: string | null;
  threadId?: string | null;
  rawArgs?: Record<string, unknown>;
}

export interface SpecialistGraphRunResult {
  rawOutput: string;
  parsedOutput: Record<string, unknown> | null;
  graphName: string;
  threadId: string;
  parentThreadId: string;
  nodesVisited: string[];
  checkpointPersisted: boolean;
}

type StateLike = typeof AgentWorkflowState.State;

export interface CompiledSpecialistGraph {
  invoke: (input: Record<string, unknown>, config?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  updateState: (config: Record<string, unknown>, values: Record<string, unknown>) => Promise<unknown>;
}

interface CachedSpecialistGraph {
  sqliteBacked: boolean;
  dbPath: string;
  conn: { open?: boolean; close: () => void } | null;
  graph: CompiledSpecialistGraph;
}

const _compiledGraphCache = new Map<string, CachedSpecialistGraph>();

function _closeGraphConn(conn: { open?: boolean; close: () => void } | null | undefined, site: string): void {
  if (!conn || typeof conn.close !== 'function') return;
  try {
    if (conn.open !== false) conn.close();
  } catch (err) {
    swallow(err, site);
  }
}

export function closeSpecialistGraphConnections(targetDbPath: string | null = null): void {
  const targetResolved = targetDbPath ? path.resolve(path.normalize(targetDbPath)) : null;
  for (const [key, entry] of Array.from(_compiledGraphCache.entries())) {
    const entryResolved = entry.dbPath ? path.resolve(path.normalize(entry.dbPath)) : '';
    if (targetResolved !== null && entryResolved !== targetResolved) continue;
    _closeGraphConn(entry.conn, 'langgraph.agent_graphs.closeConn');
    _compiledGraphCache.delete(key);
  }
}

if (typeof registerDbCloseListener === 'function') {
  registerDbCloseListener(closeSpecialistGraphConnections);
}

export function normalizeSpecialistGraphAgent(agentName: string): SpecialistAgentId | null {
  const norm = String(agentName || '').trim().toLowerCase().replace(/^@/, '').replace(/-/g, '_');
  if ((SPECIALIST_AGENT_IDS as readonly string[]).includes(norm)) {
    return norm as SpecialistAgentId;
  }
  return null;
}

export function deriveSpecialistThreadId(
  agentId: SpecialistAgentId,
  opts: { threadId?: string | null; parentThreadId?: string | null; taskDir?: string | null; taskId?: string | null; flowHash?: string | null; projectPath?: string | null }
): string {
  if (opts.threadId && String(opts.threadId).trim()) return String(opts.threadId).trim();
  const sliceKey = String(opts.taskId || '').trim() || 'slice';
  if (opts.parentThreadId && String(opts.parentThreadId).trim()) {
    return `${String(opts.parentThreadId).trim()}:${agentId}:${sliceKey}`;
  }
  if (opts.taskDir && String(opts.taskDir).trim()) {
    const dirBase = path.basename(String(opts.taskDir).trim());
    const dirHash = crypto.createHash('sha256').update(path.resolve(String(opts.taskDir).trim())).digest('hex').slice(0, 8);
    return `${dirBase}-${dirHash}:${agentId}:${sliceKey}`;
  }
  const scope = String(opts.flowHash || opts.projectPath || 'default').trim();
  const scopeHash = crypto.createHash('sha256').update(scope).digest('hex').slice(0, 8);
  return `${agentId}:${sliceKey}:${scopeHash}`;
}

function _createDefaultCheckpointer(): {
  saver: unknown;
  sqliteBacked: boolean;
  dbPath: string;
  conn: { open?: boolean; close: () => void } | null;
} {
  const dbModule = require('../../db') as { DB_PATH?: string };
  const dbPath = String(dbModule.DB_PATH || '');
  try {
    const conn = getDb();
    if (conn) {
      return { saver: new KonohaCheckpointSaver(conn), sqliteBacked: true, dbPath, conn };
    }
  } catch (err) {
    swallow(err, 'langgraph.agent_graphs.checkpointer');
  }
  return { saver: new MemorySaver(), sqliteBacked: false, dbPath, conn: null };
}

function _applyYamanakaIntake(
  spec: AgentGraphSpec,
  args: Record<string, unknown>,
  context: unknown,
  constraints: unknown,
  checks: Record<string, unknown>
): { ok: true; context: unknown; constraints: unknown } | { ok: false; error: Record<string, unknown> } {
  checks.explicit_3d_graph = Boolean(args.run_3d_graph || args.execute_3d_graph);
  if (args.preset === undefined && args.mode === undefined) {
    return { ok: true, context, constraints };
  }
  try {
    const applied = applyYamanakaPresetConstraints(args, context, constraints);
    checks.yamanaka_preset = applied.presetLabel;
    return { ok: true, context: applied.context, constraints: applied.constraints };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: {
        phase: 'error',
        status: 'error',
        rawOutput: JSON.stringify({ error: msg }),
        parsedOutput: { error: msg },
        error: msg,
        nodesVisited: [spec.intakeNode]
      }
    };
  }
}

function _buildIntakeNode(spec: AgentGraphSpec) {
  return async (state: StateLike) => {
    const checks: Record<string, unknown> = { agent: spec.agent, role: spec.role };
    const args = state.rawArgs || {};
    let nextContext = state.context;
    let nextConstraints = state.constraints;

    if (spec.agent === 'genin') {
      checks.read_only_enforced = true;
    } else if (spec.agent === 'akatsuki') {
      checks.explicit_lab_mode = Boolean(
        args.workflow_type || args.standalone || args.authorized !== undefined || args.execute_workflow || args.run_workflow
      );
    } else if (spec.agent === 'yamanaka') {
      const intake = _applyYamanakaIntake(spec, args, nextContext, nextConstraints, checks);
      if (!intake.ok) return intake.error;
      nextContext = intake.context;
      nextConstraints = intake.constraints;
    }

    return {
      phase: 'domain',
      context: nextContext,
      constraints: nextConstraints,
      domainChecks: checks,
      nodesVisited: [spec.intakeNode]
    };
  };
}

function _buildDomainNode(spec: AgentGraphSpec, runner: SpecialistRunnerFn) {
  return async (state: StateLike) => {
    if (state.phase === 'error' && state.rawOutput) {
      return { nodesVisited: [spec.domainNode] };
    }
    const args = state.rawArgs || {};
    let rawOutput = '';

    if (spec.agent === 'akatsuki' && state.domainChecks?.explicit_lab_mode === true) {
      const { dispatchAkatsuki } = require('../../workflow/akatsuki/workflows') as { dispatchAkatsuki: (a: Record<string, unknown>) => string };
      rawOutput = String(dispatchAkatsuki({ ...args, agentName: state.callerIdentity || null }));
    } else if (spec.agent === 'yamanaka' && state.domainChecks?.explicit_3d_graph === true) {
      const { runYamanaka3DGraph } = require('../../workflow/yamanaka/graph') as { runYamanaka3DGraph: (a: Record<string, unknown>) => Promise<unknown> };
      const res3d = await runYamanaka3DGraph({
        ...args,
        prompt: state.task || String(args.prompt || ''),
        projectPath: state.projectPath || undefined,
        taskDir: state.taskDir || undefined,
        threadId: state.threadId || undefined
      });
      rawOutput = typeof res3d === 'string' ? res3d : JSON.stringify(res3d);
    } else {
      rawOutput = String(await runner(spec.agent, {
        task: state.task,
        context: state.context,
        constraints: state.constraints,
        skills: state.skills,
        tasteDials: state.tasteDials,
        projectPath: state.projectPath,
        taskDir: state.taskDir || undefined,
        sessionId: state.sessionId || undefined,
        flowHash: state.flowHash || undefined,
        taskId: state.taskId || undefined,
        client: state.client || undefined,
        worktree: state.worktree || undefined
      }));
    }

    let parsed: Record<string, unknown> | null = null;
    try {
      const obj = JSON.parse(rawOutput);
      if (obj && typeof obj === 'object') parsed = obj as Record<string, unknown>;
    } catch (_) { /* non-JSON output preserved as rawOutput */ }

    return {
      phase: 'gate',
      rawOutput,
      parsedOutput: parsed,
      status: parsed && typeof parsed.status === 'string' ? parsed.status : 'ready',
      nodesVisited: [spec.domainNode]
    };
  };
}

function _buildGateNode(spec: AgentGraphSpec) {
  return async (state: StateLike) => {
    const parsed = state.parsedOutput ? { ...state.parsedOutput } : null;
    const gateChecks: Record<string, unknown> = {
      gate_verified: Boolean(parsed ? parsed.status !== 'blocked' && !parsed.error : state.rawOutput),
      mandatory_next_step: spec.agent === 'kage' ? 'delivery' : 'kage_review'
    };
    if (spec.agent === 'jonin' && parsed) {
      gateChecks.pre_report_ui_gate = Boolean(parsed.pre_report_ui_gate);
    }
    return {
      phase: 'finalize',
      domainChecks: gateChecks,
      nodesVisited: [spec.gateNode]
    };
  };
}

function _buildFinalizeNode(spec: AgentGraphSpec, sqliteBacked: boolean) {
  return async (state: StateLike) => {
    const visited = [...(state.nodesVisited || []), spec.finalizeNode];
    const langgraphMeta = {
      graph_name: spec.graphName,
      agent: spec.agent,
      thread_id: state.threadId,
      parent_thread_id: state.parentThreadId || null,
      nodes_visited: visited,
      phase: 'done',
      checkpoint_persisted: sqliteBacked
    };
    let rawOutput = state.rawOutput || '';
    let parsedOutput = state.parsedOutput ? { ...state.parsedOutput } : null;
    if (parsedOutput) {
      parsedOutput.langgraph = langgraphMeta;
      rawOutput = JSON.stringify(parsedOutput);
    } else if (rawOutput) {
      parsedOutput = { status: state.status || 'ready', agent: spec.agent, output: rawOutput, langgraph: langgraphMeta };
    }
    return {
      phase: 'done',
      rawOutput,
      parsedOutput,
      nodesVisited: [spec.finalizeNode]
    };
  };
}

function _buildSpecialistAgentGraphInternal(
  agentId: SpecialistAgentId,
  options: { checkpointer?: unknown; runner?: SpecialistRunnerFn } = {}
): {
  spec: AgentGraphSpec;
  graph: CompiledSpecialistGraph;
  sqliteBacked: boolean;
  dbPath: string;
  conn: { open?: boolean; close: () => void } | null;
} {
  const spec = AGENT_GRAPH_SPECS[agentId];
  const defaultRunner: SpecialistRunnerFn = (a, opts) => {
    const { runMcpAgentAsync } = require('../memory_subagent_runner') as typeof import('../memory_subagent_runner');
    return runMcpAgentAsync(a, opts);
  };
  const runner = options.runner || defaultRunner;
  const cp = options.checkpointer !== undefined
    ? { saver: options.checkpointer, sqliteBacked: true, dbPath: '', conn: null }
    : _createDefaultCheckpointer();

  const compiled = new StateGraph(AgentWorkflowState)
    .addNode(spec.intakeNode, _buildIntakeNode(spec))
    .addNode(spec.domainNode, _buildDomainNode(spec, runner))
    .addNode(spec.gateNode, _buildGateNode(spec))
    .addNode(spec.finalizeNode, _buildFinalizeNode(spec, cp.sqliteBacked))
    .addEdge('__start__', spec.intakeNode)
    .addEdge(spec.intakeNode, spec.domainNode)
    .addEdge(spec.domainNode, spec.gateNode)
    .addEdge(spec.gateNode, spec.finalizeNode)
    .addEdge(spec.finalizeNode, END)
    .compile({ checkpointer: cp.saver as KonohaCheckpointSaver });

  const wrapped: CompiledSpecialistGraph = {
    invoke: (input, config) => compiled.invoke(input as StateLike, config) as Promise<Record<string, unknown>>,
    updateState: (config, values) => compiled.updateState(config, values)
  };
  return { spec, graph: wrapped, sqliteBacked: cp.sqliteBacked, dbPath: cp.dbPath, conn: cp.conn };
}

export function buildSpecialistAgentGraph(
  agentId: SpecialistAgentId,
  options: { checkpointer?: unknown; runner?: SpecialistRunnerFn } = {}
): {
  spec: AgentGraphSpec;
  graph: CompiledSpecialistGraph;
  sqliteBacked: boolean;
} {
  const built = _buildSpecialistAgentGraphInternal(agentId, options);
  return { spec: built.spec, graph: built.graph, sqliteBacked: built.sqliteBacked };
}

export function getSpecialistAgentGraph(agentName: string): {
  spec: AgentGraphSpec;
  graph: CompiledSpecialistGraph;
  sqliteBacked: boolean;
} | null {
  const agentId = normalizeSpecialistGraphAgent(agentName);
  if (!agentId) return null;
  const dbModule = require('../../db') as { DB_PATH?: string };
  const cacheKey = `${agentId}::${String(dbModule.DB_PATH || '')}`;
  const cached = _compiledGraphCache.get(cacheKey);
  if (cached) {
    if (!cached.conn || cached.conn.open !== false) {
      return {
        spec: AGENT_GRAPH_SPECS[agentId],
        graph: cached.graph,
        sqliteBacked: cached.sqliteBacked
      };
    }
    _compiledGraphCache.delete(cacheKey);
  }
  const built = _buildSpecialistAgentGraphInternal(agentId);
  _compiledGraphCache.set(cacheKey, {
    sqliteBacked: built.sqliteBacked,
    dbPath: built.dbPath,
    conn: built.conn,
    graph: built.graph
  });
  return { spec: built.spec, graph: built.graph, sqliteBacked: built.sqliteBacked };
}

export async function runSpecialistAgentGraphAsync(
  agentName: string,
  input: RunSpecialistGraphInput,
  runner?: SpecialistRunnerFn
): Promise<SpecialistGraphRunResult | null> {
  const agentId = normalizeSpecialistGraphAgent(agentName);
  if (!agentId) return null;
  const ephemeralBuilt = runner ? _buildSpecialistAgentGraphInternal(agentId, { runner }) : null;
  const built = ephemeralBuilt || getSpecialistAgentGraph(agentId) || buildSpecialistAgentGraph(agentId);
  const threadId = deriveSpecialistThreadId(agentId, {
    threadId: input.threadId,
    parentThreadId: input.parentThreadId,
    taskDir: input.taskDir,
    taskId: input.taskId,
    flowHash: input.flowHash,
    projectPath: input.projectPath
  });

  try {
    const finalState = await built.graph.invoke(
      {
        agent: agentId,
        graphName: built.spec.graphName,
        threadId,
        parentThreadId: input.parentThreadId || '',
        taskId: input.taskId || '',
        taskDir: input.taskDir || '',
        projectPath: input.projectPath || '',
        sessionId: input.sessionId || '',
        flowHash: input.flowHash || '',
        client: input.client || '',
        callerIdentity: input.callerIdentity || '',
        task: typeof input.task === 'string' ? input.task : String(input.task || ''),
        context: input.context ?? null,
        constraints: input.constraints ?? null,
        skills: input.skills ?? null,
        tasteDials: input.tasteDials ?? null,
        worktree: input.worktree ?? null,
        rawArgs: input.rawArgs || {},
        nodesVisited: []
      },
      { configurable: { thread_id: threadId } }
    );

    return {
      rawOutput: String(finalState.rawOutput || ''),
      parsedOutput: (finalState.parsedOutput as Record<string, unknown> | null) || null,
      graphName: built.spec.graphName,
      threadId,
      parentThreadId: input.parentThreadId || '',
      nodesVisited: Array.isArray(finalState.nodesVisited) ? (finalState.nodesVisited as string[]) : [],
      checkpointPersisted: built.sqliteBacked
    };
  } finally {
    _closeGraphConn(ephemeralBuilt?.conn, 'langgraph.agent_graphs.closeEphemeralConn');
  }
}

export async function recordAgentGraphReport(opts: {
  agentName: string;
  taskDir?: string | null;
  taskId?: string | null;
  parentThreadId?: string | null;
  verdict: string;
  summary: string;
  verified: boolean;
}): Promise<boolean> {
  const agentId = normalizeSpecialistGraphAgent(opts.agentName);
  if (!agentId) return false;
  const dir = opts.taskDir ? String(opts.taskDir).trim() : '';
  let parentTid = opts.parentThreadId ? String(opts.parentThreadId).trim() : '';
  if (!parentTid && dir) {
    const dirBase = path.basename(dir);
    const dirHash = crypto.createHash('sha256').update(path.resolve(dir)).digest('hex').slice(0, 8);
    parentTid = `${dirBase}-${dirHash}`;
  }
  if (!parentTid && !opts.taskId) return false;
  const built = getSpecialistAgentGraph(agentId);
  if (!built) return false;
  const threadId = deriveSpecialistThreadId(agentId, {
    parentThreadId: parentTid || undefined,
    taskDir: dir || undefined,
    taskId: opts.taskId || undefined
  });
  try {
    await built.graph.updateState(
      { configurable: { thread_id: threadId } },
      {
        status: opts.verdict,
        reportVerdict: {
          verdict: opts.verdict,
          summary: opts.summary,
          verified: opts.verified,
          recorded_at: new Date().toISOString()
        }
      }
    );
    return true;
  } catch (err) {
    swallow(err, 'langgraph.agent_graphs.recordReport');
    return false;
  }
}

export function applyYamanakaPresetConstraints(
  args: Record<string, unknown>,
  context: unknown,
  constraints: unknown
): { context: unknown; constraints: unknown; presetLabel: string } {
  const { resolveYamanakaPreset } = require('../../workflow/yamanaka/presets') as typeof import('../../workflow/yamanaka/presets');
  const resolved = resolveYamanakaPreset(args.preset as string | undefined, args);
  const presetSummary = `Yamanaka Studio Preset: ${resolved.preset?.id || 'none'} | Mode: ${resolved.mode} | Quality: ${resolved.quality_preset} | Polycount: ${resolved.target_polycount ?? 'default'} | Texture: ${resolved.texture_resolution}px | Archetype: ${resolved.archetype} | Profile: ${resolved.profile} | Compute: ${resolved.compute}`;
  const nextConstraints = typeof constraints === 'string' && constraints.trim() ? `${constraints.trim()}\n${presetSummary}` : presetSummary;
  const nextContext = typeof context === 'string' && context.trim() ? `${context.trim()}\n${presetSummary}` : context;
  return { context: nextContext, constraints: nextConstraints, presetLabel: resolved.preset?.id || resolved.mode };
}

export async function dispatchSpecialistFromMcpArgs(
  toolName: string,
  args: Record<string, unknown>,
  opts: {
    callerIdentity: string;
    projectPath: string;
    flowHash: string | null;
    runner: SpecialistRunnerFn;
  }
): Promise<string> {
  const strOrNull = (v: unknown): string | null => (v === undefined || v === null ? null : String(v));
  const res = await runSpecialistAgentGraphAsync(toolName, {
    task: args.task || args.prompt || args.instructions,
    context: args.context,
    constraints: args.constraints,
    skills: args.skills,
    tasteDials: args.taste_dials || args.tasteDials,
    projectPath: String(args.project_path || opts.projectPath),
    taskDir: strOrNull(args.task_dir),
    sessionId: strOrNull(args.session_id || args.sessionId),
    flowHash: opts.flowHash,
    taskId: strOrNull(args.task_id || args.taskId),
    client: strOrNull(args.client),
    worktree: args.worktree || args.worktree_path || null,
    callerIdentity: opts.callerIdentity || null,
    parentThreadId: strOrNull(args.parent_thread_id || args.parentThreadId),
    threadId: strOrNull(args.thread_id || args.threadId),
    rawArgs: args
  }, opts.runner);
  return res ? res.rawOutput : '';
}

export async function runDelegatedSliceViaSpecialistGraph(opts: {
  targetAgent: string;
  task: Record<string, unknown>;
  projectPath: string;
  taskDir: string;
  spawnClient: string;
  parentThreadId: string | null;
  status: Record<string, unknown>;
  runner: SpecialistRunnerFn;
}): Promise<{ rawMcp: string; langgraph: Record<string, unknown> | undefined }> {
  const graphRun = await runSpecialistAgentGraphAsync(opts.targetAgent, {
    task: opts.task.task || opts.task.description || `Execute task slice ${String(opts.task.id || '')}`,
    projectPath: opts.projectPath,
    taskDir: opts.taskDir,
    taskId: String(opts.task.id || ''),
    client: opts.spawnClient,
    worktree: opts.task.worktree_path || null,
    parentThreadId: opts.parentThreadId,
    flowHash: typeof opts.status.flow_hash === 'string' ? opts.status.flow_hash : null,
    sessionId: typeof opts.status.session_id === 'string' ? opts.status.session_id : null
  }, opts.runner);
  const rawMcp = graphRun
    ? graphRun.rawOutput
    : String(await opts.runner(opts.targetAgent, {
        task: opts.task.task || opts.task.description || `Execute task slice ${String(opts.task.id || '')}`,
        projectPath: opts.projectPath,
        taskDir: opts.taskDir,
        taskId: opts.task.id,
        client: opts.spawnClient,
        worktree: opts.task.worktree_path || null
      }));
  const langgraph = graphRun
    ? { graph_name: graphRun.graphName, thread_id: graphRun.threadId, parent_thread_id: graphRun.parentThreadId, nodes_visited: graphRun.nodesVisited }
    : undefined;
  return { rawMcp, langgraph };
}

