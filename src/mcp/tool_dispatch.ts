'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { getCanonicalAgentNames, normalizeAgentName, swallow } from '@konoha/kernel';
import runtimeState = require('@konoha/kernel');
import clientDetection = require('./client_detection');
import skillsMod = require('./skills');
import antiSlop = require('./anti_slop');
import buildSpec = require('./build_spec');
import workflowMod = require('./workflow');
import webSearchMod = require('./web_search');
import imageSearchMod = require('../image_search');
import aiDetectorMod = require('./ai_detector');
import docsAiDetectorMod = require('./docs_ai_detector');
import memoryReporting = require('./memory_reporting');
import fileToolsRouter = require('../file_tools_router');
import graphDispatch = require('./workflow_graph_dispatch');

type AnyRec = Record<string, unknown>;

/** Coerce a possibly-unknown dispatch arg to string|null without changing values. */
function _str(v: unknown): string | null {
  return v === undefined || v === null ? null : String(v);
}

const { findSkill, findSkillAsync, listSkills, getSkill, useSkills, optimizeReport } = skillsMod;
const { runAntiSlopAudit } = antiSlop;
const { buildFromSource, buildFromText } = buildSpec;
const { getResolvedTaskDir, runSannin } = workflowMod;
const { runWebSearch } = webSearchMod;
const { runImageSearch } = imageSearchMod;
const { runWebsiteAiDetector, runWebsiteAiDetectorSync } = aiDetectorMod;
const { runDocsAiDetector, runDocsAiDetectorSync } = docsAiDetectorMod;
const { getProjectContext, saveProjectContext, queryProjectMemory, runMcpAgent, runMcpAgentAsync, reportFromAgent, reportFromAgentAsync } = memoryReporting;

const { BOUNDED_FILE_TOOL_NAMES } = fileToolsRouter;
const FILE_TOOLS = new Set(BOUNDED_FILE_TOOL_NAMES);

/**
 * Tools whose real work is the async LangGraph workflow. They only produce
 * gates, pickers, confidence and the Akatsuki pre-gate on `executeTool`; the
 * sync `executeToolSync` path returns routing metadata alone. Every MCP
 * transport must therefore await `executeTool` for these names.
 */
const { WORKFLOW_GRAPH_TOOLS, dispatchWorkflowGraphAsync: _dispatchWorkflowGraphAsync } = graphDispatch;

const DELEGATION_TARGET_AGENTS = new Set([
  'sannin', 'kage', 'genin', 'chunin', 'jonin', 'anbu', 'akatsuki', 'yamanaka', 'tokubetsu_jonin', 'tokubetsu-jonin'
]);

function _resolveCallAgent(toolName: string, args: AnyRec, guardAgent = ''): string {
  const liveActivity = require('@konoha/kernel') as typeof import('@konoha/kernel');
  const normTool = String(toolName || '').trim().toLowerCase();
  const isChildWorker = process.env.KONOHA_IS_CHILD_WORKER === '1';
  const explicit = typeof clientDetection.detectExplicitAgent === 'function'
    ? clientDetection.detectExplicitAgent({ includeSessionOverride: false })
    : null;
  const explicitNorm = explicit && !liveActivity.isUnattributedAgent(explicit) ? normalizeAgentName(explicit) : '';
  const isAkatsukiAuth = guardAgent === 'akatsuki' || explicitNorm === 'akatsuki';
  const isReadOnlyExplicit = explicitNorm === 'genin' || explicitNorm === 'advisor';

  const rawArg = args.agent || args.agent_name;
  if (typeof rawArg === 'string' && !liveActivity.isUnattributedAgent(rawArg) && !isReadOnlyExplicit && !(isChildWorker && explicitNorm)) {
    const normArg = normalizeAgentName(rawArg);
    if (normArg && (normArg !== 'akatsuki' || isAkatsukiAuth)) return normArg;
  }

  if (['get_skill', 'use_skills', 'get_soul', 'report_from_agent'].includes(normTool) && !isReadOnlyExplicit && !(isChildWorker && explicitNorm)) {
    const ownerHint = liveActivity.inferSessionOwnerHint(toolName, args || {});
    if (ownerHint && (ownerHint !== 'akatsuki' || isAkatsukiAuth)) {
      if (!isChildWorker) liveActivity.setSessionAgentOverride(ownerHint);
      return ownerHint;
    }
  }

  if (explicitNorm) return explicitNorm;

  if (DELEGATION_TARGET_AGENTS.has(normTool)) {
    return (guardAgent && !liveActivity.isUnattributedAgent(guardAgent)) ? guardAgent : 'sannin';
  }

  const specDef = liveActivity.TOOL_DEFAULT_AGENTS?.[normTool] || '';
  if (specDef && specDef !== 'genin' && specDef !== 'sannin') return specDef;

  if (guardAgent && !liveActivity.isUnattributedAgent(guardAgent)) return guardAgent;
  return liveActivity.inferAgentFromTool(toolName, args || {}, 'sannin');
}

