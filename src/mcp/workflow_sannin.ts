'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import type KernelApi = require('@konoha/kernel');
type Database = KernelApi.SqliteDatabase;
import type SdlcManagerMod = require('../workflow/kage-reviewer/sdlc_manager');
import type WorkflowCommonMod = require('./workflow_common');
import type WorkflowGatesMod = require('./workflow_gates');
import type SanninRouterMod = require('./sannin_router');
import type SanninDispatchMod = require('./workflow_sannin_dispatch');
import type TodoSyncMod = require('./todo_walkthrough_sync');

type AnyRec = Record<string, unknown>;
type SanninPrepareResult = SanninDispatchMod.SanninPrepareResult;

const { getDb } = require('../db') as { getDb: () => Database };
const { swallow } = require('@konoha/kernel') as { swallow: <T>(err: T, site: string) => T };
const { extractExplicitLanguageOption, enforceOrInitializeTaskLanguageContract } = require('./language_contract_boundary') as typeof import('./language_contract_boundary');
const { getKonohaTmpRoot } = require('./client_detection') as typeof import('./client_detection');
const { logToolCall } = require('./skills') as typeof import('./skills');
const { getResolvedTaskDir, loadWorkflowStatus, saveWorkflowStatus } = require('./workflow_common') as typeof WorkflowCommonMod;
const {
  parseGateChoice,
  applyGate1Choice,
  applyGate2Choice,
  buildGate1Prompt,
  buildGate2Prompt
} = require('./workflow_gates') as typeof WorkflowGatesMod;
const { syncTodoAndWalkthrough } = require('./todo_walkthrough_sync') as typeof TodoSyncMod;
const {
  parseKonohaCommandInvocation,
  classifyExecutionTrack,
  classifyEditDiscipline,
  detectParallelWorkstreams,
  resolveLeadAgentWithPrecedence,
  computeFlowHash,
  isPendingGateStatus,
  isExplicitGateAnswerInput,
  pickValidClient,
  cleanStaleTaskArtifactsIfChanged,
  mergeGate1WorkflowOutput,
  isSkillAllowedForRoutedAgent,
  extractAgentSkills
} = require('./workflow_sannin_routing') as typeof import('./workflow_sannin_routing');
const {
  decideRoute,
  formatRouteLine,
  buildSpawnDirective,
  buildParallelSpawnDirective,
  buildDelegationEnvelope,
  buildDelegationEnvelopeAsync
} = require('./sannin_router') as typeof SanninRouterMod;
const { buildAdvisorStartupDirective } = require('./lazy_subagent') as {
  buildAdvisorStartupDirective: (opts: Record<string, unknown>) => {
    spawn_call?: string;
    cli_fallback?: string;
    steer_protocol?: { tool?: string };
  };
};
interface TodoItemShape {
  id: string;
  content: string;
  task: string;
  status: string;
  priority: string;
  agent: string;
  [key: string]: unknown;
}

const { initAdvisorSessionSupervisor } = require('../workflow/kage-reviewer/advisor_monitor') as {
  initAdvisorSessionSupervisor: (opts: {
    client?: string;
    status?: Record<string, unknown>;
    goal?: string;
    todos?: TodoItemShape[];
  }) => { state?: string; started_from_beginning?: boolean };
};
const {
  sanitizePromptForRouting,
  hasWholePhrase,
  calculateAgentKeywordScore
} = require('./sannin_keyword_scoring') as typeof import('./sannin_keyword_scoring');

interface SanninStatus {
  phase?: string;
  status?: string;
  task_id?: string;
  prompt?: string;
  plan?: string;
  findings?: string;
  exploration_evidence?: string;
  plan_approved?: boolean;
  human_signed_off?: boolean;
  hitl_gate?: string | null;
  confidence?: number;
  ai_slop_findings?: number;
  akatsuki_gate?: unknown;
  akatsuki_final_gate?: unknown;
  report?: string;
  execution_track?: string;
  edit_discipline?: string;
  invocation_mode?: string;
  direct_subagent?: string;
  session_id?: string;
  project_path?: string;
  client?: string;
  assigned_agent?: string;
  selected_agent?: string;
  route_mode?: string;
  hitl_mode?: string;
  flow_hash?: string;
  routed_skills?: string[];
  compaction?: unknown;
  current_dispatch?: { id?: string; task_id?: string } | null;
  tasks?: TodoItemShape[];
  [key: string]: unknown;
}

