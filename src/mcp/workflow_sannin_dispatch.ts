/**
 * Async Sannin & parallel slice dispatch helpers.
 * Uses `runMcpAgentAsync` and `buildDelegationEnvelopeAsync` so real MCP execution
 * runs async Tree-sitter WASM + Granite/MiniLM semantic retrieval + LSP enrichment.
 */

import type SdlcManagerMod = require('../workflow/kage-reviewer/sdlc_manager');
import type SanninRouterMod = require('./sannin_router');
import { swallow } from '@konoha/kernel';
import { enforceOrInitializeTaskLanguageContract } from './language_contract_boundary';

export interface TodoItemShape {
  id: string;
  content: string;
  task: string;
  status: string;
  priority: string;
  agent: string;
  [key: string]: unknown;
}

export interface WorkstreamSpec {
  agent?: string;
  name?: string;
  domain?: string;
  task?: string;
  prompt?: string;
  instructions?: string;
  context?: string | null;
  constraints?: string | null;
  skills?: string[];
  routed_skills?: string[];
  taste_dials?: unknown;
  tasteDials?: unknown;
  worktree?: string | null;
  worktree_path?: string | null;
  owned_files?: string[];
  ownedFiles?: string[];
  goal?: string | null;
}

export interface SharedDispatchOptions {
  taskId?: string;
  flowHash?: string | null;
  sessionId?: string | null;
  projectPath?: string | null;
  taskDir?: string | null;
  client?: string | null;
  context?: string | null;
  constraints?: string | null;
  tasteDials?: unknown;
  owned_files?: string[];
  ownedFiles?: string[];
  goal?: string | null;
}

export type ResolveRoutedSkillsFn = ((task: string, agent: string | undefined) => string[]) | null | undefined;

export interface SanninPrepareResult {
  earlyReturn?: unknown;
  selectedAgent?: string;
  resolvedProjPath?: string | null;
  effPrompt?: string | null;
  routedSkills?: string[];
  resolvedSessionId?: string;
  actClient?: string;
  spawnClient?: string;
  resolvedTaskDir?: string;
  taskId?: string;
  invocationMode?: string;
  directSubagent?: string | null;
  dorResult?: { ready: boolean; score?: number; missing?: string[] };
  executionTrack?: string;
  editDiscipline?: string;
  parallelWorkstreams?: Array<{ agent: string; domain: string; ready_to_dispatch: boolean; task?: string }>;
  route?: SanninRouterMod.RouteDecision;
  flowHash?: string;
  judgment?: unknown;
  [key: string]: unknown;
}

export interface RunSanninHooks {
  prepareAsync?: (
    prompt: string | null,
    taskDir: string | null,
    projectPath: string | null,
    sessionId: string | null,
    options: Record<string, unknown>
  ) => Promise<SanninPrepareResult>;
  prepare: (
    prompt: string | null,
    taskDir: string | null,
    projectPath: string | null,
    sessionId: string | null,
    options: Record<string, unknown>
  ) => SanninPrepareResult;
  buildEnvelopeAsync: (input: {
    agentName?: string;
    projectPath?: string | null;
    prompt?: string | null;
    routedSkills?: string[];
    languageContract?: unknown;
  }) => Promise<unknown>;
  finalize: (prep: SanninPrepareResult, envelope: unknown) => unknown;
}

export interface RunSanninDispatchArgs {
  prompt?: string | null;
  taskDir?: string | null;
  projectPath?: string | null;
  sessionId?: string | null;
  options?: Record<string, unknown>;
}

function _requireModule<T>(candidates: readonly string[]): T {
  for (const candidate of candidates) {
    try {
      return require(candidate) as T;
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      const msg = (err as { message?: string } | null)?.message || '';
      if (code !== 'MODULE_NOT_FOUND' || !msg.includes(candidate)) throw err;
    }
  }
  throw new Error(`Module unreachable (tried ${candidates.join(', ')})`);
}