function _logFileToolSavings(toolName: string, args: AnyRec, text: string, agent: string, includeClient = false): void {
  try {
    const retBytes = Buffer.byteLength(text || '', 'utf8');
    const logger = require('../tools_savings_logger') as typeof import('../tools_savings_logger');
    const meta: { agent: string; client?: string } = { agent };
    if (includeClient) {
      meta.client = runtimeState.getMcpContext?.()?.client || runtimeState.getActiveClient?.() || clientDetection.detectActiveClient() || 'unattributed';
    }
    logger.log(toolName, JSON.stringify(args || {}).slice(0, 500), retBytes, meta);
  } catch (err) {
    require('@konoha/kernel').swallow(err, includeClient ? 'tool_dispatch:log_file_tool' : 'tool_dispatch:log_code_tool');
  }
}

function _dispatchFileTool(toolName: string, args: AnyRec, agent?: string): string | null {
  if (!FILE_TOOLS.has(toolName)) return null;
  const router = require('../file_tools_router') as typeof import('../file_tools_router');
  const { text } = router.dispatchTool(toolName, args || {});
  _logFileToolSavings(toolName, args, text, agent || _resolveCallAgent(toolName, args || {}), true);
  return text;
}

const SKILL_READ_TOOLS = Object.freeze(['get_skill', 'use_skills', 'use_skill']);

function _skillTargetNames(toolName: string, args: AnyRec): string[] {
  if (toolName === 'get_skill') return [String(args.name || '')];
  const raw = args.skills || args.name || args.skill || args.names;
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === 'string') return raw.split(',').map((s) => s.trim()).filter(Boolean);
  return [];
}

function _prepareFindSkillArgs(args: AnyRec, agent: string): { deniedJson: string } | { keyword: string; limit: number; compact: boolean; taskId: string | null; flowHash: string | null; language?: string; taskDir?: string } {
  let keyword: unknown = args.keyword || args.keywords || args.query || args.Query || '';
  if (Array.isArray(keyword)) keyword = keyword.join(' ');
  const { authorizeSkillAccess, authorizationDeniedResult } = require('@konoha/domain');
  const keyDenied = authorizeSkillAccess({ skillName: String(keyword), agentName: agent });
  if (!keyDenied.authorized) return { deniedJson: JSON.stringify(authorizationDeniedResult(keyDenied, String(keyword))) };
  const parsedLimit = parseInt(String(args.limit ?? 3), 10);
  const limit = Math.min(Math.max(Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 3, 1), 10);
  return { keyword: String(keyword), limit, compact: Boolean(args.compact), taskId: _str(args.task_id || args.taskId), flowHash: _str(args.flow_hash || args.flowHash), language: _str(args.language || args.lang) || undefined, taskDir: _str(args.task_dir || args.taskDir) || undefined };
}
const _findSkillLimitArg = (p: { limit: number; compact: boolean; taskId: string | null; flowHash: string | null; language?: string; taskDir?: string }, agent: string) =>
  (p.language || p.taskDir) ? { limit: p.limit, agentName: agent, compact: p.compact, taskId: p.taskId, flowHash: p.flowHash, language: p.language, taskDir: p.taskDir } : p.limit;

