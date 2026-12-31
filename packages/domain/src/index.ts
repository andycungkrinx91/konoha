import * as canonicalSkills from './canonical_skills.js';
/**
 * @konoha/domain — ADR-0001 domain bounded-context descriptors, loaders, and extracted contexts.
 *
 * Layer: domain — allowed dependencies: contracts, primitives, kernel.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { resolveDomainRepoRoot } from './repo_root.js';
import * as queueInbox from './queue/inbox.js';
import * as queueWorker from './queue/worker.js';
import * as codeIntelAstInspectors from './code_intel/ast_inspectors.js';
import * as codeIntelAutoIndex from './code_intel/auto_index.js';
import * as codeIntelCapabilities from './code_intel/capabilities.js';
import * as codeIntelChunker from './code_intel/chunker.js';
import * as codeIntelConfig from './code_intel/config.js';
import * as codeIntelDdl from './code_intel/ddl.js';
import * as codeIntelGeninRetrieval from './code_intel/genin_retrieval.js';
import * as codeIntelGraphResolver from './code_intel/graph_resolver.js';
import * as codeIntelImpact from './code_intel/impact.js';
import codeIntelIndexer = require('./code_intel/indexer.js');
import * as codeIntelLexerFallback from './code_intel/lexer_fallback.js';
import * as codeIntelLspClient from './code_intel/lsp_client.js';
import * as codeIntelLspManager from './code_intel/lsp_manager.js';
import * as codeIntelParser from './code_intel/parser.js';
import * as codeIntelParserWasm from './code_intel/parser_wasm.js';
import * as codeIntelProvenance from './code_intel/provenance.js';
import * as codeIntelQuery from './code_intel/query.js';
import * as codeIntelRelated from './code_intel/related.js';
import * as codeIntelSearchSetup from './code_intel/search_setup.js';
import codeIntelStore = require('./code_intel/store.js');
import * as codeIntelTools from './code_intel/tools.js';
import * as codeIntelVectorCache from './code_intel/vector_cache.js';
import * as codeIntelWalker from './code_intel/walker.js';
import * as fileToolsCommon from './file_tools/common.js';
import * as fileToolsInfo from './file_tools/file_info.js';
import * as fileToolsFindFilesClean from './file_tools/find_files_clean.js';
import * as fileToolsStructure from './file_tools/get_file_structure.js';
import * as fileToolsReadHead from './file_tools/read_file_head.js';
import * as fileToolsReadRange from './file_tools/read_file_range.js';
import * as fileToolsGrep from './file_tools/token_efficient_grep.js';
import * as cveDomain from './cve/index.js';
import * as workflowAkatsukiBlue from './workflow/akatsuki/blue_workflows.js';
import * as workflowAkatsukiConfig from './workflow/akatsuki/config.js';
import * as workflowAkatsukiErrorSuppressionAudit from './workflow/akatsuki/error_suppression_audit.js';
import * as workflowAkatsukiInit from './workflow/akatsuki/init.js';
import * as workflowAkatsukiLabAudit from './workflow/akatsuki/lab_audit.js';
import * as workflowAkatsukiLabDb from './workflow/akatsuki/lab_db.js';
import * as workflowAkatsukiLab from './workflow/akatsuki/lab.js';
import * as workflowAkatsukiRecon from './workflow/akatsuki/recon.js';
import * as workflowAkatsukiPostForensicGate from './workflow/akatsuki/post_forensic_gate.js';
import * as workflowAkatsukiReport from './workflow/akatsuki/report.js';
import * as workflowAkatsukiReviewGate from './workflow/akatsuki/review_gate.js';
import * as workflowAkatsukiToolProfiles from './workflow/akatsuki/tool_profiles.js';
import * as workflowAkatsukiToolRegistry from './workflow/akatsuki/tool_registry.js';
import * as workflowAkatsukiWorkflows from './workflow/akatsuki/workflows.js';
import workflowChuninKnowledge = require('./workflow/chunin-intel/chunin_knowledge.js');
import * as workflowChuninFramerRea from './workflow/chunin-intel/framer_marketplace_rea.js';
import * as workflowJoninAiDetector from './workflow/jonin-builder/ai_detector.js';
import * as workflowJoninLiveBrowserMonitor from './workflow/jonin-builder/live_browser_monitor.js';
import * as workflowJoninLiveBrowserPlaywright from './workflow/jonin-builder/live_browser_playwright.js';
import workflowJoninProjectSkillGenerator = require('./workflow/jonin-builder/project_skill_generator.js');
import * as workflowKageAdvisorMonitor from './workflow/kage-reviewer/advisor_monitor.js';
import * as workflowKageAdvisorSteering from './workflow/kage-reviewer/advisor_steering.js';
import * as workflowKageDocsAiConstants from './workflow/kage-reviewer/docs_ai_constants.js';
import * as workflowKageDocsAiDetector from './workflow/kage-reviewer/docs_ai_detector.js';
import * as workflowKageDocsAiExtractors from './workflow/kage-reviewer/docs_ai_extractors.js';
import * as workflowKageDocsAiHeuristics from './workflow/kage-reviewer/docs_ai_heuristics.js';
import * as workflowKageSdlcContractStore from './workflow/kage-reviewer/sdlc_contract_store.js';
import * as workflowKageSdlcManager from './workflow/kage-reviewer/sdlc_manager.js';
import * as workflowKageSdlcReadiness from './workflow/kage-reviewer/sdlc_readiness.js';
import * as workflowKageSkillGuardian from './workflow/kage-reviewer/skill_guardian.js';
import * as workflowKageStructuredJudgment from './workflow/kage-reviewer/structured_judgment.js';
import * as workflowQaCodify from './workflow/qa-automation/qa_codify.js';
import * as workflowQaRetention from './workflow/qa-automation/qa_retention.js';
import * as workflowQaRunner from './workflow/qa-automation/qa_runner.js';
import * as workflowQaTools from './workflow/qa-automation/qa_tools.js';
import * as workflowSanninActiveSessions from './workflow/sannin-orchestrator/active_sessions.js';
import * as workflowSanninReminder from './workflow/sannin-orchestrator/workflow_reminder.js';
import * as workflowDocChromiumUtils from './workflow/tokubetsu-scribe/chromium_utils.js';
import * as workflowDocDesignTokens from './workflow/tokubetsu-scribe/design_tokens.js';
import * as workflowDocAnimation from './workflow/tokubetsu-scribe/doc_engine_animation.js';
import * as workflowDocDiagramExport from './workflow/tokubetsu-scribe/doc_engine_diagram_export.js';
import * as workflowDocDiagram from './workflow/tokubetsu-scribe/doc_engine_diagram.js';
import * as workflowDocDocxPdf from './workflow/tokubetsu-scribe/doc_engine_docx_pdf.js';
import * as workflowDocDocx from './workflow/tokubetsu-scribe/doc_engine_docx.js';
import * as workflowDocMermaid from './workflow/tokubetsu-scribe/doc_engine_mermaid.js';
import * as workflowDocPdf from './workflow/tokubetsu-scribe/doc_engine_pdf.js';
import * as workflowDocPresentation from './workflow/tokubetsu-scribe/doc_engine_presentation.js';
import * as workflowDocSpreadsheet from './workflow/tokubetsu-scribe/doc_engine_spreadsheet.js';
import * as workflowOoxmlPptx from './workflow/tokubetsu-scribe/ooxml_pptx.js';
import * as workflowOoxmlXlsx from './workflow/tokubetsu-scribe/ooxml_xlsx.js';
import * as workflowOoxmlZip from './workflow/tokubetsu-scribe/ooxml_zip.js';
import * as workflowDocCoverDocx from './workflow/tokubetsu-scribe/document_cover_docx.js';
import * as workflowDocCoverSvg from './workflow/tokubetsu-scribe/document_cover_svg.js';
import * as workflowDocCover from './workflow/tokubetsu-scribe/document_cover.js';
import * as workflowDocEngineCommon from './workflow/tokubetsu-scribe/document_engine_common.js';
import * as workflowDocEngine from './workflow/tokubetsu-scribe/document_engine.js';

export type { EnqueuePromptInput, PromptQueueRecord } from './queue/inbox.js';
export type { SyntaxNodeLike, SyntaxTreeLike, AstRef, AstParseResult } from './code_intel/ast_inspectors.js';
export type { AdditiveColumnSpec } from './code_intel/ddl.js';
export type { LangCapOptions, LangCapability } from './code_intel/capabilities.js';
export type { ImpactNode } from './code_intel/impact.js';
export type {
  FallbackToken,
  PositionedToken,
  FallbackSymbol,
  FallbackRef,
  FallbackImportEdge,
  FallbackParseResult
} from './code_intel/lexer_fallback.js';
export type {
  LspPosition,
  LspRange,
  LspLocationLike,
  NormalizedLocation,
  LspTaggedError,
  LspPendingEntry,
  LspClientOptions,
  LspRequestOptions,
  IncomingCallItem
} from './code_intel/lsp_client.js';
export type {
  LspCommandSpecInput,
  LspManagerOptions,
  AcquireClientOptions,
  ServerSpecSuccess,
  ServerSpecFailure,
  ServerSpecResult,
  AcquireClientResult,
  AnchorSymbolLike,
  LspPoolEntry
} from './code_intel/lsp_manager.js';
export type { ContentKind } from './code_intel/parser.js';
export type { LexerOrUnsupportedParseResult } from './code_intel/parser_wasm.js';
export type { SearchSetupOptions, SearchEarlyReturn, PreparedSearchSetup } from './code_intel/search_setup.js';
export type { CodeIntelToolArgs } from './code_intel/tools.js';
export type {
  VectorSlabMeta,
  VectorSlab,
  ScoredCandidate,
  VectorCacheStatementLike,
  VectorCacheConnLike,
  ExcludeSetLike,
  VectorSearchOptions
} from './code_intel/vector_cache.js';
export type { WalkOptions, WalkedFileEntry, WalkSkippedEntry, WalkResult } from './code_intel/walker.js';
export type { TodoItemLike } from './workflow/kage-reviewer/advisor_steering.js';
export type { SdlcTaskRecord, TaskScope, TaskDataInput, ProjectSdlcConfig } from './workflow/kage-reviewer/sdlc_manager.js';
export type {
  JudgmentUsage,
  RouteCandidateInput,
  JudgeRouteInput,
  JudgeRouteResult,
  TodoEntryInput,
  JudgeDriftInput,
  JudgeDriftResult
} from './workflow/kage-reviewer/structured_judgment.js';
export type { GuardianPatternRule, GuardianFinding, GuardianScanResult } from './workflow/kage-reviewer/skill_guardian.js';
export type { SignalCollection, DetectorFinding, DetectionResult, DetectionError } from './workflow/jonin-builder/ai_detector.js';
export type {
  GradientTheme,
  SelectedGradientTheme,
  DocumentFontTokens,
  DocumentMarginsMm,
  DocumentMarginsTwips,
  DocumentHeadingScale,
  DocumentDesignTokens,
  ResolveDocumentDesignTokensOptions
} from './workflow/tokubetsu-scribe/design_tokens.js';

export {
  resolveDomainRepoRoot,
  queueInbox,
  queueWorker,
  codeIntelAstInspectors,
  codeIntelAutoIndex,
  codeIntelCapabilities,
  codeIntelChunker,
  codeIntelConfig,
  codeIntelDdl,
  codeIntelGeninRetrieval,
  codeIntelGraphResolver,
  codeIntelImpact,
  codeIntelIndexer,
  codeIntelLexerFallback,
  codeIntelLspClient,
  codeIntelLspManager,
  codeIntelParser,
  codeIntelParserWasm,
  codeIntelProvenance,
  codeIntelQuery,
  codeIntelRelated,
  codeIntelSearchSetup,
  codeIntelStore,
  codeIntelTools,
  codeIntelVectorCache,
  codeIntelWalker,
  fileToolsCommon,
  fileToolsInfo,
  fileToolsFindFilesClean,
  fileToolsStructure,
  fileToolsReadHead,
  fileToolsReadRange,
  fileToolsGrep,
  cveDomain,
  workflowAkatsukiBlue,
  workflowAkatsukiConfig,
  workflowAkatsukiErrorSuppressionAudit,
  workflowAkatsukiInit,
  workflowAkatsukiLabAudit,
  workflowAkatsukiLabDb,
  workflowAkatsukiLab,
  workflowAkatsukiRecon,
  workflowAkatsukiPostForensicGate,
  workflowAkatsukiReport,
  workflowAkatsukiReviewGate,
  workflowAkatsukiToolProfiles,
  workflowAkatsukiToolRegistry,
  workflowAkatsukiWorkflows,
  workflowChuninKnowledge,
  workflowChuninFramerRea,
  workflowJoninAiDetector,
  workflowJoninLiveBrowserMonitor,
  workflowJoninLiveBrowserPlaywright,
  workflowJoninProjectSkillGenerator,
  workflowKageAdvisorMonitor,
  workflowKageAdvisorSteering,
  workflowKageDocsAiConstants,
  workflowKageDocsAiDetector,
  workflowKageDocsAiExtractors,
  workflowKageDocsAiHeuristics,
  workflowKageSdlcContractStore,
  workflowKageSdlcManager,
  workflowKageSdlcReadiness,
  workflowKageSkillGuardian,
  workflowKageStructuredJudgment,
  workflowQaCodify,
  workflowQaRetention,
  workflowQaRunner,
  workflowQaTools,
  workflowSanninActiveSessions,
  workflowSanninReminder,
  workflowDocChromiumUtils,
  workflowDocDesignTokens,
  workflowDocAnimation,
  workflowDocDiagramExport,
  workflowDocDiagram,
  workflowDocDocxPdf,
  workflowDocDocx,
  workflowDocMermaid,
  workflowDocPdf,
  workflowDocPresentation,
  workflowDocSpreadsheet,
  workflowOoxmlPptx,
  workflowOoxmlXlsx,
  workflowOoxmlZip,
  workflowDocCoverDocx,
  workflowDocCoverSvg,
  workflowDocCover,
  workflowDocEngineCommon,
  workflowDocEngine
};

export * from './domain_modules.js';
export * as cve from './cve/index.js';

export const DOMAIN_LAYER = 'domain' as const;
export const DOMAIN_ALLOWED_LAYER_DEPS = ['contracts', 'primitives', 'kernel'] as const;

export type DomainContextId = 'agents' | 'skills' | 'code_intel' | 'workflow' | 'queue';

export interface DomainContextDescriptor {
  readonly id: DomainContextId;
  readonly layer: typeof DOMAIN_LAYER;
  readonly entryPath: string;
  readonly backingModules: readonly string[];
  readonly summary: string;
}

export interface AgentsDomainFacade {
  readonly SUPPORTED_CLIENTS: readonly string[];
  loadAgents(options?: Record<string, unknown>): unknown[];
  saveAgents(agents: unknown[], options?: Record<string, unknown>): void;
  findAgent(name: string, options?: Record<string, unknown>): unknown;
  getOfficialAgentNames(): readonly string[];
  validateWorkflowDispatch(options: Record<string, unknown>): { ok: boolean; task?: string; reason?: string; error?: string };
  runCanonicalWorkflow(prompt: unknown, options?: Record<string, unknown>): unknown;
  dispatchWorkflow(taskDir: unknown, options?: Record<string, unknown>): unknown;
}

export interface SkillsDomainFacade {
  listInstalledSkills(options?: Record<string, unknown>): unknown[];
  searchRegistry(query: string): Promise<unknown[]>;
  autoMigrateProjectSkills(projectRoot?: string | null): { migrated: number; skills?: string[]; dirs: string[] };
  scanSkillDirectory(dirPath: string): unknown;
  installSkillWithGuardian(sourceDir: string, targetDir: string, options?: Record<string, unknown>): unknown;
  readonly GUARDIAN_THRESHOLD: number;
}

export interface CodeIntelDomainFacade {
  indexRepository(options?: Record<string, unknown>): Record<string, unknown>;
  indexRepositoryAsync(options?: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export interface WorkflowDomainFacade {
  readonly WORKFLOW_PHASES: readonly string[];
  readonly HITL_GATES: Readonly<Record<string, unknown>>;
  getResolvedTaskDir(taskDir?: string | null, projectPath?: string | null, sessionId?: string | null, client?: string | null): string;
  runSannin(prompt: unknown, taskDir?: unknown, projectPath?: unknown, sessionId?: unknown, options?: Record<string, unknown>): unknown;
  runMcpWorkflow(taskDir?: unknown, options?: Record<string, unknown>): string;
  sanninWorkflowInit(taskDir: string, options?: Record<string, unknown>): Promise<unknown>;
  sanninWorkflowNext(taskDir: string, options?: Record<string, unknown>): Promise<unknown>;
  sanninWorkflowStatus(taskDir: string): unknown;
  sanninWorkflowReset(taskDir: string): unknown;
}

export interface QueueDomainFacade {
  startWorker(options?: { intervalMs?: number; unref?: boolean }): void;
  stopWorker(): void;
  isWorkerRunning(): boolean;
  pollAndExecute(): Promise<void>;
  isOperationalCommand(prompt: unknown): boolean;
  readonly DANGEROUS_PATTERNS: readonly string[];
}

export interface DomainContextMap {
  agents: AgentsDomainFacade;
  skills: SkillsDomainFacade;
  code_intel: CodeIntelDomainFacade;
  workflow: WorkflowDomainFacade;
  queue: QueueDomainFacade;
}

export const DOMAIN_CONTEXTS: Readonly<Record<DomainContextId, DomainContextDescriptor>> = Object.freeze({
  agents: {
    id: 'agents',
    layer: DOMAIN_LAYER,
    entryPath: 'dist/src/agent_manager.js',
    backingModules: [
      'dist/src/agent_manager.js',
      'dist/src/agent_storage.js',
      'dist/src/agent_deployer.js',
      'dist/src/agent_crud.js',
      'dist/src/agent_contract.js',
      'packages/domain/dist/agent_file_safety.js'
    ],
    summary: 'Agent lifecycle, canonical roster definitions, client deployment, and dispatch validation.'
  },
  skills: {
    id: 'skills',
    layer: DOMAIN_LAYER,
    entryPath: 'dist/src/skill_manager.js',
    backingModules: [
      'dist/src/skill_manager.js',
      'dist/src/mcp/skills.js',
      'dist/src/mcp/skills_common.js',
      'dist/src/mcp/skills_search.js',
      'dist/src/mcp/skills_retrieval.js'
    ],
    summary: 'Skill registry management, guardian checks, FTS5 migration, and keyword/semantic retrieval.'
  },
  code_intel: {
    id: 'code_intel',
    layer: DOMAIN_LAYER,
    entryPath: 'dist/src/code_intel/indexer.js',
    backingModules: [
      'dist/src/code_intel/indexer.js',
      'dist/src/code_intel/parser.js',
      'dist/src/code_intel/impact.js',
      'dist/src/code_intel/genin_retrieval.js',
      'dist/src/code_intel/capabilities.js'
    ],
    summary: 'AST/WASM indexing, symbol lookup, reverse impact traversal, and hybrid code retrieval.'
  },
  workflow: {
    id: 'workflow',
    layer: DOMAIN_LAYER,
    entryPath: 'dist/src/mcp/workflow.js',
    backingModules: [
      'dist/src/mcp/workflow.js',
      'dist/src/workflow/kage-reviewer/sdlc_manager.js',
      'dist/src/workflow/sannin-orchestrator/workflow_reminder.js',
      'dist/src/workflow/yamanaka/state_annotation.js'
    ],
    summary: 'LangGraph orchestration, HITL gate transitions, SDLC task tracking, and Kage verification.'
  },
  queue: {
    id: 'queue',
    layer: DOMAIN_LAYER,
    entryPath: 'dist/src/queue/worker.js',
    backingModules: ['dist/src/queue/worker.js', 'dist/src/queue/inbox.js'],
    summary: 'Inbound prompt inbox synchronization and background queue worker execution.'
  }
});

export function listDomainContexts(): readonly DomainContextDescriptor[] {
  return Object.values(DOMAIN_CONTEXTS);
}

export function getDomainContextDescriptor(contextId: DomainContextId): DomainContextDescriptor {
  const descriptor = DOMAIN_CONTEXTS[contextId];
  if (!descriptor) {
    throw new Error(`Unknown domain bounded context: ${String(contextId)}`);
  }
  return descriptor;
}

export function resolveDomainEntrypoint(contextId: DomainContextId, repoRoot?: string): string {
  const descriptor = getDomainContextDescriptor(contextId);
  const root = repoRoot ? path.resolve(repoRoot) : resolveDomainRepoRoot();
  const target = path.join(root, descriptor.entryPath);
  if (!fs.existsSync(target)) {
    throw new Error(`Domain context "${contextId}" entry not found at ${target}`);
  }
  return target;
}

const DIRECT_DOMAIN_MODULES: { [K in DomainContextId]?: DomainContextMap[K] } = {
  code_intel: codeIntelIndexer,
  queue: queueWorker
};

export function loadDomainContext<K extends DomainContextId>(contextId: K, repoRoot?: string): DomainContextMap[K] {
  if (!repoRoot) {
    const direct = DIRECT_DOMAIN_MODULES[contextId];
    if (direct) return direct;
  }
  const resolvedPath = resolveDomainEntrypoint(contextId, repoRoot);
  return require(resolvedPath) as DomainContextMap[K];
}

export function loadAgentsDomain(repoRoot?: string): AgentsDomainFacade {
  return loadDomainContext('agents', repoRoot);
}

export function loadSkillsDomain(repoRoot?: string): SkillsDomainFacade {
  return loadDomainContext('skills', repoRoot);
}

export function loadCodeIntelDomain(repoRoot?: string): CodeIntelDomainFacade {
  return loadDomainContext('code_intel', repoRoot);
}

export function loadWorkflowDomain(repoRoot?: string): WorkflowDomainFacade {
  return loadDomainContext('workflow', repoRoot);
}

export function loadQueueDomain(repoRoot?: string): QueueDomainFacade {
  return loadDomainContext('queue', repoRoot);
}

export const {
  CANONICAL_SKILL_NAMES,
  KNOWN_EMBEDDED_REFERENCE_SKILLS,
  getEmbeddedReferenceSkills,
  isEmbeddedReference,
  pruneObsoleteStandaloneSkills,
  isCanonicalSkill
} = canonicalSkills;

// Flat re-exports for host modules migrated off src/* re-export shims.
export { getAgentStats, computeStats, normalizeAgentName, pruneAgentStats } from './agent_stats.js';
export { getGlobalHarnessSkillTargets, resolveCanonicalTemplatesRoot, collectCanonicalSkillFiles, syncSingleManagedResource, syncAllGlobalClientSkills } from './global_skill_sync.js';
export { KonohaCheckpointSaver } from './langgraph_checkpointer.js';
export { VALID_DOMAINS, VALID_VERIFICATION_STATUSES, VALID_LIFECYCLE_STATUSES, assertDurableKnowledgeSafe, formatKnowledgeRecord, remember, rememberAsync, saveKnowledge, recall, recallAsync, backfillMemoryEmbeddings, listKnowledge, deleteKnowledge, correctMemory, supersedeMemory, withdrawMemory, verifyMemory, restoreMemoryFromAudit, getMemoryHistory, linkMemories, extractDeterministicRelations, traverseKnowledgeGraph, explainRelation, runMemoryMaintenance, revertMaintenanceRun } from './memory_brain.js';
export { exportMemoryBrain, importMemoryBrain, rebuildMemoryIndex, benchmarkRetrieval } from './memory_brain_export.js';
export { MemoryProviderAdapter, NativeSqliteMemoryProvider, GBrainMemoryAdapter, getMemoryProvider } from './memory_provider_adapter.js';
export { seedAgents, extractTagsFromFrontmatter, extractTagsFromFilename, shieldPromptInjection, optimizeContent, printSummary, hasSkillFiles, autoDetectSkills, parseCliArgs, normalizeLegacySkillNames, verifyRequiredSkills, resolveCandidateSkillRoots, parseCyberSkillFrontmatter, isSafeExternalSkillFile, classifySkillSourceProvenance } from './migrate_helpers.js';
export { saveMemory, memoryContentExists, appendSessionFilter, queryMemories, listMemories, deleteMemory, pruneProjectMemories, pruneMemories, countMemories, pruneSessionMemories, recordFlowSkill, getFlowSkills } from './persona_memory_items.js';
export { SOUL_SCHEMA_VERSION, SOUL_MIGRATION_ID, SOUL_RENDER_MAX_WORDS, UNIVERSAL_ADHD_STANDARD, UNIVERSAL_STE100_STANDARD, orderForZeroLostInTheMiddle, formatMemoriesForPrompt, formatProjectContextForPrompt, resolveSoulPath, parseSoulMarkdown, formatSoulBehavior, getSoul } from './persona_memory_soul.js';
export { SKILL_AUTHORIZATION_DENIED, LAB_DB_ISOLATION_VIOLATION, RED_SKILLS, RED_SKILL_ROOTS, RED_MODE_AGENTS, RED_SKILL_PREFIXES, RED_SKILL_TAGS, classifySkill, authorizeSkillAccess, authorizationDeniedResult, lookupSkillTags, findUnauthorizedSkill, getMainDbPath, getLabDbDir, isLabDbPath, assertLabDbPath } from './skill_authorization.js';
export { SCOPE, NAME_PREFIX, readSkillPackage, resolveSkillPackages, getSkillPackageDirs } from './skill_package_resolver.js';
export { backupOnce, resolveSoulSource, syncSoulAcrossClients } from './soul_sync.js';
export { resolveKonohaHomeDir, resolveActiveSessionsPath, normalizeSessionProjectPath, normalizeSessionClient, upsertActiveWorkflowSession, resolveLatestActiveTaskDir, syncActiveSessionFromWorkflowStatus } from './workflow/sannin-orchestrator/active_sessions.js';

// Type aliases for host modules migrated off src/* re-export shims.
export type { AgentStatBucket, AgentStatsResult, PruneAgentStatsResult } from './agent_stats.js';
export type { PruneSkillsResult } from './canonical_skills.js';
export type { GlobalHarnessSkillTarget, CanonicalSkillFileItem, SyncGlobalSkillsOptions, SyncResourceResult, GlobalSkillSyncStats } from './global_skill_sync.js';
export type { PutCheckpointSyncInput, PutCheckpointSyncResult, SyncCheckpointResult } from './langgraph_checkpointer.js';
export type { RememberOptions, RecallOptions, KnowledgeRecord, SemanticRecallPayload } from './memory_brain.js';
export type { ExportMemoryRecord, ExportRelationRecord, ImportBundle, BenchmarkCase } from './memory_brain_export.js';
export type { GBrainAdapterOptions, MemoryProviderFactoryOptions } from './memory_provider_adapter.js';
export type { MigrateDbStatement, MigrateDbConnection, AgentSeedRecord, ParsedMigrationCliArgs, LegacyNormalizationResult, SkillSourceProvenance } from './migrate_helpers.js';
export type { SessionFilterOptions, PruneOptions } from './persona_memory_items.js';
export type { SoulMemoryItem, SoulProjectProfile, SoulArchetype, SoulTenet, ParsedSoul, GetSoulOptions } from './persona_memory_soul.js';
export type { SkillClassification, AuthorizeSkillParams, AuthorizeSkillResult, AuthorizationDeniedPayload, SkillQueryConnLike } from './skill_authorization.js';
export type { SkillPackageInfo, SkillPackageSkipped, ReadSkillPackageResult } from './skill_package_resolver.js';
export type { SoulSyncOptions, SoulSyncResult } from './soul_sync.js';

// Type aliases for retired host re-export shims.
export type { AgentDescriptor, ConflictRecord, SafeWriteOptions, SafeWriteResult, RuleSnapshot } from './agent_file_safety.js';
export { isReadOnlyAgent } from './agent_file_safety.js';
export { writeManagedFileSafe } from './agent_file_safety.js';
export { snapshotNonKonohaRuleFiles } from './agent_file_safety.js';
export { restoreNonKonohaRuleFiles } from './agent_file_safety.js';
export { writeAgentFileSafe } from './agent_file_safety.js';
export { isKonohaOwnedAgentFile } from './agent_file_safety.js';
export { TOML_OWNERSHIP_MARKER } from './agent_file_safety.js';
export { getRoleDescription } from './agent_file_safety.js';
export { autoMigrateProjectSkills, querySkillsByKeyword } from './project_skill_indexer.js';
export { isRouterAgent } from './agent_file_safety.js';
export { AGENT_OWNERSHIP_MARKER } from './agent_file_safety.js';

// Phase 3 Credentials Vault broker & policy namespace + flat exports.
export * as vault from './vault/index.js';
export {
  buildVaultChildEnv,
  sanitizeUserEnvOverrides,
  extractTargetHost,
  hostMatchesPattern,
  isHostAllowed,
  validateHttpTargetUrl,
  evaluateVaultPolicy,
  executeHttpVaultRequest,
  createEphemeralWorkspace,
  executeVaultInjection,
  extractPayloadSecrets,
  runVaultBroker
} from './vault/index.js';
export type {
  DnsLookupEntry,
  DnsLookupFn,
  HttpTargetValidationResult,
  VaultPolicyRequest,
  VaultPolicyOptions,
  VaultPolicyDecision,
  VaultFetchImpl,
  HttpInjectorOptions,
  InjectorExecResult,
  VaultSpawnSpec,
  VaultSpawnRunner,
  EphemeralWorkspace,
  VaultInjectorOptions,
  VaultHitlContext,
  VaultHitlApprover,
  VaultBrokerOptions
} from './vault/index.js';
