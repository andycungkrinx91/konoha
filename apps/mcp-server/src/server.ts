#!/usr/bin/env node
/**
 * Konoha MCP Server — Unified Cross-Client MCP Subsystem
 * Thin CommonJS composition root re-exporting modular sub-modules under src/mcp/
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

import { applyConfigEnv, dbFacade, runtimeState } from '@konoha/kernel';
import { requireHostSrcModule } from './host_loader.js';

// Seed process.env from ~/.konoha/config.json before any module captures a
// value at load time. Explicit environment variables still win.
applyConfigEnv();

const { getDb } = dbFacade;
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
} = runtimeState;

interface McpClientDetectionHost {
  detectActiveClient: () => string;
  detectActiveAgent: () => string;
  getActiveSessionId: () => string | null;
  getKonohaTmpRoot: () => string;
  getSessionKey: (...args: unknown[]) => string;
  getAndIncrementSessionTurn: (...args: unknown[]) => number;
  SESSION_TURNS: unknown;
  SESSION_TURN_LAST_ACCESS?: unknown;
  SESSION_IDLE_RESET_SECONDS: number;
}

interface McpSkillsHost {
  normalizeLegacySkillName: (...args: unknown[]) => string;
  contentHash: (...args: unknown[]) => string;
  autoMigrateProjectSkills: (...args: unknown[]) => unknown;
  logToolCall: (...args: unknown[]) => void;
  smartTruncate: (...args: unknown[]) => string;
  findSkill: (...args: unknown[]) => unknown;
  findSkillAsync?: (...args: unknown[]) => unknown;
  listSkills: (...args: unknown[]) => unknown;
  getSkill: (...args: unknown[]) => unknown;
  optimizeReport: (...args: unknown[]) => unknown;
  getAgentSkills: (...args: unknown[]) => unknown;
  levenshtein: (...args: unknown[]) => number;
  fuzzyResolveSkill: (...args: unknown[]) => unknown;
}

interface McpBuildSpecHost {
  BUILD_FRAMEWORKS: unknown;
  validateBuildInput: (...args: unknown[]) => unknown;
  resolveBuildSourceDir: (...args: unknown[]) => unknown;
  normalizeFrameworkName: (...args: unknown[]) => string;
  loadSkillContentForBuild: (...args: unknown[]) => unknown;
  inferDomainHints?: (description: string) => string[];
  buildDesignBrief: (...args: unknown[]) => unknown;
  frameworkSourceSignals: (...args: unknown[]) => unknown;
  buildFromSource: (...args: unknown[]) => unknown;
  buildFromText: (...args: unknown[]) => unknown;
}

interface McpWorkflowHost {
  WORKFLOW_PHASES: unknown;
  HITL_GATES: unknown;
  GATE1_CHOICES: unknown;
  GATE1_REFINE_LABEL: string;
  GATE2_CHOICES: unknown;
  VALIDATION_EVIDENCE_PATTERN: unknown;
  KonohaWorkflowState: unknown;
  KonohaCheckpointSaver: unknown;
  buildGate1Prompt: (...args: unknown[]) => string;
  buildGate2Prompt: (...args: unknown[]) => string;
  parseGateChoice: (choice: unknown, refinement?: unknown) => unknown;
  applyGate1Choice: (...args: unknown[]) => unknown;
  applyGate2Choice: (...args: unknown[]) => unknown;
  getResolvedTaskDir: (...args: unknown[]) => string;
  readFileSafe: (...args: unknown[]) => string | null;
  runAislopGate: (...args: unknown[]) => unknown;
  loadWorkflowStatus: (...args: unknown[]) => unknown;
  saveWorkflowStatus: (...args: unknown[]) => void;
  parseKonohaCommandInvocation: (...args: unknown[]) => unknown;
  routeByKeywordsWithPrompt: (...args: unknown[]) => unknown;
  dispatchParallelSlices: (...args: unknown[]) => unknown;
  dispatchParallelSlicesAsync: (...args: unknown[]) => unknown;
  runSannin: (...args: unknown[]) => unknown;
  runSanninAsync: (...args: unknown[]) => unknown;
  computeFlowHash: (...args: unknown[]) => string;
  compute_flow_hash: (...args: unknown[]) => string;
  workflowHash: (...args: unknown[]) => string;
  workflowDispatch: (...args: unknown[]) => unknown;
  workflowDispatchCompleted: (...args: unknown[]) => unknown;
  isPentestTask: (...args: unknown[]) => boolean;
  isCleanValidation: (...args: unknown[]) => boolean;
  workflowParseTasks: (...args: unknown[]) => unknown;
  workflowReviewApproved: (...args: unknown[]) => boolean;
  cleanupTransientScratchFiles: (...args: unknown[]) => unknown;
  classifyExecutionTrack: (...args: unknown[]) => unknown;
  detectParallelWorkstreams: (...args: unknown[]) => unknown;
  runMcpWorkflow: (...args: unknown[]) => string;
  buildKonohaGraph: (...args: unknown[]) => unknown;
  getWorkflowGraph: (...args: unknown[]) => unknown;
  runKonohaGraph: (...args: unknown[]) => unknown;
  sanninWorkflowInit: (...args: unknown[]) => unknown;
  sanninWorkflowNext: (...args: unknown[]) => unknown;
  sanninWorkflowReset: (...args: unknown[]) => unknown;
  sanninWorkflowStatus: (...args: unknown[]) => unknown;
}

interface McpWebSearchHost {
  runWebSearch: (...args: unknown[]) => unknown;
  queryStartpage: (...args: unknown[]) => unknown;
}

interface McpAiDetectorHost {
  runWebsiteAiDetector: (...args: unknown[]) => unknown;
}

interface McpDocsAiDetectorHost {
  runDocsAiDetector: (...args: unknown[]) => unknown;
}

interface McpMemoryReportingHost {
  getMainModel: (...args: unknown[]) => unknown;
  applyFileEdits: (...args: unknown[]) => unknown;
  autoloadSkillsFromPrompt: (...args: unknown[]) => unknown;
  truncateAtBoundary: (...args: unknown[]) => unknown;
  assessValidationEvidence: (...args: unknown[]) => unknown;
  reportFromAgent: (...args: unknown[]) => unknown;
  getProjectContext: (...args: unknown[]) => unknown;
  saveProjectContext: (...args: unknown[]) => unknown;
  queryProjectMemory: (...args: unknown[]) => unknown;
  runMcpAgent: (...args: unknown[]) => unknown;
}

interface ToolDispatchBoundary {
  validateManifestArguments(toolName: string, args: Record<string, unknown>): Record<string, unknown>;
  executeTool(toolName: string, args: Record<string, unknown>): Promise<string>;
  executeToolSync(toolName: string, args: Record<string, unknown>): string;
  _executeToolInternal(toolName: string, args: Record<string, unknown>, agent: string): string;
}

interface ProtocolBoundary {
  getServerVersion(): string;
  handleRequest(req: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  main(): Promise<void>;
  setInitialized(val: unknown): void;
}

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
} = requireHostSrcModule<McpClientDetectionHost>('mcp/client_detection');

const {
  normalizeLegacySkillName,
  contentHash,
  autoMigrateProjectSkills,
  logToolCall,
  smartTruncate,
  findSkill,
  findSkillAsync,
  listSkills,
  getSkill,
  optimizeReport,
  getAgentSkills,
  levenshtein,
  fuzzyResolveSkill
} = requireHostSrcModule<McpSkillsHost>('mcp/skills');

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
} = requireHostSrcModule<McpBuildSpecHost>('mcp/build_spec');

const workflowModule = requireHostSrcModule<McpWorkflowHost>('mcp/workflow');
const { getResolvedTaskDir } = workflowModule;
const { runWebSearch, queryStartpage } = requireHostSrcModule<McpWebSearchHost>('mcp/web_search');
const { runWebsiteAiDetector } = requireHostSrcModule<McpAiDetectorHost>('mcp/ai_detector');
const { runDocsAiDetector } = requireHostSrcModule<McpDocsAiDetectorHost>('mcp/docs_ai_detector');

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
} = requireHostSrcModule<McpMemoryReportingHost>('mcp/memory_reporting');

const {
  validateManifestArguments,
  executeTool,
  executeToolSync
} = requireHostSrcModule<ToolDispatchBoundary>('mcp/tool_dispatch');

const {
  getServerVersion,
  handleRequest,
  main,
  setInitialized
} = requireHostSrcModule<ProtocolBoundary>('mcp/protocol');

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

const serverExports = {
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
  findSkillAsync,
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
  get DB_PATH() { return dbFacade.DB_PATH; },
  set DB_PATH(val: string) { dbFacade.DB_PATH = val; },
  get WORKSPACE_ROOT() { return getWorkspaceRoot(); },
  set WORKSPACE_ROOT(val: string | null) { setWorkspaceRoot(val); },
  get ACTIVE_CLIENT() { return getActiveClient(); },
  set ACTIVE_CLIENT(val: string | null) { setActiveClient(val); },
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

export = serverExports;