function _dispatchSkillsTool(toolName: string, args: AnyRec, agent: string): string | null {
  if (toolName === 'find_skill') {
    const p = _prepareFindSkillArgs(args, agent);
    return 'deniedJson' in p ? p.deniedJson : findSkill(p.keyword, _findSkillLimitArg(p, agent), agent, p.compact, p.taskId, p.flowHash);
  }
  if (SKILL_READ_TOOLS.includes(toolName)) {
    const authz = require('@konoha/domain');
    for (const skillName of _skillTargetNames(toolName, args)) {
      const result = authz.authorizeSkillAccess({ skillName, agentName: agent });
      if (!result.authorized) return JSON.stringify(authz.authorizationDeniedResult(result, skillName));
    }
  }
  if (toolName === 'list_skills') {
    return listSkills(agent, (args.fields as string[] | undefined) || null, {
      limit: typeof args.limit === 'number' ? args.limit : undefined,
      offset: typeof args.offset === 'number' ? args.offset : undefined,
      type: _str(args.type) || undefined,
      filter: _str(args.filter) || undefined,
      include_references: args.include_references !== undefined ? Boolean(args.include_references) : undefined
    });
  }
  if (toolName === 'get_skill') {
    return getSkill(String(args.name || ''), agent, {
      tokenBudget: (args.token_budget || args.tokenBudget || args.budget || 0) as number,
      section: _str(args.section) || undefined,
      taskId: _str(args.task_id || args.taskId),
      sessionId: _str(args.session_id || args.sessionId) || clientDetection.getActiveSessionId(),
      flowHash: _str(args.flow_hash || args.flowHash),
      language: _str(args.language || args.lang) || undefined,
      taskDir: _str(args.task_dir || args.taskDir) || undefined,
      full: Boolean(args.full || args.forceFull)
    });
  }
  if (toolName === 'use_skills' || toolName === 'use_skill') {
    const skillsArg = args.skills || args.name || args.skill || args.names;
    return useSkills(skillsArg, agent, {
      tokenBudget: (args.token_budget || args.tokenBudget || args.budget || 0) as number,
      section: _str(args.section) || undefined,
      full: Boolean(args.full || args.forceFull),
      taskId: _str(args.task_id || args.taskId),
      sessionId: _str(args.session_id || args.sessionId) || clientDetection.getActiveSessionId(),
      flowHash: _str(args.flow_hash || args.flowHash),
      language: _str(args.language || args.lang) || undefined,
      taskDir: _str(args.task_dir || args.taskDir) || undefined
    });
  }
  if (toolName === 'optimize_report') {
    return optimizeReport(args.keyword as string | undefined, agent);
  }
  return null;
}

function _dispatchAkatsukiInit(args: AnyRec): string {
  const akatsukiInit = require('../workflow/akatsuki/init');
  const action = args.action || 'init';
  if (action === 'status') {
    const { getLabStatus, detectEngines } = require('../workflow/akatsuki/lab');
    const detected = detectEngines();
    const labName = args.lab_name || 'akatsuki-lab';
    const engineStatuses = detected.available.map((e: string) => ({
      engine: e,
      status: getLabStatus(labName, e)
    }));
    return JSON.stringify({ status: 'ok', detected_engines: detected, labs: engineStatuses }, null, 2);
  }
  if (action === 'list_tools') {
    const tools = akatsukiInit.listKaliTools({ query: args.query, category: args.category });
    return JSON.stringify({ status: 'ok', count: tools.length, tools }, null, 2);
  }
  if (action === 'add_tool') {
    return JSON.stringify(akatsukiInit.addTool(args.tool || args), null, 2);
  }
  if (action === 'remove_tool') {
    return JSON.stringify(akatsukiInit.removeTool(args.tool_id || args.id || (args.tool && (args.tool as AnyRec).id)), null, 2);
  }
  return JSON.stringify(akatsukiInit.initLab(args), null, 2);
}

function _resolveFlowHash(args: AnyRec, taskDir: unknown): string | null {
  let flowHash = args.flow_hash || args.flowHash || null;
  const taskId = args.task_id || args.taskId || (taskDir ? path.basename(String(taskDir)) : null);
  if (!flowHash && taskId) {
    try {
      const sdlcManager = require('../workflow/kage-reviewer/sdlc_manager');
      const t = sdlcManager.getTask(taskId as string);
      if (t?.evidence) {
        const ev = typeof t.evidence === 'string' ? JSON.parse(t.evidence) : t.evidence;
        if ((ev as AnyRec)?.flow_hash) flowHash = (ev as AnyRec).flow_hash as string;
      }
    } catch (err) {
      swallow(err, 'mcp.tool_dispatch.flow_hash_lookup');
    }
  }
  return flowHash as string | null;
}

type AgentRunner = (agentName: string, ...args: unknown[]) => string | Promise<string>;

