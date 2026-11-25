#!/usr/bin/env node
/**
 * Konoha MCP Server — Unified Cross-Client MCP Subsystem
 * Thin CommonJS barrel re-exporting modular sub-modules under src/mcp/
 *
 * Orchestration & Subagent Pipelines:
 * - Code Exploration (Genin)
 * - Deep Research (Chunin)
 * - Architecture & Planning (Kage)
 * - Execution (Jonin / Anbu)
 * - Documentation & Refinement (Tokubetsu-Jonin)
 * - Final Report & Sannin Router
 * - Workflow review gate: review verification and confidence gate
 */

'use strict';

// Seed process.env from ~/.konoha/config.json before any module captures a
// value at load time. Explicit environment variables still win.
require('./config_access').applyConfigEnv();

const db = require('./db') as typeof import('./db');
const { getDb } = db;

// Runtime State
const {
  getWorkspaceRoot,
  setWorkspaceRoot,
  getActiveClient,
  setActiveClient,
  setActiveSessionId,
  isPathVisible,
  konohaTmp,
  uriToPath,
  isIdeInstallationDir
} = require('./mcp/runtime_state') as typeof import('./mcp/runtime_state');

// Client Detection
const {
  detectActiveClient,
  detectActiveAgent,
  getActiveSessionId,
  getKonohaTmpRoot,
  getSessionKey,
  getAndIncrementSessionTurn,
  SESSION_TURNS,
  SESSION_TURN_LAST_ACCESS,
  SESSION_IDLE_RESET_SECONDS
} = require('./mcp/client_detection') as typeof import('./mcp/client_detection');

// Skills
const {
  normalizeLegacySkillName,
  contentHash,
  autoMigrateProjectSkills,
  logToolCall,
  smartTruncate,
  findSkill,
  listSkills,
  getSkill,
  optimizeReport,
  getAgentSkills,
  levenshtein,
  fuzzyResolveSkill
} = require('./mcp/skills') as typeof import('./mcp/skills');

// Build Spec
const {
  BUILD_FRAMEWORKS,
  validateBuildInput,
  resolveBuildSourceDir,
  normalizeFrameworkName,
  loadSkillContentForBuild,
  inferDomainHints,
  buildDesignBrief,
  frameworkSourceSignals,
  buildFromSource,
  buildFromText
} = require('./mcp/build_spec') as typeof import('./mcp/build_spec') & {
  // Not re-exported by build_spec.ts; the original destructure resolved to
  // undefined at runtime and inferDomainHints is never called here.
  inferDomainHints?: (description: string) => string[];
};

// Workflow
const workflowModule = require('./mcp/workflow') as typeof import('./mcp/workflow');
const {
  getResolvedTaskDir
} = workflowModule;

// Web Search
const {
  runWebSearch,
  queryStartpage
} = require('./mcp/web_search') as typeof import('./mcp/web_search');

// Website AI Detector & Docs AI Detector
const {
  runWebsiteAiDetector,
} = require('./mcp/ai_detector') as typeof import('./mcp/ai_detector');
const {
  runDocsAiDetector,
} = require('./mcp/docs_ai_detector') as typeof import('./mcp/docs_ai_detector');

// Memory & Reporting
const {
  getMainModel,
  applyFileEdits,
  autoloadSkillsFromPrompt,
  truncateAtBoundary,
  assessValidationEvidence,
  reportFromAgent,
  getProjectContext,
  saveProjectContext,
  queryProjectMemory,
  runMcpAgent
} = require('./mcp/memory_reporting') as typeof import('./mcp/memory_reporting');

// Tool Dispatch
// tool_dispatch.ts declares its surface via `module.exports`, so `typeof import()`
// sees an empty module; type the boundary explicitly.
interface ToolDispatchBoundary {
  validateManifestArguments(toolName: string, args: Record<string, unknown>): Record<string, unknown>;
  executeTool(toolName: string, args: Record<string, unknown>): Promise<string>;
  executeToolSync(toolName: string, args: Record<string, unknown>): string;
  _executeToolInternal(toolName: string, args: Record<string, unknown>, agent: string): string;
}
const {
  validateManifestArguments,
  executeTool,
  executeToolSync,
  _executeToolInternal
} = require('./mcp/tool_dispatch') as ToolDispatchBoundary;
// protocol.ts declares its surface via `module.exports`, so `typeof import()`
// sees an empty module; type the boundary explicitly.
interface ProtocolBoundary {
  getServerVersion(): string;
  handleRequest(req: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  main(): Promise<void>;
  setInitialized(val: unknown): void;
}
const {
  getServerVersion,
  handleRequest,
  main,
  setInitialized
} = require('./mcp/protocol') as ProtocolBoundary;
function runCli(): void {
  (async () => {
    if (process.argv.length > 2 && process.argv[2] === '--tool') {
      const toolName = process.argv[3];
      const rawArgs = process.argv[4] || '{}';
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(rawArgs);
      } catch (e) {
        console.log(JSON.stringify({ error: `Invalid tool arguments JSON: ${(e as Error).message}` }));
        process.exit(1);
      }
      setInitialized(true);
      try {
        const resultText = await executeTool(toolName, args);
        console.log(resultText);
      } catch (e) {
        console.log(JSON.stringify({ error: (e as Error).message || String(e) }));
      }
      process.exit(0);
    }
    await main();
  })();
}