/**
 * Run `fn(conn)` against a best-effort database handle and return `fallback`
 * when the database cannot be opened or the query throws. A supplied
 * `existingConn` is borrowed and never closed here.
 */
function _withDbConn<T>(fn: (conn: Database) => T, fallback: T, existingConn: Database | null = null): T {
  if (existingConn) {
    try {
      return fn(existingConn);
    } catch (error) {
      console.warn(`[sannin] database query failed: ${error instanceof Error ? error.message : String(error)}`);
      return fallback;
    }
  }
  let conn: Database | null = null;
  try {
    conn = getDb();
    return fn(conn);
  } catch (error) {
    console.warn(`[sannin] database unavailable: ${error instanceof Error ? error.message : String(error)}`);
    return fallback;
  } finally {
    if (conn) {
      try { conn.close(); } catch (err) { swallow(err, 'workflow_sannin:close_db'); }
    }
  }
}

/** Ranked keyword candidates, best first (excluding orchestrator `sannin`). Empty when the DB has no signal. */
function rankAgentCandidates(promptLower: string): Array<{ agent: string; score: number }> {
  const sanitized = sanitizePromptForRouting(promptLower);
  if (!sanitized) return [];
  const ranked = _withDbConn((conn) => {
    const agents = conn.prepare(`
      SELECT name, delegation_keywords FROM agents
      WHERE delegation_keywords IS NOT NULL AND delegation_keywords != ''
        AND LOWER(name) NOT IN ('sannin', 'mcp_sannin')
    `).all() as Array<{ name: string; delegation_keywords: string }>;
    const scored: Array<{ agent: string; score: number }> = [];
    for (const agent of agents) {
      const score = calculateAgentKeywordScore(sanitized, agent.delegation_keywords);
      if (score > 0) scored.push({ agent: agent.name, score });
    }
    return scored;
  }, [] as Array<{ agent: string; score: number }>);
  return ranked.sort((a, b) => b.score - a.score);
}

/**
 * True when the top keyword score cannot be separated from the runner-up, i.e.
 * the heuristic is guessing. Requires at least two scored candidates.
 */
function isRoutingAmbiguous(promptLower: string, margin = 0.15): boolean {
  const ranked = rankAgentCandidates(promptLower);
  if (ranked.length < 2) return false;
  const top = ranked[0].score;
  if (top <= 0) return false;
  return (top - ranked[1].score) / top < margin;
}

function routeByKeywordsWithPrompt(
  taskDir: string | null | undefined,
  prompt = '',
  options: { precomputedAgent?: string } = {}
): string {
  let p = prompt;
  if (!p && taskDir) {
    const st = loadWorkflowStatus(taskDir) as SanninStatus;
    p = st.prompt || '';
  }
  if (!p) return 'kage';

  const parsed = parseKonohaCommandInvocation(p);
  if (parsed.invocationMode === 'direct_subagent' && parsed.targetAgent) {
    return parsed.targetAgent;
  }
  const effectiveText = parsed.cleanPrompt || p;
  const promptLower = sanitizePromptForRouting(effectiveText);
  const ranked = rankAgentCandidates(promptLower);
  const { resolveSignalOverrideAgent } = require('./gate1_refinement_router') as typeof import('./gate1_refinement_router');
  const signalAgent = resolveSignalOverrideAgent(promptLower, hasWholePhrase);
  return resolveLeadAgentWithPrecedence({
    ranked,
    promptLower,
    effectiveText,
    signalAgent,
    precomputedAgent: options.precomputedAgent
  });
}

function _filterAuthorizedSkills(
  routedSkills: string[],
  agentName: string,
  options: { includeBlocked?: boolean; conn?: Database | null } = {}
): string[] {
  if (options.includeBlocked) return routedSkills.slice();
  const { authorizeSkillAccess, lookupSkillTags } = require('@konoha/domain') as {
    authorizeSkillAccess: (opts: { skillName: string; tags: string[]; agentName: string }) => { authorized: boolean };
    lookupSkillTags: (conn: Database | null | undefined, skill: string) => string[];
  };
  return routedSkills.filter((s) =>
    authorizeSkillAccess({ skillName: s, tags: lookupSkillTags(options.conn, s), agentName }).authorized
  );
}

function _mergeUnique(target: string[], source: string[]): string[] {
  for (const s of source) if (!target.includes(s)) target.push(s);
  return target;
}