function _dispatchAgentDelegation(
  toolName: string,
  args: AnyRec,
  callerIdentity: string,
  agentRunner: AgentRunner = runMcpAgent,
  useSpecialistGraph = false
): string | Promise<string> | null {
  const delegatable = getCanonicalAgentNames().filter((n) => n !== 'sannin');
  if (!delegatable.includes(normalizeAgentName(toolName))) return null;

  if (useSpecialistGraph) {
    const { dispatchSpecialistFromMcpArgs } = require('./langgraph/agent_graphs') as typeof import('./langgraph/agent_graphs');
    return dispatchSpecialistFromMcpArgs(toolName, args, { callerIdentity, projectPath: String(runtimeState.getWorkspaceRoot() || ''), flowHash: _resolveFlowHash(args, args.task_dir), runner: agentRunner as (a: string, o: Record<string, unknown>) => Promise<string> });
  }

  if (toolName === 'akatsuki') {
    const akatsukiExplicitLab = Boolean(
      args.workflow_type || args.standalone || args.authorized !== undefined || args.execute_workflow || args.run_workflow
    );
    if (akatsukiExplicitLab) {
      const { dispatchAkatsuki } = require('../workflow/akatsuki/workflows');
      // Caller identity comes from the trusted dispatch context, never from the
      // requested target: toolName === 'akatsuki' is what was asked for, not who asked.
      return dispatchAkatsuki({ ...args, agentName: callerIdentity || null }) as string;
    }
  }

  let extraContext = args.context;
  let extraConstraints = args.constraints;
  if (toolName === 'yamanaka' && (args.preset !== undefined || args.mode !== undefined)) {
    try {
      const { applyYamanakaPresetConstraints } = require('./langgraph/agent_graphs') as typeof import('./langgraph/agent_graphs');
      const applied = applyYamanakaPresetConstraints(args, extraContext, extraConstraints);
      extraContext = applied.context;
      extraConstraints = applied.constraints;
    } catch (err) {
      return JSON.stringify({ error: err instanceof Error ? err.message : String(err) });
    }
  }

  return agentRunner(toolName, {
    task: args.task || args.prompt || args.instructions,
    context: extraContext,
    constraints: extraConstraints,
    skills: args.skills,
    tasteDials: args.taste_dials || args.tasteDials,
    projectPath: args.project_path || runtimeState.getWorkspaceRoot(),
    taskDir: args.task_dir,
    sessionId: args.session_id || args.sessionId,
    flowHash: _resolveFlowHash(args, args.task_dir),
    taskId: args.task_id || args.taskId || null,
    client: args.client || null,
    worktree: args.worktree || args.worktree_path || null,
    ...(args.language ?? args.explicitLanguage ? { explicitLanguage: args.language ?? args.explicitLanguage } : {}),
    ...(args.language_contract ? { languageContract: args.language_contract } : {})
  });
}

function _dispatchWorkflowCore(toolName: string, args: AnyRec, agent: string): string | null {
  if (toolName === 'build_from_source') {
    const { name, source_dir, framework } = args;
    if (!name || !source_dir || !framework) {
      return JSON.stringify({ error: 'Missing required arguments: name, source_dir, and framework are all required.' });
    }
    return buildFromSource(name as string, source_dir as string, framework as string, agent, args.taste_dials);
  }
  if (toolName === 'build_from_text') {
    const { name, description, framework } = args;
    if (!name || !description || !framework) {
      return JSON.stringify({ error: 'Missing required arguments: name, description, and framework are all required.' });
    }
    return buildFromText(name as string, description as string, framework as string, agent, args.taste_dials);
  }
  if (toolName === 'get_resolved_task_dir') {
    const projPath = String(args.project_path || runtimeState.getWorkspaceRoot());
    const sessId = args.session_id || args.sessionId;
    return JSON.stringify({ status: 'ok', task_dir: getResolvedTaskDir(_str(args.task_dir), projPath, sessId as string | undefined) });
  }
  if (toolName === 'sannin') {
    const prompt = args.prompt || args.task || args.instructions;
    const projPath = String(args.project_path || runtimeState.getWorkspaceRoot());
    const sessId = args.session_id || args.sessionId;
    return runSannin(prompt as string, _str(args.task_dir), projPath, sessId as string | null, args);
  }
  if (toolName === 'check_readiness') {
    const sdlcManager = require('../workflow/kage-reviewer/sdlc_manager');
    const taskInput = args.task || args.prompt || args.description || '';
    const projPath = args.project_path || runtimeState.getWorkspaceRoot();
    return JSON.stringify(sdlcManager.checkReadiness(taskInput, projPath));
  }
  return null;
}


function _isReportTool(toolName: string): boolean {
  return toolName === 'report_from_agent' || Boolean(toolName && toolName.startsWith('report_from_'));
}

function _reportInvocation(toolName: string, args: AnyRec, agent: string): AnyRec {
  let inferredAgent = (toolName && toolName.startsWith('report_from_'))
    ? toolName.replace('report_from_', '')
    : (args.agent_name || args.agent || agent);
  if (inferredAgent === 'agent' || !inferredAgent) inferredAgent = args.agent_name || args.agent || agent;
  // The positional report contract has no slot for goal/plan/todos, and the
  // drift judge needs them. The object form carries every field through.
  return {
    ...args,
    agent: inferredAgent,
    projectPath: args.project_path || args.projectPath || runtimeState.getWorkspaceRoot()
  };
}

