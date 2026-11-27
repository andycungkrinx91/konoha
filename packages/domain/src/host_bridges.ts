import type { SqliteDatabase } from '@konoha/kernel';
import type { SyntaxTreeLike } from './code_intel/ast_inspectors.js';
import {
  loadHostNodePackage,
  loadHostNodePackageOptional,
  loadOptionalHostModule,
  requireHostModule
} from './workspace_bridge.js';

export interface RerankDocInput {
  chunk_text?: string;
  content?: string;
  matched_chunk?: string;
  text?: string;
  snippet?: string;
  relative_path?: string;
  file_path?: string;
  symbol_name?: string;
  qualified_name?: string;
  start_line?: number | null;
  end_line?: number | null;
  [key: string]: unknown;
}

export interface VectorPipelineHost {
  readonly EMBED_MODEL_REPO: string;
  isSemanticSearchEnabled: () => boolean;
  getRuntimeStatus: () => Record<string, unknown>;
  embedText: (text: unknown, options?: { modelRepo?: string }) => Promise<Float32Array>;
  embedBatch: (texts: readonly unknown[], options?: { modelRepo?: string }) => Promise<Float32Array[]>;
  rerank: (
    query: unknown,
    documents: ReadonlyArray<string | RerankDocInput>,
    options?: { topK?: number; batchSize?: number; maxLength?: number }
  ) => Promise<Array<Record<string, unknown>>>;
}

export interface VectorChunkerHost {
  reciprocalRankFusion: (rankLists: string[][], k?: number) => Array<[string, number]>;
}

export interface PersonaMemoryHost {
  readonly DB_PATH: string;
  getDb: (dbPath?: string | null) => SqliteDatabase;
  initMemoryTables: (conn: SqliteDatabase) => void;
  computeProjectHash: (workspacePath: string) => string;
  saveMemory: (input: Record<string, unknown>) => string | null;
  saveOrUpdateProject: (
    projectPath: string,
    contextSummary?: string,
    techStack?: Record<string, unknown> | null,
    dbPath?: string | null
  ) => string;
  memoryContentExists: (
    contentOrOpts: string | Record<string, unknown> | null,
    agentName?: string | null,
    projectPath?: string | null,
    projectHash?: string | null,
    dbPath?: string | null
  ) => boolean;
  queryMemories: (options: Record<string, unknown>) => unknown[];
  listMemories: {
    (options: Record<string, unknown>): unknown[];
    (
      agentName?: string | null,
      memoryType?: string | null,
      projectPath?: string | null,
      projectHash?: string | null,
      sessionId?: string | null,
      limit?: number,
      dbPath?: string | null
    ): unknown[];
  };
}

export interface FileToolsRouterPathsHost {
  assertWithinAllowed: (target: string) => void;
  getWorkspaceRoot: () => string | null;
}

export interface ClientDetectionHost {
  detectActiveAgent: () => unknown;
  detectActiveClient: () => string;
  getActiveSessionId: (workspaceRoot?: string | null, client?: string | null) => string;
}

export interface TaskNotificationBusHost {
  emitTaskCompletedNotification: (payload: Record<string, unknown>) => Promise<unknown>;
}

export interface WebhookManagerHost {
  dispatchWebhookEvent: (event: string, payload: Record<string, unknown>) => Promise<unknown>;
}

export interface SkillAuthorizationHost {
  authorizeSkillAccess: (params: { skillName?: string; agentName?: string; tags?: string[] | string }) => {
    authorized: boolean;
    code?: string;
    reason?: string;
    identity: string | null;
  };
  getLabDbDir: () => string;
  assertLabDbPath: (target: string) => void;
}

export interface ContextBudgetHost {
  slicePreservingHeadMiddleTail: (
    text: unknown,
    maxChars: number,
    options?: { markerLabel?: string; midMarker?: string; tailMarker?: string }
  ) => string;
  sliceBytesPreservingHeadMiddleTail: (
    text: unknown,
    maxBytes: number,
    options?: { markerLabel?: string; midMarker?: string; tailMarker?: string }
  ) => string;
}

export interface NetworkGuardHost {
  readonly MAX_HTTP_RESPONSE_BYTES: number;
  readonly MAX_SSRF_REDIRECT_HOPS: number;
  httpGetWithSsrfProtection: (
    urlString: string,
    options?: Record<string, unknown>
  ) => Promise<{ status: number; finalUrl: string; headers: Record<string, string | string[] | undefined>; body: string }>;
}

export interface ProjectSkillIndexerHost {
  autoMigrateProjectSkills: (workspaceRoot?: string | null) => string[];
}

export interface PersonaMemoryProjectsHost {
  computeProjectHash: (projectPath: string | null | undefined) => string;
}