function _collectRoutedSkills(
  effPrompt: string,
  selectedAgent: string,
  sharedConn: Database | null = null,
  includeBlocked = false
): string[] {
  const { autoloadSkillsFromPrompt } = require('./memory_reporting') as {
    autoloadSkillsFromPrompt: (p: string, conn: Database, max?: number, opts?: { agentName?: string }) => string[];
  };
  const { resolveFrontendRoutedRefs } = require('./gate1_plan_compiler') as typeof import('./gate1_plan_compiler');
  const { authorizeSkillAccess, lookupSkillTags } = require('@konoha/domain') as {
    authorizeSkillAccess: (opts: { skillName: string; tags: string[]; agentName: string }) => { authorized: boolean };
    lookupSkillTags: (conn: Database, skill: string) => string[];
  };
  const routedSkills: string[] = [];
  const collect = (conn: Database): string[] => {
    const autoLoaded = autoloadSkillsFromPrompt(effPrompt, conn, 3, { agentName: selectedAgent }).filter((skillName) =>
      isSkillAllowedForRoutedAgent(skillName, selectedAgent) &&
      authorizeSkillAccess({ skillName, tags: lookupSkillTags(conn, skillName), agentName: selectedAgent }).authorized
    );
    _mergeUnique(routedSkills, autoLoaded);
    _mergeUnique(
      routedSkills,
      resolveFrontendRoutedRefs(effPrompt, selectedAgent).filter((s) => isSkillAllowedForRoutedAgent(s, selectedAgent))
    );
    const dbAgent = selectedAgent.replace(/-/g, '_');
    const agentRow = conn.prepare('SELECT skills FROM agents WHERE name = ? OR name = ? OR name = ? OR name = ?').get(
      selectedAgent,
      dbAgent,
      `mcp_${selectedAgent}`,
      `mcp_${dbAgent}`
    ) as
      | { skills?: string }
      | undefined;
    extractAgentSkills(agentRow, routedSkills, selectedAgent, { includeBlocked, conn });
    return routedSkills;
  };
  _withDbConn(collect, routedSkills, sharedConn);
  return routedSkills;
}

function _resolveRoutedSkills(
  effPrompt: string,
  selectedAgent = '',
  options: { includeBlocked?: boolean; conn?: Database | null } = {}
): string[] {
  const collected = _collectRoutedSkills(effPrompt, selectedAgent, options.conn || null, Boolean(options.includeBlocked));
  return _filterAuthorizedSkills(collected, selectedAgent, options);
}

function _loadAgentDescriptions(): Record<string, string> {
  const agentDescriptions: Record<string, string> = {};
  _withDbConn((conn) => {
    const rows = conn.prepare('SELECT name, title, purpose FROM agents').all() as Array<{ name: string; title?: string; purpose?: string }>;
    for (const row of rows) {
      const desc = row.purpose || row.title || '';
      agentDescriptions[row.name] = desc;
      if (row.name.startsWith('mcp_')) agentDescriptions[row.name.substring(4)] = desc;
    }
  }, undefined);
  return agentDescriptions;
}

function _resolveSanninTaskDir(
  prompt: string | null | undefined,
  taskDir: string | null | undefined,
  resolvedProjPath: string,
  resolvedSessionId: string,
  actClient?: string
): string {
  if (!taskDir && prompt && typeof prompt === 'string' && prompt.trim()) {
    const sdlcManager = require('../workflow/kage-reviewer/sdlc_manager') as typeof SdlcManagerMod;
    const freshTaskId = sdlcManager.generateTaskId();
    const tmpRoot = getKonohaTmpRoot(resolvedProjPath, resolvedSessionId, actClient);
    return path.join(tmpRoot, 'scratch', 'tasks', freshTaskId);
  }
  return getResolvedTaskDir(taskDir, resolvedProjPath, resolvedSessionId, actClient);
}

function _resolveEffectivePrompt(
  prompt: string | null | undefined,
  status: SanninStatus,
  taskId: string,
  sdlcManager: typeof SdlcManagerMod
): string | null {
  if (prompt && typeof prompt === 'string' && prompt.trim()) return prompt;
  if (status?.prompt) return status.prompt;
  const existingTask = sdlcManager.getTask(taskId) as { description?: string } | null;
  return existingTask?.description || null;
}