function _dispatchMemory(toolName: string, args: AnyRec, agent: string): string | null {
  if (_isReportTool(toolName)) {
    return reportFromAgent(_reportInvocation(toolName, args, agent), '') as string;
  }
  if (toolName === 'get_project_context') {
    return getProjectContext(String(args.project_path || runtimeState.getWorkspaceRoot()), _str(args.session_id));
  }
  if (toolName === 'save_project_context') {
    return saveProjectContext(String(args.project_path || runtimeState.getWorkspaceRoot()), String(args.context_summary || ''), args.tech_stack as Record<string, unknown> | null, _str(args.session_id));
  }
  if (toolName === 'query_project_memory') {
    return queryProjectMemory(String(args.query || ''), String(args.project_path || runtimeState.getWorkspaceRoot()), _str(args.agent_name), _str(args.memory_type), parseInt(String(args.limit || 10), 10), _str(args.session_id));
  }
  if (toolName === 'migrate_skills') {
    const migrateModule = require('../migrate');
    const out = migrateModule.migrate_skills(args);
    if (typeof skillsMod.clearSkillQueryCache === 'function') skillsMod.clearSkillQueryCache();
    return JSON.stringify(out);
  }
  return null;
}

async function _dispatchMemoryAsync(toolName: string, args: AnyRec, agent: string): Promise<string | null> {
  if (!_isReportTool(toolName)) return null;
  return reportFromAgentAsync(_reportInvocation(toolName, args, agent), '');
}

const { dispatchPersonaMemory } = require('./persona_memory_dispatch') as typeof import('./persona_memory_dispatch');

function _resolveServerEntryPath(): string {
  const ext = path.extname(__filename) === '.ts' ? '.ts' : '.js';
  const primary = path.resolve(__dirname, '..', `server${ext}`);
  return fs.existsSync(primary) ? primary : path.resolve(__dirname, '..', ext === '.ts' ? 'server.js' : 'server.ts');
}

function _spawnServerTool(toolName: string, payload: AnyRec, agent: string, timeout: number, maxBuffer: number): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [_resolveServerEntryPath(), '--tool', toolName, JSON.stringify(payload || {})], {
    encoding: 'utf-8',
    timeout,
    maxBuffer,
    env: { ...process.env, KONOHA_DISPATCH_AGENT: agent || 'none' }
  });
}

function _dispatchAuditAndDetectors(toolName: string, args: AnyRec, agent: string): string | null {
  if (toolName === 'get_task_evidence' || toolName === 'get_slop_findings') {
    const sdlcManager = require('../workflow/kage-reviewer/sdlc_manager');
    const taskId = args.task_id || args.id || (args.task_dir ? path.basename(String(args.task_dir)) : null);
    if (!taskId) return JSON.stringify({ error: 'Missing required argument: task_id' });
    const task = sdlcManager.getTask(taskId as string);
    if (!task) return JSON.stringify({ error: `Task not found: ${taskId}` });
    if (toolName === 'get_task_evidence') {
      const ev = task.evidence || {};
      return JSON.stringify({ task_id: task.id, status: task.status, evidence: ev, total_reports: Object.keys(ev).length, updated_at: task.updated_at });
    }
    return JSON.stringify({ task_id: task.id, status: task.status, slop_result: task.slop_result || {}, slop_cycles: task.slop_cycles || 0, updated_at: task.updated_at });
  }
  if (toolName === 'anti_slop') return runAntiSlopAudit(args, agent);
  if (toolName === 'qa_codify') return JSON.stringify(require('../workflow/qa-automation/qa_tools').qaCodify(args));
  if (toolName === 'qa_e2e_run') return JSON.stringify(require('../workflow/qa-automation/qa_tools').qaE2eRun(args));
  if (toolName === 'website_ai_detector') {
    const target = args.target || args.path || args.url || args.site;
    if (!target) return JSON.stringify({ error: 'Missing required argument: target (site directory path or http(s) URL)' });
    const syncRes = runWebsiteAiDetectorSync(String(target), agent);
    if (syncRes !== null) return syncRes;
    const res = _spawnServerTool('website_ai_detector', { ...args, target: String(target) }, agent, 30000, 10 * 1024 * 1024);
    if (res.error) return JSON.stringify({ error: res.error.message || String(res.error) });
    return String(res.stdout || '').trim() || String(res.stderr || '').trim() || JSON.stringify({ status: 'error', message: 'No output from website_ai_detector' });
  }
  if (toolName === 'docs_ai_detector') {
    const target = args.file_path || args.target || args.path || args.file;
    if (!target) return JSON.stringify({ error: 'Missing required argument: file_path (document file path)' });
    return runDocsAiDetectorSync(String(target), agent);
  }
  if (toolName === 'vault_list') {
    return JSON.stringify(require('./vault_tools').handleVaultList(args));
  }
  if (toolName === 'cve_lookup') {
    return JSON.stringify(require('./cve_tools').handleCveLookupSync(args));
  }
  return null;
}