export interface MigrateHost {
  migrateSingleSkill: (skillName: string, skillsDir?: string, conn?: SqliteDatabase | null) => number;
}

export interface DeployUtilsHost {
  copySkillsDirFast: (srcRoot: string, destRoot: string, precomputedSrcFp?: string | null) => void;
  syncAllClientSkills?: (options?: { silent?: boolean }) => { synced: number; targets: string[] };
}

export interface RuntimeStateHost {
  getActiveClient: () => string | null;
}

export interface ModelRouterHost {
  resolveChatTargets: (options?: Record<string, unknown>) => unknown[];
  sendChatMessage: (target: unknown, args: Record<string, unknown>) => Promise<{ text?: string; usage?: unknown } | null>;
}

export interface HookBaseHost {
  isKonohaInvocationPrompt: (promptText: unknown) => boolean;
  isKonohaSessionActive: (context: Record<string, unknown>) => boolean;
}

export function loadVectorPipeline(): VectorPipelineHost {
  return requireHostModule<VectorPipelineHost>('vector_pipeline');
}

export function loadVectorChunker(): VectorChunkerHost {
  return requireHostModule<VectorChunkerHost>('vector_chunker');
}

export function loadPersonaMemory(): PersonaMemoryHost {
  return requireHostModule<PersonaMemoryHost>('persona_memory');
}

export function loadFileToolsRouterPaths(): FileToolsRouterPathsHost {
  return requireHostModule<FileToolsRouterPathsHost>('file_tools_router_paths');
}

export function loadClientDetectionOptional(): ClientDetectionHost | null {
  return loadOptionalHostModule<ClientDetectionHost>('client_detection');
}

export function loadClientDetection(): ClientDetectionHost {
  return requireHostModule<ClientDetectionHost>('client_detection');
}

export function loadTaskNotificationBusOptional(): TaskNotificationBusHost | null {
  return loadOptionalHostModule<TaskNotificationBusHost>('task_notification_bus');
}

export function loadWebhookManagerOptional(): WebhookManagerHost | null {
  return loadOptionalHostModule<WebhookManagerHost>('webhook_manager');
}

export function loadSkillAuthorization(): SkillAuthorizationHost {
  return requireHostModule<SkillAuthorizationHost>('skill_authorization');
}

export function loadContextBudget(): ContextBudgetHost {
  return requireHostModule<ContextBudgetHost>('context_budget');
}

export function loadNetworkGuard(): NetworkGuardHost {
  return requireHostModule<NetworkGuardHost>('network_guard');
}

export function loadProjectSkillIndexer(): ProjectSkillIndexerHost {
  return requireHostModule<ProjectSkillIndexerHost>('project_skill_indexer');
}

export function loadPersonaMemoryProjects(): PersonaMemoryProjectsHost {
  return requireHostModule<PersonaMemoryProjectsHost>('persona_memory_projects');
}

export function loadMigrateHost(): MigrateHost {
  return requireHostModule<MigrateHost>('migrate');
}

export function loadDeployUtils(): DeployUtilsHost {
  return requireHostModule<DeployUtilsHost>('deploy_utils');
}

export function loadRuntimeStateOptional(): RuntimeStateHost | null {
  return loadOptionalHostModule<RuntimeStateHost>('runtime_state');
}

export function loadModelRouterHost(): ModelRouterHost {
  return requireHostModule<ModelRouterHost>('mcp/three_asset/model_router');
}

export function loadHookBaseOptional(): HookBaseHost | null {
  return loadOptionalHostModule<HookBaseHost>('hook-base');
}

export function loadBinPathsOptional(): { PROJECT_ROOT?: string | null } | null {
  return loadOptionalHostModule<{ PROJECT_ROOT?: string | null }>('bin/lib/paths');
}

export interface WtsLanguage {
  readonly name?: string;
}

export interface WtsTree extends SyntaxTreeLike {
  delete?: () => void;
}

export interface WtsParserInstance {
  setLanguage(language: WtsLanguage): void;
  parse(input: string): WtsTree | null;
  delete?: () => void;
}

export interface WtsParserConstructor {
  new (): WtsParserInstance;
  init(options?: { locateFile?: () => string }): Promise<void>;
}

export interface WtsModule {
  readonly Parser: WtsParserConstructor;
  readonly Language: {
    load(input: Uint8Array | Buffer | string): Promise<WtsLanguage>;
  };
}

export function loadWebTreeSitter(): WtsModule {
  return loadHostNodePackage<WtsModule>('web-tree-sitter');
}

export function loadHostExternalPackage<T>(packageName: string): T {
  return loadHostNodePackage<T>(packageName);
}

export function loadHostExternalPackageOptional<T>(packageName: string): T | null {
  return loadHostNodePackageOptional<T>(packageName);
}