function _handlePendingGateSannin(
  status: SanninStatus,
  prompt: string | null | undefined,
  options: AnyRec,
  resolvedTaskDir: string,
  sdlcManager: typeof SdlcManagerMod
): string | null {
  const { isGate1, isGate2 } = isPendingGateStatus(status);
  if (!isGate1 && !isGate2) return null;

  const taskId = status.task_id || path.basename(resolvedTaskDir);
  // LangGraph callers invoke sanninWorkflowInit immediately after runSanninAsync, so
  // mutating Gate 1/2 here would apply the verdict twice and re-run runMcpWorkflow.
  if (options?.deferGraphGateExecution === true) {
    return JSON.stringify({
      status: 'gate_deferred',
      task_id: taskId,
      task_dir: resolvedTaskDir,
      prompt: status.prompt || prompt || '',
      flow_hash: status.flow_hash || undefined,
      session_id: status.session_id || undefined,
      client: pickValidClient(options?.client, status.client) || undefined,
      selected_agent: status.assigned_agent || status.selected_agent || undefined
    });
  }

  const explicitChoice = options?.choice ?? options?.gate_action ?? options?.gateChoice ?? options?.hitl_choice ?? options?.action;
  const hasExplicitChoice = explicitChoice !== undefined && explicitChoice !== null && String(explicitChoice).trim() !== '';
  const inputCandidate = hasExplicitChoice ? explicitChoice : (isExplicitGateAnswerInput(prompt) ? prompt : null);
  const inputRefinement = options?.refinement ?? options?.feedback ?? options?.notes;
  const choiceObj = inputCandidate !== null ? parseGateChoice(inputCandidate, inputRefinement) : null;

  if (choiceObj) {
    const { runMcpWorkflow } = require('./workflow_runner') as { runMcpWorkflow: (dir: string) => string };
    if (isGate1) {
      const g1Res = applyGate1Choice(choiceObj, status, resolvedTaskDir, sdlcManager) as AnyRec;
      const wfRaw = runMcpWorkflow(resolvedTaskDir);
      return mergeGate1WorkflowOutput(g1Res, status, wfRaw);
    }
    const g2Res = applyGate2Choice(choiceObj, status, resolvedTaskDir, sdlcManager) as { signed_off?: boolean };
    if (g2Res.signed_off) {
      const res = JSON.stringify({
        status: 'completed',
        phase: 'done',
        gateVerdict: 'pass',
        task_id: taskId,
        task_dir: resolvedTaskDir,
        confidence: status.confidence,
        ai_slop_findings: status.ai_slop_findings,
        akatsuki_gate: status.akatsuki_gate || status.akatsuki_final_gate,
        report: status.report
      });
      logToolCall('sannin', `task_dir=${resolvedTaskDir}`, res, 'sannin');
      return res;
    }
    return runMcpWorkflow(resolvedTaskDir);
  }

  const gateClient = (options && typeof options.client === 'string' && options.client)
    || (status && typeof status.client === 'string' && status.client)
    || undefined;
  const res = isGate1
    ? buildGate1Prompt(status, resolvedTaskDir, taskId, undefined, gateClient ? { client: gateClient } : undefined)
    : buildGate2Prompt(status, resolvedTaskDir, taskId, {
      confidence: status.confidence || 100,
      report: status.report,
      ...(gateClient ? { client: gateClient } : {})
    });
  const { redactSecrets } = require('../bridge/utils') as { redactSecrets: (s: string) => string };
  logToolCall('sannin', redactSecrets(`task_dir=${resolvedTaskDir}`), redactSecrets(res), 'sannin');
  return res;
}

function _authorizeSanninRouteSkills(effPrompt: string, selectedAgent: string): { deniedEntry: { skill: string } | null; routedSkills: string[] } {
  const candidateSkills = _resolveRoutedSkills(effPrompt, selectedAgent, { includeBlocked: true });
  const { findUnauthorizedSkill } = require('@konoha/domain') as {
    findUnauthorizedSkill: (skills: string[], agent: string, conn: Database | null) => { skill: string } | null;
  };
  const authorize = (conn: Database | null) => ({
    deniedEntry: findUnauthorizedSkill(candidateSkills, selectedAgent, conn),
    routedSkills: _filterAuthorizedSkills(candidateSkills, selectedAgent, { conn })
  });
  return _withDbConn(authorize, { deniedEntry: null, routedSkills: [] }) || authorize(null);
}

const _parallelMod = require('./workflow_sannin_dispatch') as typeof SanninDispatchMod;

