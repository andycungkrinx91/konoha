/**
 * Phase 4B-3 kernel infrastructure module namespace barrel for `@konoha/kernel`.
 */

import * as auth from './auth.js';
import * as authRateLimit from './auth_rate_limit.js';
import * as sessionToken from './session_token.js';
import * as networkGuard from './network_guard.js';
import * as tlsPostQuantum from './tls_post_quantum.js';
import * as mcpOrphanGuard from './mcp_orphan_guard.js';
import * as dbAgents from './db_agents.js';
import * as dbRecoverySalvage from './db_recovery_salvage.js';
import * as dbStats from './db_stats.js';
import * as configBackupManager from './config_backup_manager.js';
import * as configMerger from './config_merger.js';
import * as runtimeResolver from './runtime_resolver.js';
import * as runtimeState from './runtime_state.js';
import * as uvxRuntime from './uvx_runtime.js';
import * as hfCacheResolver from './hf_cache_resolver.js';
import * as embedBatching from './embed_batching.js';
import * as embedDiagnostics from './embed_diagnostics.js';
import * as embedThreads from './embed_threads.js';
import * as gpuTelemetry from './gpu_telemetry.js';
import * as vectorBackfill from './vector_backfill.js';
import * as vectorChunker from './vector_chunker.js';
import * as vectorExtension from './vector_extension.js';
import * as vectorPipeline from './vector_pipeline.js';
import * as vectorSearch from './vector_search.js';
import * as contextBudget from './context_budget.js';
import * as providerSources from './provider_sources.js';
import * as providerUsageLogger from './provider_usage_logger.js';
import * as taskNotificationBus from './task_notification_bus.js';
import * as liveActivityAttribution from './live_activity_attribution.js';
import * as liveActivityState from './live_activity_state.js';
import * as guardrailExceptions from './guardrail_exceptions.js';
import * as guardrailPluginTemplates from './guardrail_plugin_templates.js';
import * as aislopConfig from './aislop_config.js';
import * as aislopScanRunner from './aislop_scan_runner.js';
import * as docsFreshness from './docs_freshness.js';

const dbBridges = require('./db_bridges.js') as typeof import('./db_bridges.js');
const dbRecovery = require('./db_recovery.js') as typeof import('./db_recovery.js');
const dbSavings = require('./db_savings.js') as typeof import('./db_savings.js');
const contextCompaction = require('./context_compaction.js') as typeof import('./context_compaction.js');
const webhookManager = require('./webhook_manager.js') as typeof import('./webhook_manager.js');

export {
  auth,
  authRateLimit,
  sessionToken,
  networkGuard,
  tlsPostQuantum,
  mcpOrphanGuard,
  dbAgents,
  dbBridges,
  dbRecovery,
  dbRecoverySalvage,
  dbSavings,
  dbStats,
  configBackupManager,
  configMerger,
  runtimeResolver,
  runtimeState,
  uvxRuntime,
  hfCacheResolver,
  embedBatching,
  embedDiagnostics,
  embedThreads,
  gpuTelemetry,
  vectorBackfill,
  vectorChunker,
  vectorExtension,
  vectorPipeline,
  vectorSearch,
  contextBudget,
  contextCompaction,
  providerSources,
  providerUsageLogger,
  taskNotificationBus,
  liveActivityAttribution,
  liveActivityState,
  guardrailExceptions,
  guardrailPluginTemplates,
  aislopConfig,
  aislopScanRunner,
  docsFreshness,
  webhookManager
};

export type {
  PasswordHashRecord,
  AuthConfigRecord,
  AuthSession,
  AuthenticateResult,
  PasswordMutationResult,
  AuthStatusResult
} from './auth.js';
export type { RateLimitVerdict } from './auth_rate_limit.js';
export type { IpClassification, SafeUrlValidation, ValidateUrlOptions } from './network_guard.js';
export type {
  TlsKeyExchangeClass,
  EphemeralKeyInfoLike,
  TlsKeyExchangeClassification,
  TlsSocketLike,
  TlsSocketKeyExchangeInspection,
  RuntimeTlsPqCapabilities
} from './tls_post_quantum.js';
export type { StdioGuardOptions, DaemonGuardOptions } from './mcp_orphan_guard.js';
export type { AgentDbRecord } from './db_agents.js';
export type {
  RejectedObjectEntry,
  TableDdlFailure,
  TableDdlSuccess,
  TableDdlResult,
  SalvagePassResult,
  SalvageOptions
} from './db_recovery_salvage.js';
export type { DbStatsSummary } from './db_stats.js';
export type {
  ConfigMergeOptions,
  TomlSectionEntry,
  TomlSectionsInput,
  LineDiffHunk,
  LineDiffResult,
  TargetedPatchResult
} from './config_merger.js';
export type { ParsedNodeVersion, NodeCandidateInfo, ResolveNodeOptions } from './runtime_resolver.js';
export type { EmbedFailureRule, EmbedFailure } from './embed_diagnostics.js';
export type { SmtTopology } from './embed_threads.js';
export type { BackfillStatementLike, BackfillConnectionLike, BackfillProgress } from './vector_backfill.js';
export type { ChunkAccumulatorOptions } from './vector_chunker.js';
export type { VectorConnectionLike } from './vector_extension.js';
export type {
  EmbeddingRuntimeUnavailableError,
  EmbedBatchOptions,
  RerankOptions,
  RerankDocInput,
  EmbedMiss
} from './vector_pipeline.js';
export type { MiddleAnchorRange, SlicePreservingOptions } from './context_budget.js';
export type { DiscoveredModelEntry, ParsedModelsPayload, ProbeEndpointOptions } from './provider_sources.js';
export type { ProviderUsageEvent, RecordProviderUsageResult } from './provider_usage_logger.js';
export type { TaskCompletedHandler } from './task_notification_bus.js';
export type {
  LiveExecutionState,
  HarnessAgentState,
  LiveAgentRecord,
  LiveExecutionToken,
  RecordLiveAgentMeta,
  RecordLiveAgentOptions,
  LiveAgentHandoffRecord,
  LiveActivityBusEvent
} from './live_activity_state.js';
export type { GuardrailExceptionEntry, RecordGuardrailExceptionOptions } from './guardrail_exceptions.js';
export type {
  SupportedAislopClient,
  ClientAislopPaths,
  AislopNormalizedConfig,
  ResolvedAislopConfig
} from './aislop_config.js';
export type { DocFreshnessStatus, DocFreshnessEntry, DocsDriftReport } from './docs_freshness.js';