function _mergeTextFields(shared: unknown, specific: unknown): string | null {
  const toStr = (v: unknown): string => {
    if (typeof v === 'string') return v.trim();
    if (Array.isArray(v)) return v.map((x) => String(x || '').trim()).filter(Boolean).join('\n');
    return '';
  };
  const parts = [toStr(shared), toStr(specific)].filter(Boolean);
  if (parts.length === 0) return null;
  if (parts.length === 2 && parts[0] === parts[1]) return parts[0];
  return parts.join('\n\n');
}

function _buildSliceArgs(
  ws: WorkstreamSpec,
  sharedOptions: SharedDispatchOptions,
  resolveRoutedSkillsFn?: ResolveRoutedSkillsFn
): { agent: string | undefined; options: Record<string, unknown> } {
  const {
    taskId = 'root',
    flowHash = null,
    sessionId = null,
    projectPath = null,
    taskDir = null,
    client = null
  } = sharedOptions;
  const agent = ws.agent || ws.name;
  const task = ws.task || ws.prompt || ws.instructions || `Execute ${ws.domain || agent} slice.`;
  const context = _mergeTextFields(sharedOptions.context, ws.context);
  const constraints = _mergeTextFields(sharedOptions.constraints, ws.constraints);
  const skills = Array.isArray(ws.skills) && ws.skills.length > 0
    ? ws.skills
    : (ws.routed_skills || (typeof resolveRoutedSkillsFn === 'function' ? resolveRoutedSkillsFn(task, agent) : []));
  const tasteDials = ws.taste_dials || ws.tasteDials || sharedOptions.tasteDials || null;
  const worktree = ws.worktree || ws.worktree_path || null;
  const ownedFiles = Array.isArray(ws.owned_files)
    ? ws.owned_files
    : (Array.isArray(ws.ownedFiles)
      ? ws.ownedFiles
      : (Array.isArray(sharedOptions.owned_files)
        ? sharedOptions.owned_files
        : (Array.isArray(sharedOptions.ownedFiles) ? sharedOptions.ownedFiles : undefined)));
  const goal = ws.goal || sharedOptions.goal || undefined;
  return {
    agent,
    options: {
      task, context, constraints, skills, tasteDials, projectPath, taskDir, sessionId, flowHash, taskId, client, worktree,
      ...(ownedFiles ? { owned_files: ownedFiles, ownedFiles } : {}),
      ...(goal ? { goal } : {})
    }
  };
}

function _parseSliceOutput(agent: string | undefined, resRaw: string): unknown {
  try {
    return JSON.parse(resRaw);
  } catch {
    return { status: 'ready', agent, output: resRaw };
  }
}

export function dispatchParallelSlices(
  workstreams: WorkstreamSpec[] = [],
  sharedOptions: SharedDispatchOptions = {},
  resolveRoutedSkillsFn: ResolveRoutedSkillsFn = null
): unknown[] {
  if (!Array.isArray(workstreams) || workstreams.length === 0) return [];
  const { runMcpAgent } = _requireModule<{ runMcpAgent: (agent: string | undefined, opts: Record<string, unknown>) => string }>([
    './memory_subagent_runner',
    '../../src/mcp/memory_subagent_runner'
  ]);
  return workstreams.map((ws) => {
    const { agent, options } = _buildSliceArgs(ws, sharedOptions, resolveRoutedSkillsFn);
    return _parseSliceOutput(agent, runMcpAgent(agent, options));
  });
}