function _executeToolInternal(toolName: string, args: AnyRec, authAgent: string, telemetryAgent: string = authAgent): string {
  const fileRes = _dispatchFileTool(toolName, args, telemetryAgent);
  if (fileRes !== null) return fileRes;

  const skillsRes = _dispatchSkillsTool(toolName, args, authAgent);
  if (skillsRes !== null) return skillsRes;

  const wfRes = _dispatchWorkflowCore(toolName, args, telemetryAgent);
  if (wfRes !== null) return wfRes;

  if (toolName === 'akatsuki_init') {
    return _dispatchAkatsukiInit(args);
  }

  const agentRes = _dispatchAgentDelegation(toolName, args, authAgent);
  if (agentRes !== null && typeof agentRes === 'string') return agentRes;
  if (agentRes !== null) throw new Error('sync delegation returned a promise');

  const memRes = _dispatchMemory(toolName, args, telemetryAgent);
  if (memRes !== null) return memRes;

  const personaRes = dispatchPersonaMemory(toolName, args, authAgent);
  if (personaRes !== null) return personaRes;

  const auditRes = _dispatchAuditAndDetectors(toolName, args, telemetryAgent);
  if (auditRes !== null) return auditRes;

  return JSON.stringify({ error: `Unknown tool: ${toolName}` });
}

/**
 * Identity resolution rule: an active @genin session is pinned to strict
 * read-only mode even if args override agent; otherwise an explicit agent
 * is respected and detection applies when no agent was supplied.
 */
const {
  checkGeninToolAccess,
  applyGeninCodeIndexBounds,
  resolveAgentIdentity
} = require('./genin_guard') as typeof import('./genin_guard');

function _resolveAgentIdentity(args: AnyRec): string {
  return resolveAgentIdentity(args, clientDetection.detectActiveAgent);
}

function _isStructuredErrorOutput(text: string): boolean {
  try {
    const parsed = JSON.parse(text) as { error?: unknown; status?: unknown; ok?: unknown } | null;
    return Boolean(
      parsed &&
      typeof parsed === 'object' &&
      (Boolean(parsed.error) || parsed.status === 'error' || parsed.ok === false)
    );
  } catch (err) {
    swallow(err, 'mcp.tool_dispatch.parse_structured_error');
    return false;
  }
}

function _formatSpawnToolOutput(res: ReturnType<typeof spawnSync>, toolName: string): string {
  if (res.error) return JSON.stringify({ error: res.error.message || String(res.error), tool: toolName });
  const stdout = (res.stdout ? String(res.stdout) : '').trim();
  const stderr = (res.stderr ? String(res.stderr) : '').trim();
  if (res.signal || (typeof res.status === 'number' && res.status !== 0)) {
    if (stdout && _isStructuredErrorOutput(stdout)) return stdout;
    return JSON.stringify({
      error: stderr || stdout || `${toolName} exited with status ${res.status ?? res.signal}`,
      status: res.status,
      signal: res.signal,
      tool: toolName
    });
  }
  return stdout || stderr || JSON.stringify({ error: `No output from ${toolName}`, tool: toolName });
}

function executeToolSync(toolName: string, args: AnyRec = {}): string {
  const agent = _resolveAgentIdentity(args);
  const geninCheck = checkGeninToolAccess(toolName, args, () => agent);
  if (!geninCheck.allowed) {
    return JSON.stringify({ error: geninCheck.error });
  }
  const boundedArgs = applyGeninCodeIndexBounds(toolName, args, agent) as AnyRec;
  if (toolName.startsWith('code_')) {
    return require('../file_tools_router').dispatchTool(toolName, boundedArgs).text;
  }

  if (['web_search', 'image_search', 'document_create', 'spreadsheet_create', 'presentation_create', 'diagram_create', 'diagram_export', 'animation_export'].includes(toolName)) {
    return _formatSpawnToolOutput(_spawnServerTool(toolName, boundedArgs, agent, 60000, 15 * 1024 * 1024), toolName);
  }

  return _executeToolInternal(toolName, boundedArgs, agent, _resolveCallAgent(toolName, boundedArgs, agent));
}