function _prepareSanninDispatch(
  prompt: string | null = null,
  taskDir: string | null = null,
  projectPath: string | null = null,
  sessionId: string | null = null,
  options: AnyRec = {}
): SanninPrepareResult {
  const { getWorkspaceRoot, getActiveClient } = require('@konoha/kernel') as typeof import('@konoha/kernel');
  const cd = require('./client_detection') as typeof import('./client_detection');
  const resolvedProjPath = projectPath || getWorkspaceRoot() || process.cwd();
  const resolvedSessionId = sessionId || cd.getActiveSessionId(resolvedProjPath);
  const actClient = pickValidClient(
    options?.client,
    typeof getActiveClient === 'function' ? getActiveClient() : null,
    cd.detectActiveClient()
  );
  const resolvedTaskDir = _resolveSanninTaskDir(prompt, taskDir, resolvedProjPath, resolvedSessionId, actClient);
  fs.mkdirSync(resolvedTaskDir, { recursive: true });
  const taskId = path.basename(resolvedTaskDir);
  const loadedStatus = loadWorkflowStatus(resolvedTaskDir) as SanninStatus;
  const spawnClient = cd.resolveDetectedSpawnClient(actClient, 'universal');
  const sdlcManager = require('../workflow/kage-reviewer/sdlc_manager') as typeof SdlcManagerMod;
  const status = cleanStaleTaskArtifactsIfChanged(
    prompt,
    resolvedTaskDir,
    loadedStatus,
    options,
    (dir, st) => saveWorkflowStatus(dir, st as WorkflowCommonMod.WorkflowStatusRecord)
  );
  const pendingGate = isPendingGateStatus(status);

  if ((status.phase === 'done' || status.status === 'completed') && !pendingGate.isGate1 && !pendingGate.isGate2) {
    const res = JSON.stringify({ status: 'completed', phase: 'done', task_id: taskId, task_dir: resolvedTaskDir, session_id: resolvedSessionId, client: actClient });
    logToolCall('sannin', `task_dir=${resolvedTaskDir}`, res, 'sannin');
    return { earlyReturn: res };
  }
  if (pendingGate.isGate1 || pendingGate.isGate2) {
    enforceOrInitializeTaskLanguageContract({ status: status as AnyRec, incomingPrompt: prompt, explicitLanguage: extractExplicitLanguageOption(options), contextLabel: 'sannin_pending_gate', allowAutoInit: false });
  }
  const gateHandledRes = _handlePendingGateSannin(status, prompt, options, resolvedTaskDir, sdlcManager);
  if (gateHandledRes) {
    return { earlyReturn: gateHandledRes };
  }

  const effPrompt = _resolveEffectivePrompt(prompt, status, taskId, sdlcManager);
  if (!effPrompt) return { earlyReturn: JSON.stringify({ status: 'error', message: 'No prompt provided for task execution.' }) };
  const langCtx = enforceOrInitializeTaskLanguageContract({ status: status as AnyRec, incomingPrompt: effPrompt, explicitLanguage: extractExplicitLanguageOption(options), contextLabel: 'sannin_ingress', allowAutoInit: true })!;

  const parsedCmd = parseKonohaCommandInvocation(effPrompt);
  const invocationMode = parsedCmd.invocationMode;
  const directSubagent = parsedCmd.targetAgent;
  const sdlcConfig = sdlcManager.getProjectSdlcConfig(resolvedProjPath) as { dor_mode?: string; hitl_mode?: string };
  const dorResult = sdlcManager.checkReadiness(effPrompt, resolvedProjPath) as { ready: boolean; score?: number; missing?: string[] };
  const executionTrack = classifyExecutionTrack(effPrompt);
  const editDiscipline = classifyEditDiscipline(effPrompt);
  const parallelWorkstreams = invocationMode === 'direct_subagent' ? [] : detectParallelWorkstreams(effPrompt);
  const route = decideRoute({ prompt: effPrompt, executionTrack, workstreams: parallelWorkstreams });
  const flowHash = computeFlowHash(resolvedSessionId, taskId, effPrompt);

  const rawAgent = routeByKeywordsWithPrompt(resolvedTaskDir, effPrompt, { precomputedAgent: options.precomputedAgent as string | undefined });
  const selectedAgent = rawAgent.startsWith('mcp_') ? rawAgent.substring(4) : rawAgent;
  const { deniedEntry, routedSkills } = _authorizeSanninRouteSkills(effPrompt, selectedAgent);
  if (deniedEntry) {
    const { authorizationDeniedResult } = require('@konoha/domain') as {
      authorizationDeniedResult: (ctx: { identity: string; reason: string }, skill: string) => AnyRec;
    };
    const denial = authorizationDeniedResult(
      { identity: selectedAgent, reason: `Route to @${selectedAgent} requires red skill "${deniedEntry.skill}"; red skills may only be delegated to @akatsuki.` },
      deniedEntry.skill
    );
    const res = JSON.stringify({ status: 'blocked', phase: 'skill_authorization', task_dir: resolvedTaskDir, flow_hash: flowHash, ...denial });
    logToolCall('sannin', `task_dir=${resolvedTaskDir}`, res, 'sannin');
    return { earlyReturn: res };
  }

  _parallelMod.recordSanninTaskStatusAndFlow({
    sdlcManager, taskId, effPrompt, sdlcConfig, dorResult, executionTrack, editDiscipline, flowHash,
    routedSkills, resolvedProjPath, resolvedSessionId, actClient, resolvedTaskDir,
    route, invocationMode, directSubagent, selectedAgent, parallelWorkstreams,
    originalPrompt: langCtx.originalPrompt, languageContract: langCtx.contract, explicitLanguage: extractExplicitLanguageOption(options),
    loadStatus: loadWorkflowStatus as (dir: string) => AnyRec,
    saveStatus: saveWorkflowStatus as (dir: string, st: AnyRec) => void,
    initAdvisor: initAdvisorSessionSupervisor
  });
  if (sdlcConfig.dor_mode === 'enforced' && !dorResult.ready) {
    const res = JSON.stringify({
      status: 'blocked',
      phase: 'dor',
      message: 'Definition-of-Readiness (DoR) check failed in enforced mode. Please address the missing items before dispatching.',
      missing: dorResult.missing,
      dor_result: dorResult,
      flow_hash: flowHash,
      task_dir: resolvedTaskDir
    });
    logToolCall('sannin', `task_dir=${resolvedTaskDir}`, res, 'sannin');
    return { earlyReturn: res };
  }
  return {
    resolvedProjPath, resolvedSessionId, actClient, spawnClient, resolvedTaskDir, taskId,
    effPrompt, invocationMode, directSubagent, dorResult, executionTrack, editDiscipline, parallelWorkstreams,
    route, flowHash, selectedAgent, routedSkills, judgment: options.judgment, status,
    languageContract: langCtx.contract, languageAnchor: langCtx.anchor, originalPromptHash: langCtx.originalPromptHash
  };
}

