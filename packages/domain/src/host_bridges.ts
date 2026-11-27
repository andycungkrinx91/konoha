import type { SqliteDatabase } from '@konoha/kernel';
import type { SyntaxTreeLike } from './code_intel/ast_inspectors.js';
import { loadHostNodePackage, loadOptionalHostModule, requireHostModule } from './workspace_bridge.js';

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
  saveMemory: (input: Record<string, unknown>) => unknown;
  saveOrUpdateProject: (
    projectPath: string,
    contextSummary?: string,
    techStack?: Record<string, unknown> | null,
    dbPath?: string | null
  ) => string;
  queryMemories: (options: Record<string, unknown>) => unknown[];
  listMemories: (options: Record<string, unknown>) => unknown[];
}

export interface FileToolsRouterPathsHost {
  assertWithinAllowed: (target: string) => void;
  getWorkspaceRoot: () => string | null;
}

export interface ClientDetectionHost {
  detectActiveAgent: () => unknown;
}

export interface TaskNotificationBusHost {
  emitTaskCompletedNotification: (payload: Record<string, unknown>) => Promise<unknown>;
}

export interface WebhookManagerHost {
  dispatchWebhookEvent: (event: string, payload: Record<string, unknown>) => Promise<unknown>;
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

export function loadTaskNotificationBusOptional(): TaskNotificationBusHost | null {
  return loadOptionalHostModule<TaskNotificationBusHost>('task_notification_bus');
}

export function loadWebhookManagerOptional(): WebhookManagerHost | null {
  return loadOptionalHostModule<WebhookManagerHost>('webhook_manager');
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