async function _executeHeavyToolAsync(toolName: string, args: AnyRec, agent: string): Promise<string | null> {
  if (toolName === 'anti_slop') {
    // The scanner runs a subprocess for up to 60s; awaiting it keeps every other
    // JSON-RPC response flowing instead of freezing the whole MCP event loop.
    return await antiSlop.runAntiSlopAuditAsync(args as antiSlop.AntiSlopAuditArgs, agent);
  }
  if (toolName === 'qa_e2e_run') {
    return JSON.stringify(await require('../workflow/qa-automation/qa_tools').qaE2eRunAsync(args));
  }
  if (toolName === 'web_search') {
    const parsedNum = parseInt(String(args.num_results || 5), 10);
    const numResults = Math.min(Math.max(Number.isFinite(parsedNum) ? parsedNum : 5, 1), 25);
    const searchDepth = ['standard', 'deep'].includes(String(args.search_depth)) ? String(args.search_depth) : 'standard';
    return await runWebSearch(String(args.query || ''), numResults, searchDepth, agent, {
      excludeUrls: Array.isArray(args.exclude_urls) ? (args.exclude_urls as string[]) : undefined
    });
  }
  if (toolName === 'image_search') {
    const parsedLimit = parseInt(String(args.num_results || 5), 10);
    return await runImageSearch(String(args.query || ''), Math.min(Math.max(Number.isFinite(parsedLimit) ? parsedLimit : 5, 1), 50), agent || null);
  }
  const docEngineMethod = ({
    document_create: 'documentCreate', spreadsheet_create: 'spreadsheetCreate',
    presentation_create: 'presentationCreate', diagram_create: 'diagramCreate',
    diagram_export: 'diagramExport', animation_export: 'animationExport'
  } as Record<string, string>)[toolName];
  if (docEngineMethod) {
    return JSON.stringify(await require('../workflow/tokubetsu-scribe/document_engine')[docEngineMethod](args));
  }
  if (toolName === 'website_ai_detector') {
    const target = args.target || args.path || args.url || args.site;
    if (!target) return JSON.stringify({ error: 'Missing required argument: target (site directory path or http(s) URL)' });
    return await runWebsiteAiDetector(String(target), agent);
  }
  if (toolName === 'docs_ai_detector') {
    const target = args.file_path || args.target || args.path || args.file;
    if (!target) return JSON.stringify({ error: 'Missing required argument: file_path (document file path)' });
    return await runDocsAiDetector(String(target), agent);
  }
  if (toolName === 'vault_list') {
    return JSON.stringify(require('./vault_tools').handleVaultList(args));
  }
  if (toolName === 'vault_run') {
    return JSON.stringify(await require('./vault_tools').handleVaultRun({ ...args, agent }));
  }
  if (toolName === 'cve_lookup') {
    return JSON.stringify(await require('./cve_tools').handleCveLookup(args));
  }
  return null;
}

function _inspectToolResultState(text: string): { needsLook: boolean; waitingForUser: boolean; handoffTarget: string; detail: string } {
  const empty = { needsLook: false, waitingForUser: false, handoffTarget: '', detail: '' };
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return empty;
  try {
    const parsed = JSON.parse(trimmed) as { error?: unknown; status?: unknown; ok?: unknown; hitl_gate?: unknown; assigned_agent?: unknown; delegated_to?: unknown } | null;
    if (!parsed || typeof parsed !== 'object') return empty;
    const statusStr = String(parsed.status || '').toLowerCase();
    const waitingForUser = statusStr === 'pending_plan_approval' || statusStr === 'pending_human_signoff' || Boolean(parsed.hitl_gate);
    const needsLook = Boolean(parsed.error) || parsed.status === 'error' || parsed.ok === false;
    const rawTarget = String(parsed.delegated_to || parsed.assigned_agent || '').trim();
    const detail = String(parsed.hitl_gate || parsed.status || parsed.error || '').slice(0, 120);
    return { needsLook, waitingForUser, handoffTarget: rawTarget ? normalizeAgentName(rawTarget) : '', detail };
  } catch (err) {
    swallow(err, 'mcp.tool_dispatch.inspect_result_state');
    const detail = err instanceof Error ? err.message.slice(0, 120) : 'malformed json result';
    return { ...empty, needsLook: true, detail };
  }
}