function _finalizeSanninDispatch(prep: SanninPrepareResult, envelope: unknown): string {
  const {
    resolvedProjPath = '', resolvedSessionId = '', actClient = '', spawnClient = 'universal',
    resolvedTaskDir = '', taskId = '', effPrompt = '', invocationMode = 'konoha_orchestrator',
    directSubagent = null, dorResult = { ready: true }, executionTrack = 'fast_track', editDiscipline = 'standard',
    parallelWorkstreams = [], route = { mode: 'delegate', confidence: 0.6, reasons: [], signals: {} as SanninRouterMod.RouteSignals },
    flowHash = '', selectedAgent = 'kage', routedSkills = [], judgment
  } = prep;
  const safeProjPath = resolvedProjPath || '';
  const safePrompt = effPrompt || '';
  const agentDescriptions = _loadAgentDescriptions();
  const description = agentDescriptions[selectedAgent] || agentDescriptions[selectedAgent.replace(/_/g, '-')] || agentDescriptions[selectedAgent.replace(/-/g, '_')] || 'general-purpose delegation';
  const prepStatus = (prep.status && typeof prep.status === 'object') ? prep.status as Record<string, unknown> : {};
  const briefBlock = require('./langgraph/nodes/brief').formatBriefBlock(prepStatus.brief) as string;
  const executorPrompt = briefBlock ? `${safePrompt}\n\n${briefBlock}` : safePrompt;
  const spawnDirective = buildSpawnDirective({ client: spawnClient, agent: selectedAgent, skills: routedSkills, projectPath: safeProjPath, prompt: executorPrompt, languageAnchor: typeof prep.languageAnchor === 'string' ? prep.languageAnchor : undefined });
  const parallelSpawnDirective = parallelWorkstreams.length > 1
    ? buildParallelSpawnDirective({
      client: spawnClient,
      projectPath: safeProjPath,
      dispatches: parallelWorkstreams.map((ws) => ({ agent: ws.agent, task: ws.task || `${safePrompt} (${ws.domain} slice)`, skills: _resolveRoutedSkills(safePrompt, ws.agent) })),
      languageAnchor: typeof prep.languageAnchor === 'string' ? prep.languageAnchor : undefined
    })
    : '';

  const currentSt = loadWorkflowStatus(resolvedTaskDir) as SanninStatus;
  const existingTasks = Array.isArray(currentSt.tasks) ? currentSt.tasks : [];
  const syncBundle = syncTodoAndWalkthrough(currentSt, {
    client: actClient,
    taskDir: resolvedTaskDir,
    taskId,
    tasks: existingTasks.length > 0
      ? undefined
      : (parallelWorkstreams.length > 1
        ? parallelWorkstreams.map((ws, i) => {
          const sliceTask = (ws.task && ws.task.trim()) || `Implement ${ws.domain || ws.agent} requirements`;
          return {
            id: `task_${i + 1}`,
            content: sliceTask,
            task: sliceTask,
            agent: ws.agent,
            status: 'pending',
            priority: 'medium'
          };
        })
        : [{ id: 'task_1', content: safePrompt, task: safePrompt, agent: selectedAgent, status: 'in_progress', priority: 'medium' }])
  });
  const advisorSupervisor = initAdvisorSessionSupervisor({ client: spawnClient, status: currentSt, goal: safePrompt, todos: syncBundle.todos });
  saveWorkflowStatus(resolvedTaskDir, currentSt as WorkflowCommonMod.WorkflowStatusRecord);
  const advisorStartup = buildAdvisorStartupDirective({ client: spawnClient, projectPath: safeProjPath, prompt: safePrompt, taskDir: resolvedTaskDir });

  const instruction = _parallelMod.buildSanninInstructionText({
    selectedAgent, executionTrack, editDiscipline, flowHash, routedSkills, description,
    resolvedTaskDir, taskId, effPrompt: safePrompt, dorResult, parallelWorkstreams, resolvedProjPath: safeProjPath,
    route, envelope, spawnDirective, parallelSpawnDirective, advisorStartup,
    languageAnchor: typeof prep.languageAnchor === 'string' ? prep.languageAnchor : undefined
  }, formatRouteLine);

  const envObj = (envelope && typeof envelope === 'object') ? envelope as { agent?: unknown; skills?: unknown } : null;
  const res = JSON.stringify({
    status: 'routed', task_id: taskId, flow_hash: flowHash, selected_agent: selectedAgent,
    invocation_mode: invocationMode, direct_subagent: directSubagent || undefined,
    mandatory_kage_review: invocationMode === 'direct_subagent' ? true : undefined,
    skills: routedSkills, execution_track: executionTrack, edit_discipline: editDiscipline, parallel_eligible: parallelWorkstreams.length > 1,
    parallel_workstreams: parallelWorkstreams.length > 1 ? parallelWorkstreams : undefined,
    parallel_spawn_directive: parallelSpawnDirective || undefined,
    advisor_supervisor: { state: advisorSupervisor.state, started_from_beginning: advisorSupervisor.started_from_beginning },
    advisor_spawn_directive: {
      agent: 'advisor',
      started_from_beginning: true,
      spawn_call: advisorStartup.spawn_call || advisorStartup.cli_fallback,
      cli_fallback: advisorStartup.cli_fallback,
      steer_tool: (advisorStartup.steer_protocol || {}).tool || null
    },
    todos: (syncBundle.todos || []).map((t) => ({ id: t.id, content: t.content, status: t.status, agent: t.agent })),
    walkthrough_steps: (syncBundle.walkthrough_steps || []).map((w) => ({ id: w.id, status: w.status })),
    client_todo_directive: { native_tool: syncBundle.client_todo_directive.native_tool, progress_summary: syncBundle.client_todo_directive.progress_summary },
    route: judgment ? { ...route, judgment } : route,
    delegation_envelope: envObj ? { agent: envObj.agent, skills: envObj.skills } : undefined,
    language_contract: prep.languageContract, original_prompt_hash: prep.originalPromptHash,
    phase: 'delegation', execution_mode: route.mode, instructions: instruction, task_dir: resolvedTaskDir,
    session_id: resolvedSessionId, client: actClient, dor_result: { ready: dorResult.ready, score: dorResult.score }
  });
  const { redactSecrets } = require('../bridge/utils') as { redactSecrets: (s: string) => string };
  logToolCall('sannin', redactSecrets(`task_dir=${resolvedTaskDir}`), redactSecrets(res), 'sannin');
  return res;
}