export async function dispatchParallelSlicesAsync(
  workstreams: WorkstreamSpec[] = [],
  sharedOptions: SharedDispatchOptions = {},
  resolveRoutedSkillsFn: ResolveRoutedSkillsFn = null
): Promise<unknown[]> {
  if (!Array.isArray(workstreams) || workstreams.length === 0) return [];
  const { runMcpAgentAsync } = _requireModule<{
    runMcpAgentAsync: (agent: string | undefined, opts: Record<string, unknown>) => Promise<string>;
  }>([
    './memory_subagent_async',
    '../../src/mcp/memory_subagent_async'
  ]);
  const { runSpecialistAgentGraphAsync } = _requireModule<typeof import('./langgraph/agent_graphs')>([
    './langgraph/agent_graphs',
    '../../src/mcp/langgraph/agent_graphs'
  ]);
  const settled = await Promise.allSettled(
    workstreams.map(async (ws) => {
      const { agent, options } = _buildSliceArgs(ws, sharedOptions, resolveRoutedSkillsFn);
      const graphRun = agent ? await runSpecialistAgentGraphAsync(agent, options, (a, o) => runMcpAgentAsync(a, o)) : null;
      const raw = graphRun ? graphRun.rawOutput : await runMcpAgentAsync(agent, options);
      return _parseSliceOutput(agent, raw);
    })
  );
  return settled.map((item, idx) => {
    if (item.status === 'fulfilled') return item.value;
    const fallbackAgent = workstreams[idx]?.agent || workstreams[idx]?.name || 'unknown';
    const reason = item.reason as { message?: string } | null | undefined;
    return { status: 'error', agent: fallbackAgent, error: reason?.message || String(item.reason) };
  });
}

export async function runSanninAsync(
  hooks: RunSanninHooks,
  dispatchArgs: RunSanninDispatchArgs = {}
): Promise<unknown> {
  const { prompt = null, taskDir = null, projectPath = null, sessionId = null, options = {} } = dispatchArgs;
  const prep = hooks.prepareAsync
    ? await hooks.prepareAsync(prompt, taskDir, projectPath, sessionId, options)
    : hooks.prepare(prompt, taskDir, projectPath, sessionId, options);
  if (prep.earlyReturn) return prep.earlyReturn;
  const envelope = await hooks.buildEnvelopeAsync({
    agentName: prep.selectedAgent,
    projectPath: prep.resolvedProjPath,
    prompt: prep.effPrompt,
    routedSkills: prep.routedSkills,
    languageContract: prep.languageContract
  });
  return hooks.finalize(prep, envelope);
}

export interface InstructionContext {
  selectedAgent: string;
  executionTrack: string;
  editDiscipline?: string;
  flowHash: string;
  routedSkills: string[];
  description: string;
  resolvedTaskDir: string;
  taskId: string;
  effPrompt: string;
  dorResult: { ready: boolean; missing?: string[] };
  parallelWorkstreams: Array<{ agent: string; domain: string }>;
  resolvedProjPath: string;
  route: SanninRouterMod.RouteDecision;
  envelope: unknown;
  spawnDirective: string;
  parallelSpawnDirective: string;
  advisorStartup: { steer_protocol?: { tool?: string } } | null | undefined;
  languageAnchor?: string;
}