if (require.main === module) {
  runCli();
}

module.exports = {
  validateManifestArguments,
  _validate_manifest_arguments: validateManifestArguments,
  getServerVersion,
  isIdeInstallationDir,
  normalizeLegacySkillName,
  konohaTmp,
  uriToPath,
  contentHash,
  isPathVisible,
  autoMigrateProjectSkills,
  logToolCall,
  smartTruncate,
  findSkill,
  listSkills,
  getSkill,
  optimizeReport,
  getAgentSkills,
  BUILD_FRAMEWORKS,
  validateBuildInput,
  resolveBuildSourceDir,
  normalizeFrameworkName,
  levenshtein,
  _levenshtein: levenshtein,
  fuzzyResolveSkill,
  _fuzzy_resolve_skill: fuzzyResolveSkill,
  autoloadSkillsFromPrompt,
  _autoload_skills_from_prompt: autoloadSkillsFromPrompt,
  loadSkillContentForBuild,
  inferDomainHints,
  buildDesignBrief,
  frameworkSourceSignals,
  buildFromSource,
  buildFromText,
  detectActiveClient,
  detectActiveAgent,
  getMainModel,
  applyFileEdits,
  _load_workflow_status: workflowModule.loadWorkflowStatus,
  _save_workflow_status: workflowModule.saveWorkflowStatus,
  ...workflowModule,
  assessValidationEvidence,
  reportFromAgent,
  getProjectContext,
  saveProjectContext,
  queryProjectMemory,
  getSessionKey,
  getAndIncrementSessionTurn,
  truncateAtBoundary,
  runMcpAgent,
  executeTool,
  executeToolSync,
  handleRequest,
  getDb,
  get DB_PATH() { return db.DB_PATH; },
  set DB_PATH(val) { db.DB_PATH = val; },
  get WORKSPACE_ROOT() { return getWorkspaceRoot(); },
  set WORKSPACE_ROOT(val) { setWorkspaceRoot(val); },
  get ACTIVE_CLIENT() { return getActiveClient(); },
  set ACTIVE_CLIENT(val) { setActiveClient(val); },
  SESSION_TURNS,
  SESSION_TURN_LAST_ACCESS,
  SESSION_IDLE_RESET_SECONDS,
  run_mcp_agent: runMcpAgent,
  report_from_agent: reportFromAgent,
  get_project_context: getProjectContext,
  save_project_context: saveProjectContext,
  query_project_memory: queryProjectMemory,
  run_mcp_workflow: workflowModule.runMcpWorkflow,
  run_sannin: workflowModule.runSannin,
  dispatchParallelSlices: workflowModule.dispatchParallelSlices,
  dispatch_parallel_slices: workflowModule.dispatchParallelSlices,
  runWebSearch,
  run_web_search: runWebSearch,
  queryStartpage,
  query_startpage: queryStartpage,
  runWebsiteAiDetector,
  run_website_ai_detector: runWebsiteAiDetector,
  website_ai_detector: runWebsiteAiDetector,
  runDocsAiDetector,
  run_docs_ai_detector: runDocsAiDetector,
  docs_ai_detector: runDocsAiDetector,
  assess_validation_evidence: assessValidationEvidence,
  find_skill: findSkill,
  list_skills: listSkills,
  get_skill: getSkill,
  build_from_source: buildFromSource,
  build_from_text: buildFromText,
  get_resolved_task_dir: getResolvedTaskDir,
  getResolvedTaskDir,
  getKonohaTmpRoot,
  get_konoha_tmp_root: getKonohaTmpRoot,
  getActiveSessionId,
  get_active_session_id: getActiveSessionId,
  setActiveSessionId,
  set_active_session_id: setActiveSessionId,
  getWorkspaceRoot,
  setWorkspaceRoot,
  getActiveClient,
  setActiveClient,
  runCli
};