function runSannin(
  prompt: string | null = null,
  taskDir: string | null = null,
  projectPath: string | null = null,
  sessionId: string | null = null,
  options: AnyRec = {}
): string {
  const prep = _prepareSanninDispatch(prompt, taskDir, projectPath, sessionId, options);
  if (typeof prep.earlyReturn === 'string') return prep.earlyReturn;
  const envelope = buildDelegationEnvelope({ agentName: prep.selectedAgent, projectPath: prep.resolvedProjPath, prompt: prep.effPrompt, routedSkills: prep.routedSkills, languageContract: prep.languageContract });
  return _finalizeSanninDispatch(prep, envelope);
}

const dispatchParallelSlices = (ws: SanninDispatchMod.WorkstreamSpec[], opts: SanninDispatchMod.SharedDispatchOptions) =>
  _parallelMod.dispatchParallelSlices(ws, opts, _resolveRoutedSkills);
const dispatchParallelSlicesAsync = (ws: SanninDispatchMod.WorkstreamSpec[], opts: SanninDispatchMod.SharedDispatchOptions) =>
  _parallelMod.dispatchParallelSlicesAsync(ws, opts, _resolveRoutedSkills);

/**
 * Keyword routing is free and usually right. When the top two candidates fall
 * within SJ_AMBIGUITY_MARGIN, ask the host model once; any failure leaves the
 * heuristic verdict standing.
 */