async function executeTool(toolName: string, args: AnyRec = {}): Promise<string> {
  const liveActivity = require('@konoha/kernel') as typeof import('@konoha/kernel');
  const agent = _resolveAgentIdentity(args);
  const geninCheck = checkGeninToolAccess(toolName, args, () => agent);
  if (!geninCheck.allowed) {
    return JSON.stringify({ error: geninCheck.error });
  }
  const boundedArgs: AnyRec = applyGeninCodeIndexBounds(toolName, args, agent) as AnyRec;
  const effectiveAgent = _resolveCallAgent(toolName, boundedArgs, agent);
  const dispatchClient = (typeof runtimeState.getMcpContext === 'function' ? runtimeState.getMcpContext()?.client : '')
    || (typeof runtimeState.getActiveClient === 'function' ? runtimeState.getActiveClient() : '')
    || clientDetection.detectActiveClient()
    || 'unattributed';
  const dispatchSessionId = (typeof runtimeState.getActiveSessionId === 'function' ? runtimeState.getActiveSessionId() : '') || '';
  const dispatchWorkspace = (typeof runtimeState.getWorkspaceRoot === 'function' ? runtimeState.getWorkspaceRoot() : '') || '';
  const liveToken = liveActivity.beginLiveToolExecution({
    agent: effectiveAgent,
    client: dispatchClient,
    sessionId: dispatchSessionId,
    workspaceRoot: dispatchWorkspace,
    tool: toolName,
    source: 'tool_dispatch'
  });
  let succeeded = true;
  let resultState = { needsLook: false, waitingForUser: false, handoffTarget: '', detail: '' };
  const recordOutcome = (text: string): string => {
    resultState = _inspectToolResultState(text);
    if (resultState.handoffTarget) {
      liveActivity.recordLiveAgentHandoff(effectiveAgent || 'sannin', resultState.handoffTarget, {
        tool: toolName,
        task_id: String(boundedArgs.task_id || boundedArgs.taskId || ''),
        detail: resultState.detail || `${toolName} delegation`
      });
    }
    return text;
  };
  try {
    if (toolName.startsWith('code_')) {
      const dispatched = await require('../file_tools_router').dispatchToolAsync(toolName, boundedArgs);
      _logFileToolSavings(toolName, boundedArgs, dispatched.text, effectiveAgent);
      return recordOutcome(dispatched.text);
    }

    if (toolName === 'find_skill') {
      const p = _prepareFindSkillArgs(boundedArgs, agent);
      return recordOutcome('deniedJson' in p ? p.deniedJson : await findSkillAsync(p.keyword, _findSkillLimitArg(p, agent), agent, p.compact, p.taskId, p.flowHash));
    }

    const heavyRes = await _executeHeavyToolAsync(toolName, boundedArgs, effectiveAgent);
    if (heavyRes !== null) return recordOutcome(heavyRes);

    const graphRes = await _dispatchWorkflowGraphAsync(toolName, boundedArgs, effectiveAgent);
    if (graphRes !== null) {
      return recordOutcome(typeof graphRes === 'object' ? JSON.stringify(graphRes) : graphRes as string);
    }

    const normTarget = normalizeAgentName(toolName);
    if (getCanonicalAgentNames().filter((n) => n !== 'sannin').includes(normTarget)) {
      liveActivity.recordLiveAgentHandoff(effectiveAgent || 'sannin', normTarget, {
        tool: toolName,
        task_id: String(boundedArgs.task_id || boundedArgs.taskId || ''),
        detail: String(boundedArgs.task || boundedArgs.prompt || boundedArgs.instructions || '').slice(0, 120)
      });
    }
    const delegationRes = await _dispatchAgentDelegation(toolName, boundedArgs, agent, runMcpAgentAsync, true);
    if (delegationRes !== null) {
      return recordOutcome(typeof delegationRes === 'object' ? JSON.stringify(delegationRes) : delegationRes as string);
    }

    const memoryRes = await _dispatchMemoryAsync(toolName, boundedArgs, effectiveAgent);
    if (memoryRes !== null) return recordOutcome(memoryRes);

    const res = _executeToolInternal(toolName, boundedArgs, agent, effectiveAgent);
    return recordOutcome(typeof res === 'object' && res !== null ? JSON.stringify(res) : res);
  } catch (err) {
    succeeded = false;
    resultState = { needsLook: true, waitingForUser: false, handoffTarget: '', detail: err instanceof Error ? err.message : String(err) };
    throw err;
  } finally {
    liveActivity.endLiveToolExecution(liveToken, succeeded, {
      needsLook: resultState.needsLook,
      waitingForUser: resultState.waitingForUser,
      detail: resultState.detail
    });
  }
}

function validateManifestArguments(toolName: string, args: AnyRec): AnyRec {
  const fileTools = require('../file_tools_router');
  const normalized = fileTools.normalizeToolArguments(toolName, args);
  if (args && typeof args === 'object' && !Array.isArray(args) && normalized && typeof normalized === 'object' && !Array.isArray(normalized)) {
    for (const k of Object.keys(args)) delete args[k];
    Object.assign(args, normalized);
  }
  const manifestTools = (fileTools.MCP_MANIFEST && fileTools.MCP_MANIFEST.tools) || [];
  const schema = manifestTools.find((t: { name: string }) => t.name === toolName)?.inputSchema;
  const validationCopy = (normalized && typeof normalized === 'object' && !Array.isArray(normalized))
    ? { ...normalized }
    : normalized;
  if (typeof fileTools.sanitizeValidationArgsForSchema === 'function') {
    fileTools.sanitizeValidationArgsForSchema(toolName, schema, validationCopy);
  }
  fileTools.validateToolArguments(toolName, validationCopy);
  return args;
}

module.exports = { WORKFLOW_GRAPH_TOOLS, _executeToolInternal, executeToolSync, executeTool, validateManifestArguments };