export function buildSanninInstructionText(
  ctx: InstructionContext,
  formatRouteLine: (route: SanninRouterMod.RouteDecision) => string
): string {
  let advisoryText = '';
  if (!ctx.dorResult.ready && ctx.dorResult.missing && ctx.dorResult.missing.length > 0) {
    advisoryText = (
      '\n\n### Definition-of-Readiness (DoR) Advisory Hints:\n' +
      ctx.dorResult.missing.map((m) => `- ${m}`).join('\n')
    );
  }

  let buildGuidance = '';
  if (ctx.selectedAgent === 'jonin' || /\b(website|web\s*app|landing\s*page|frontend|storefront|portfolio|dashboard|scaffold.*ui)\b/i.test(ctx.effPrompt)) {
    buildGuidance = (
      '\n\n### Website Scaffolding\n' +
      'Run `konoha.build_from_text` (or `build_from_source`) first.'
    );
  }

  let parallelGuidance = '';
  if (ctx.parallelWorkstreams.length > 1) {
    parallelGuidance = (
      '\n\n### ⚡ Parallel Opportunity\n' +
      `- Multi-domain workstreams: ${ctx.parallelWorkstreams.map((w) => `\`${w.agent}\` (${w.domain})`).join(', ')}.\n` +
      '- Dispatch independent workstreams concurrently once Gate 1 interfaces are locked.'
    );
  }

  const routeLine = formatRouteLine(ctx.route);
  const trackGuidance = ctx.executionTrack === 'fast_track'
    ? '\n\n### ⚡ Fast-Track: Execute directly without 8-phase DAG.'
    : '';
  const editDisciplineGuidance = ctx.editDiscipline === 'surgical'
    ? '\n- **Surgical bug-fix constraint**: keep changes minimal to the broken path; avoid broad rewrites or >45% deletion churn without explicit refactor scope.'
    : '';
  const executionBlock = (
    '\n\n## Delegation Steps\n' +
    `1. Call \`${ctx.selectedAgent}\` (\`task_id="${ctx.taskId}"\`, \`flow_hash="${ctx.flowHash}"\`).\n` +
    '2. Report via `konoha.report_from_agent`, then `sannin(task_dir)`.'
  );
  const advisorLine = ctx.advisorStartup
    ? `\n\n### Idle Supervision\nStart \`@advisor\` turn 0: \`advisor_spawn_directive.spawn_call\`; steer via \`${(ctx.advisorStartup.steer_protocol || {}).tool || 'the client steer call'}\`.`
    : '';
  const spawnBlock = ctx.parallelSpawnDirective
    ? `\n\n${ctx.parallelSpawnDirective}`
    : (ctx.spawnDirective ? `\n\n${ctx.spawnDirective}` : '');
  const langLine = ctx.languageAnchor ? `\n**Language Contract**: ${ctx.languageAnchor}` : '';
  return (
    `**Agent**: \`${ctx.selectedAgent}\`\n` +
    routeLine +
    `**Task**: ${ctx.effPrompt}` +
    langLine +
    editDisciplineGuidance +
    advisorLine +
    spawnBlock +
    executionBlock +
    buildGuidance + parallelGuidance + trackGuidance + advisoryText
  );
}

export interface RecordTaskContext {
  sdlcManager: typeof SdlcManagerMod;
  taskId: string;
  effPrompt: string;
  sdlcConfig: { dor_mode?: string; hitl_mode?: string };
  dorResult: { ready: boolean; score?: number; missing?: string[] };
  executionTrack: string;
  editDiscipline?: string;
  flowHash: string;
  routedSkills: string[];
  resolvedProjPath: string;
  resolvedSessionId: string;
  actClient: string;
  resolvedTaskDir: string;
  route: SanninRouterMod.RouteDecision;
  invocationMode: string;
  directSubagent: string | null;
  selectedAgent?: string | null;
  parallelWorkstreams?: Array<{ agent: string; domain: string; ready_to_dispatch: boolean; task?: string }>;
  originalPrompt?: string | null;
  languageContract?: unknown;
  explicitLanguage?: string | null;
  loadStatus: (dir: string) => Record<string, unknown>;
  saveStatus: (dir: string, st: Record<string, unknown>) => void;
  initAdvisor: (opts: { client?: string; status?: Record<string, unknown>; goal?: string; todos?: TodoItemShape[] }) => unknown;
}