async function _judgeAmbiguousRoute(prompt: string | null, projectPath: string | null): Promise<{ source: string; reason?: string; agent?: string }> {
  const empty = { source: 'heuristic', reason: 'not ambiguous' };
  if (!prompt || typeof prompt !== 'string') return empty;
  const parsed = parseKonohaCommandInvocation(prompt);
  if (parsed.invocationMode === 'direct_subagent') return empty;
  const text = parsed.cleanPrompt || prompt;
  const executionTrack = classifyExecutionTrack(text);
  const route = decideRoute({ prompt: text, executionTrack, workstreams: detectParallelWorkstreams(text) });
  if (route.mode !== 'delegate' && route.mode !== 'pipeline') return empty;
  const { SJ_AMBIGUITY_MARGIN, judgeRoute } = require('./structured_judgment') as {
    SJ_AMBIGUITY_MARGIN: number;
    judgeRoute: (opts: { prompt: string; candidates: string[]; projectPath: string | null }) => Promise<{ source: string; reason?: string; agent?: string }>;
  };
  const sanitized = sanitizePromptForRouting(text);
  if (!isRoutingAmbiguous(sanitized, SJ_AMBIGUITY_MARGIN)) return empty;
  const candidates = rankAgentCandidates(sanitized).slice(0, 4).map((c) => c.agent);
  if (candidates.length < 2) return empty;
  return judgeRoute({ prompt: text, candidates, projectPath });
}

async function _prepareSanninDispatchAsync(
  prompt: string | null = null,
  taskDir: string | null = null,
  projectPath: string | null = null,
  sessionId: string | null = null,
  options: AnyRec = {}
): Promise<SanninPrepareResult> {
  const judgment = options.precomputedAgent ? null : await _judgeAmbiguousRoute(prompt, projectPath);
  const opts = judgment && judgment.source === 'model' ? { ...options, precomputedAgent: judgment.agent } : options;
  return _prepareSanninDispatch(prompt, taskDir, projectPath, sessionId, { ...opts, judgment: judgment || { source: 'heuristic', reason: 'not ambiguous' } });
}

const runSanninAsync = (
  prompt: string | null = null,
  taskDir: string | null = null,
  projectPath: string | null = null,
  sessionId: string | null = null,
  options: AnyRec = {}
): Promise<unknown> =>
  _parallelMod.runSanninAsync(
    {
      prepare: _prepareSanninDispatch,
      prepareAsync: _prepareSanninDispatchAsync,
      finalize: _finalizeSanninDispatch,
      buildEnvelopeAsync: buildDelegationEnvelopeAsync
    },
    { prompt, taskDir, projectPath, sessionId, options }
  );

export {
  parseKonohaCommandInvocation,
  routeByKeywordsWithPrompt,
  classifyExecutionTrack,
  classifyEditDiscipline,
  detectParallelWorkstreams,
  rankAgentCandidates,
  isRoutingAmbiguous,
  dispatchParallelSlices,
  dispatchParallelSlicesAsync,
  computeFlowHash,
  runSannin,
  runSanninAsync
};