export function recordSanninTaskStatusAndFlow(ctx: RecordTaskContext): void {
  const {
    sdlcManager, taskId, effPrompt, sdlcConfig, dorResult, executionTrack, editDiscipline, flowHash,
    routedSkills, resolvedProjPath, resolvedSessionId, actClient, resolvedTaskDir,
    route, invocationMode, directSubagent, selectedAgent, parallelWorkstreams,
    originalPrompt, languageContract, explicitLanguage, loadStatus, saveStatus, initAdvisor
  } = ctx;
  const stForContract = loadStatus(resolvedTaskDir);
  const langCtx = enforceOrInitializeTaskLanguageContract({
    status: stForContract,
    state: languageContract ? { originalPrompt: originalPrompt ?? stForContract.original_prompt, languageContract, explicitLanguage } : undefined,
    incomingPrompt: originalPrompt ?? effPrompt,
    explicitLanguage,
    contextLabel: 'recordSanninTaskStatusAndFlow',
    allowAutoInit: true
  })!;
  try {
    const existingTask = sdlcManager.getTask(taskId);
    const normSelected = typeof selectedAgent === 'string' && selectedAgent.trim()
      ? selectedAgent.trim().replace(/_/g, '-')
      : '';
    const nextEvidence = {
      ...(existingTask && existingTask.evidence && typeof existingTask.evidence === 'object' ? existingTask.evidence : {}),
      execution_track: executionTrack,
      edit_discipline: editDiscipline || 'standard',
      flow_hash: flowHash,
      routed_skills: routedSkills,
      active_skills: routedSkills,
      route_mode: route ? route.mode : undefined,
      invocation_mode: invocationMode,
      direct_subagent: directSubagent || undefined,
      selected_agent: normSelected || undefined,
      original_prompt_hash: langCtx.originalPromptHash,
      language_contract: langCtx.contract
    };
    const nextStatus = (sdlcConfig.dor_mode === 'enforced' && !dorResult.ready)
      ? 'blocked'
      : (existingTask && existingTask.status ? existingTask.status : 'in_progress');
    if (existingTask) {
      sdlcManager.updateTask(taskId, {
        description: effPrompt || existingTask.description,
        status: nextStatus,
        dor_result: dorResult,
        evidence: nextEvidence,
        project_path: resolvedProjPath || existingTask.project_path,
        session_id: resolvedSessionId || existingTask.session_id,
        client: actClient || existingTask.client
      });
    } else {
      sdlcManager.createTask({
        id: taskId,
        description: effPrompt,
        status: nextStatus,
        dor_result: dorResult,
        evidence: nextEvidence,
        project_path: resolvedProjPath,
        session_id: resolvedSessionId,
        client: actClient
      });
    }
    const st = stForContract;
    st.task_id = taskId;
    st.prompt = st.original_prompt || effPrompt;
    st.original_prompt = langCtx.originalPrompt;
    st.original_prompt_hash = langCtx.originalPromptHash;
    st.language_contract = langCtx.contract;
    st.execution_track = executionTrack;
    st.edit_discipline = editDiscipline || 'standard';
    st.invocation_mode = invocationMode || 'konoha_orchestrator';
    if (directSubagent) st.direct_subagent = directSubagent.replace(/_/g, '-');
    if (normSelected) {
      st.selected_agent = normSelected;
      if (!st.assigned_agent || st.assigned_agent === 'sannin') st.assigned_agent = normSelected;
    }
    if (Array.isArray(parallelWorkstreams) && parallelWorkstreams.length > 0 && !Array.isArray(st.parallel_workstreams)) {
      st.parallel_workstreams = parallelWorkstreams;
    }
    st.session_id = resolvedSessionId;
    st.project_path = resolvedProjPath;
    if (actClient && actClient !== 'unattributed' && actClient !== 'unknown') st.client = actClient;
    st.route_mode = route ? route.mode : undefined;
    st.hitl_mode = (sdlcConfig && sdlcConfig.hitl_mode) || 'enabled';
    st.flow_hash = flowHash;
    st.routed_skills = routedSkills;
    initAdvisor({ client: actClient, status: st, goal: effPrompt, todos: (st.tasks as TodoItemShape[]) || [] });
    saveStatus(resolvedTaskDir, st);
  } catch (err) { swallow(err, 'workflow_sannin_dispatch.recordSanninTaskStatusAndFlow'); }

  const personaMemory = require('@konoha/domain').personaMemory as {
    recordFlowSkill: (fh: string, sk: string, tid: string, sid: string, pp: string) => void;
  };
  for (const sk of routedSkills) {
    try { personaMemory.recordFlowSkill(flowHash, sk, taskId, resolvedSessionId, resolvedProjPath); } catch (_) { /* ignore */ }
  }
}
