/**
 * @konoha/kernel — ADR-0001 kernel infrastructure facade and core runtime modules.
 *
 * Layer: kernel — allowed dependencies: contracts, primitives.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as circuitBreakerModule from './circuit_breaker.js';
import * as configAccessModule from './config_access.js';
import * as cryptoVaultModule from './crypto_vault.js';
import * as dbSchemaModule from './db_schema.js';
import * as networkGuard from './network_guard.js';
import * as contextBudget from './context_budget.js';
import * as runtimeState from './runtime_state.js';
import * as vaultSidecars from './vault_sidecars.js';
import * as configBackupManager from './config_backup_manager.js';
import * as configMerger from './config_merger.js';
import * as vectorSearch from './vector_search.js';
import * as vectorPipeline from './vector_pipeline.js';
import vectorChunker = require('./vector_chunker.js');
import taskNotificationBus = require('./task_notification_bus.js');
import webhookManager = require('./webhook_manager.js');
import * as embedDiagnostics from './embed_diagnostics.js';
import dbModule = require('./db.js');
import SqliteDatabase = require('./sqlite_driver.js');
import { resolveKernelRepoRoot } from './host_module_loader.js';

export {
  networkGuard,
  contextBudget,
  runtimeState,
  vaultSidecars,
  configBackupManager,
  configMerger,
  vectorSearch,
  vectorPipeline,
  vectorChunker,
  taskNotificationBus,
  webhookManager,
  embedDiagnostics,
  configAccessModule as configAccess
};

export { getCanonicalMcpToolNames, resolveMcpToolNameBySuffix, WORKFLOW_GRAPH_TOOLS } from './mcp_tool_names.js';

export {
  CircuitState,
  CircuitBreaker,
  CircuitBreakerRegistry,
  globalCircuitRegistry
} from './circuit_breaker.js';
export type { CircuitStateValue, CircuitStatus } from './circuit_breaker.js';

export {
  MAX_RECORDS,
  swallow,
  getSwallowed,
  getSwallowedCounts,
  hasFatalSwallowed,
  resetSwallowed
} from './swallowed_error.js';
export type { SwallowedRecord, SwallowOptions } from './swallowed_error.js';

export {
  IS_WIN,
  fileExists,
  fileExistsCached,
  clearFileStatCache,
  ensureDir,
  checkPortActive,
  killProcessOnPort,
  stripWinExtendedPrefix,
  normPath,
  normalizePath,
  canonicalExistingPath,
  isSamePath,
  safeSymlink,
  expandUser,
  uriToPath,
  detectPython,
  getUvCommand,
  getRtkCommand,
  isRtkInstalled,
  resolveRepoAsset,
  ensureUserBinInPath,
  userBinDirs,
  getCallerPathEnv,
  isCommandAvailable,
  detectPythonOrDefault,
  normalizeCommand,
  findExecutableOnPath,
  quoteCmdArg,
  spawnCommandSync
} from './platform_utils.js';
export type { SafeSymlinkResult, CommandSpecObject, NormalizedCommand } from './platform_utils.js';

export {
  FALLBACK_AGENT_NAMES,
  CANONICAL_NINJAS,
  CANONICAL_AGENT_NAMES,
  CANONICAL_AGENT_SET,
  RESIDENT_SUPERVISOR_AGENTS,
  RESIDENT_SUPERVISOR_SET,
  ADVISOR_AGENT_DEFINITION,
  getAdvisorAgentDefinition,
  isResidentSupervisorAgent,
  getDeployableAgentNames,
  getDeployableAgents,
  normalizeAgentName,
  getCanonicalAgentNames,
  isCanonicalAgent,
  getCanonicalAgent,
  getCanonicalIdentitySkills,
  resetCanonicalAgentCache
} from './canonical_agents.js';
export type { CanonicalNinjaDescriptor, CanonicalAgentDefinition } from './canonical_agents.js';

export { CORE_SCHEMA_DDL } from './schema_ddl.js';
export { _renameLegacyClaudeHarnessLabel, _mergeLegacyAgyClientRows } from './db_schema_repairs.js';
export type {
  SqliteStatementLike as RepairSqliteStatementLike,
  SqliteConnectionLike as RepairSqliteConnectionLike
} from './db_schema_repairs.js';
export {
  CODE_INTELLIGENCE_DDL,
  CODE_INTELLIGENCE_V7_DDL,
  CODE_INTELLIGENCE_FTS_DDL,
  CODE_CHUNKS_CANONICAL_COLUMNS,
  V7_ADDITIVE_COLUMNS,
  applyV7AdditiveColumns,
  hasCanonicalCodeChunksLayout,
  ensureCodeChunksCanonicalLayout,
  ensureCodeChunksFts
} from './code_intel_ddl.js';
export type { AdditiveColumnSpec } from './code_intel_ddl.js';
export {
  PERSONA_MEMORY_V8_COLUMNS,
  MEMORY_BRAIN_V8_DDL,
  applyMemoryBrainAdditiveColumns,
  hasCanonicalMemoryBrainLayout,
  backfillExistingPersonaMemories,
  applyMemoryBrainMigration
} from './memory_brain_ddl.js';
export {
  CHUNIN_KNOWLEDGE_TABLE,
  CHUNIN_KNOWLEDGE_FTS,
  CHUNIN_KNOWLEDGE_V11_DDL,
  CHUNIN_KNOWLEDGE_COLUMNS,
  applyChuninKnowledgeSchema
} from './chunin_knowledge_ddl.js';
export type { SqliteExecConnectionLike } from './chunin_knowledge_ddl.js';
export {
  PROFILE_VOCABULARY_MIGRATION_ID,
  PROFILE_TABLES,
  PROFILE_WIDE,
  applyProfileVocabularyMigration
} from './three_asset_profile_migration.js';
export {
  MIGRATION_ID,
  CANONICAL_3D_TABLES,
  FORBIDDEN_LEGACY_PATTERNS,
  QUALITY_LADDER_MIGRATION_ID,
  QUALITY_LADDER_TABLES,
  safeIdent,
  runGate1PreCheckAudit,
  purgeLegacy3DTables,
  ensureAdditiveColumns,
  verifyAndApplyCanonicalSchema,
  applyQualityLadderMigration
} from './three_asset_db_ddl.js';
export type { SqliteDdlStmt, SqliteDdlConnection } from './three_asset_db_ddl.js';
export {
  verifySqliteBackupFile,
  needsSchemaMigrationOrRepair,
  createAndVerifyPreMigrationBackup,
  restoreFromVerifiedBackupFile
} from './db_migration_safety.js';
export type {
  BackupConnLike,
  VerifyBackupResult,
  PreMigrationBackupOptions,
  PreMigrationBackupResult,
  BackupProviderResult,
  BackupDatabaseFn
} from './db_migration_safety.js';

export {
  CONFIG_DEFAULTS,
  DEFAULT_KEYS,
  SECRET_KEYS,
  ENV_ALIASES,
  ALLOWED_KEYS,
  loadBinLib,
  applyConfigEnv,
  getConfigValue,
  getConfig,
  readUserConfig,
  isEncryptedValue
} from './config_access.js';
export type { ApplyConfigEnvOptions } from './config_access.js';

export {
  getKeyFilePath,
  getSaltFilePath,
  encryptSecret,
  decryptSecret,
  buildVaultCredentialAad,
  encryptSecretWithAad,
  decryptSecretWithAad,
  isEncrypted,
  isLegacyV1,
  maskSecret,
  getVaultKey,
  resetVaultKeyCache,
  markSaltRestored,
  markKeyRestored
} from './crypto_vault.js';
export type { VaultAadCryptoOptions } from './crypto_vault.js';

export {
  CURRENT_SCHEMA_VERSION,
  getCurrentUserVersion,
  setUserVersion,
  verifyIntegrity
} from './db_schema.js';
export type { DbSchemaConnection } from './db_schema.js';

export {
  SqliteDatabase,
  dbSchemaModule as dbSchemaFacade,
  resolveKernelRepoRoot
};

export interface KernelOpenRawConnectionOptions {
  fileMustExist?: boolean;
}

export const dbFacade: KernelDbFacade = dbModule;

export const getConnection: KernelDbFacade['getConnection'] = dbModule.getConnection;
export const getDb: KernelDbFacade['getDb'] = dbModule.getDb;
export const openRawConnection: KernelDbFacade['openRawConnection'] = dbModule.openRawConnection;
export const sanitizeFts5Query: KernelDbFacade['sanitizeFts5Query'] = dbModule.sanitizeFts5Query;
export const rebuildAllFts: KernelDbFacade['rebuildAllFts'] = dbModule.rebuildAllFts;
export const backupDatabase: KernelDbFacade['backupDatabase'] = dbModule.backupDatabase;
export const hasFts5Support: KernelDbFacade['hasFts5Support'] = dbModule.hasFts5Support;
export const setupSchema: KernelDbFacade['setupSchema'] = dbModule.setupSchema;
export const ensureSchema: KernelDbFacade['ensureSchema'] = dbModule.ensureSchema;
export const registerDbCloseListener = dbModule.registerDbCloseListener;
export const validateCanonicalSchema: KernelDbFacade['validateCanonicalSchema'] =
  dbModule.validateCanonicalSchema;

export const KERNEL_LAYER = 'kernel' as const;
export const KERNEL_ALLOWED_LAYER_DEPS = ['contracts', 'primitives'] as const;

export type KernelModuleId =
  | 'db'
  | 'sqlite_driver'
  | 'config_access'
  | 'crypto_vault'
  | 'circuit_breaker';

export interface KernelModuleDescriptor {
  readonly id: KernelModuleId;
  readonly layer: typeof KERNEL_LAYER;
  readonly relativePath: string;
  readonly summary: string;
}

export interface KernelSqlStatement {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

export interface KernelSqlConnection {
  prepare(sql: string): KernelSqlStatement;
  exec(sql: string): void;
  pragma(source: string, options?: { simple?: boolean }): unknown;
  close(): void;
}

export interface KernelBackupResult {
  readonly success: boolean;
  readonly targetPath: string;
  readonly sizeBytes: number;
  readonly sidecars?: readonly string[];
}

export interface KernelRebuildFtsResult {
  readonly rebuilt: boolean;
  readonly reason?: string;
  readonly tables: string[];
}

export interface KernelDbFacade {
  DB_PATH: string;
  getConnection(dbPath?: string | null, loadVector?: boolean): SqliteDatabase;
  acquirePooledConnection(dbPath?: string | null, loadVector?: boolean): SqliteDatabase;
  closePooledConnections(dbPath?: string | null): void;
  registerDbCloseListener?: (listener: (resolvedDbPath: string | null) => void) => () => void;
  setPoolIdleMs(ms: number): void;
  getDb(dbPath?: string | null, loadVector?: boolean): SqliteDatabase;
  openRawConnection(dbPath: string, options?: KernelOpenRawConnectionOptions): SqliteDatabase;
  hasFts5Support(conn: Partial<dbSchemaModule.DbSchemaConnection> | null | undefined): boolean;
  sanitizeFts5Query(input: unknown, options?: { exactPhraseBoost?: boolean }): string;
  setupSchema(conn: dbSchemaModule.DbSchemaConnection): dbSchemaModule.DbSchemaConnection;
  ensureSchema(conn: dbSchemaModule.DbSchemaConnection): void;
  backupDatabase(
    targetPath?: string | null,
    sourceDbPath?: string | null,
    overwrite?: boolean
  ): KernelBackupResult;
  rebuildAllFts(conn?: SqliteDatabase | null): KernelRebuildFtsResult;
  validateCanonicalSchema(conn: dbSchemaModule.DbSchemaConnection): { valid: boolean; errors: string[] };
}

export interface KernelSqliteDatabaseInstance {
  prepare(sql: string): KernelSqlStatement;
  exec(sql: string): this;
  pragma(clause: string, options?: { simple?: boolean }): unknown;
  transaction<Args extends unknown[], Result>(fn: (...args: Args) => Result): (...args: Args) => Result;
  loadExtension(file: string): this;
  close(): this;
}

export type KernelSqliteDriverConstructor = new (
  filename?: string,
  options?: {
    readonly?: boolean;
    readOnly?: boolean;
    fileMustExist?: boolean;
    timeout?: number;
    uri?: boolean;
  }
) => KernelSqliteDatabaseInstance;

export interface KernelConfigAccessFacade {
  readonly CONFIG_DEFAULTS: Readonly<Record<string, unknown>>;
  readonly DEFAULT_KEYS: readonly string[];
  readonly SECRET_KEYS: readonly string[];
  readonly ENV_ALIASES: Readonly<Record<string, unknown>>;
  readonly ALLOWED_KEYS: readonly string[];
  loadBinLib<T = Record<string, unknown>>(moduleName: unknown): T;
  applyConfigEnv(options?: configAccessModule.ApplyConfigEnvOptions): unknown;
  getConfigValue(key: string, fallback?: unknown): unknown;
  getConfig(options?: Record<string, unknown>): Record<string, unknown>;
  readUserConfig(options?: Record<string, unknown>): Record<string, unknown>;
  isEncryptedValue(value: string): boolean;
}

export interface KernelCryptoVaultFacade {
  getKeyFilePath(): string;
  getSaltFilePath(): string;
  encryptSecret(plaintext: unknown): string;
  decryptSecret(value: unknown): string;
  isEncrypted(value: unknown): boolean;
  maskSecret(value: unknown, visibleCount?: number): string;
  getVaultKey(): Buffer;
  resetVaultKeyCache(): void;
  markSaltRestored?(saltFilePath?: string): void;
  markKeyRestored?(keyFilePath?: string): void;
}

export type KernelCircuitStateValue = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface KernelCircuitStatus {
  readonly name: string;
  readonly state: KernelCircuitStateValue;
  readonly failure_count: number;
  readonly success_count: number;
  readonly last_failure_time: number;
  readonly last_state_change: number;
  readonly recovery_timeout_sec: number;
  readonly failure_threshold: number;
}

export interface KernelCircuitBreakerInstance {
  readonly name: string;
  readonly failureThreshold: number;
  readonly recoveryTimeoutSec: number;
  readonly halfOpenMaxProbes: number;
  state: KernelCircuitStateValue;
  allowRequest(): boolean;
  recordSuccess(): void;
  recordFailure(): void;
  reset(): void;
  getStatus(): KernelCircuitStatus;
}

export interface KernelCircuitBreakerRegistry {
  getOrCreate(name: string, failureThreshold?: number, recoveryTimeoutSec?: number): KernelCircuitBreakerInstance;
  getAllStatuses(): Record<string, KernelCircuitStatus>;
  resetAll(): void;
}

export interface KernelCircuitBreakerFacade {
  readonly CircuitState: Readonly<Record<KernelCircuitStateValue, KernelCircuitStateValue>>;
  readonly CircuitBreaker: new (
    name: string,
    failureThreshold?: number,
    recoveryTimeoutSec?: number,
    halfOpenMaxProbes?: number
  ) => KernelCircuitBreakerInstance;
  readonly CircuitBreakerRegistry: new () => KernelCircuitBreakerRegistry;
  readonly globalCircuitRegistry: KernelCircuitBreakerRegistry;
}

export interface KernelModuleMap {
  db: KernelDbFacade;
  sqlite_driver: KernelSqliteDriverConstructor;
  config_access: KernelConfigAccessFacade;
  crypto_vault: KernelCryptoVaultFacade;
  circuit_breaker: KernelCircuitBreakerFacade;
}

export interface KernelFacade {
  readonly layer: typeof KERNEL_LAYER;
  readonly repoRoot: string;
  listModules(): readonly KernelModuleDescriptor[];
  loadDb(): KernelDbFacade;
  loadSqliteDriver(): KernelSqliteDriverConstructor;
  loadConfigAccess(): KernelConfigAccessFacade;
  loadCryptoVault(): KernelCryptoVaultFacade;
  loadCircuitBreaker(): KernelCircuitBreakerFacade;
}

export const KERNEL_MODULES: Readonly<Record<KernelModuleId, KernelModuleDescriptor>> = Object.freeze({
  db: {
    id: 'db',
    layer: KERNEL_LAYER,
    relativePath: 'dist/src/db.js',
    summary: 'Canonical SQLite database lifecycle, schema management, FTS5 helpers, and backup.'
  },
  sqlite_driver: {
    id: 'sqlite_driver',
    layer: KERNEL_LAYER,
    relativePath: 'packages/kernel/dist/sqlite_driver.js',
    summary: 'Synchronous node:sqlite driver wrapper exposing prepared statements and transactions.'
  },
  config_access: {
    id: 'config_access',
    layer: KERNEL_LAYER,
    relativePath: 'packages/kernel/dist/config_access.js',
    summary: 'Layout-tolerant configuration loader and secret-decrypting environment seeding.'
  },
  crypto_vault: {
    id: 'crypto_vault',
    layer: KERNEL_LAYER,
    relativePath: 'packages/kernel/dist/crypto_vault.js',
    summary: 'AES-256-GCM symmetric credential encryption and masking vault.'
  },
  circuit_breaker: {
    id: 'circuit_breaker',
    layer: KERNEL_LAYER,
    relativePath: 'packages/kernel/dist/circuit_breaker.js',
    summary: 'Resilience circuit breaker registry for external services and subagent calls.'
  }
});

export function listKernelModules(): readonly KernelModuleDescriptor[] {
  return Object.values(KERNEL_MODULES);
}

export function resolveKernelModulePath(moduleId: KernelModuleId, repoRoot?: string): string {
  const descriptor = KERNEL_MODULES[moduleId];
  if (!descriptor) {
    throw new Error(`Unknown kernel module: ${String(moduleId)}`);
  }
  const root = repoRoot ? path.resolve(repoRoot) : resolveKernelRepoRoot();
  const target = path.join(root, descriptor.relativePath);
  if (!fs.existsSync(target)) {
    throw new Error(`Kernel module "${moduleId}" not found at ${target}`);
  }
  return target;
}

const DIRECT_KERNEL_MODULES: { [K in KernelModuleId]?: KernelModuleMap[K] } = {
  db: dbModule,
  sqlite_driver: SqliteDatabase,
  config_access: configAccessModule,
  crypto_vault: cryptoVaultModule,
  circuit_breaker: circuitBreakerModule
};

export function loadKernelModule<K extends KernelModuleId>(moduleId: K, repoRoot?: string): KernelModuleMap[K] {
  if (!repoRoot) {
    const direct = DIRECT_KERNEL_MODULES[moduleId];
    if (direct) return direct;
  }
  const resolvedPath = resolveKernelModulePath(moduleId, repoRoot);
  return require(resolvedPath) as KernelModuleMap[K];
}

export function loadDbFacade(repoRoot?: string): KernelDbFacade {
  return loadKernelModule('db', repoRoot);
}

export function loadSqliteDriver(repoRoot?: string): KernelSqliteDriverConstructor {
  return loadKernelModule('sqlite_driver', repoRoot);
}

export function loadConfigAccess(repoRoot?: string): KernelConfigAccessFacade {
  return loadKernelModule('config_access', repoRoot);
}

export function loadCryptoVault(repoRoot?: string): KernelCryptoVaultFacade {
  return loadKernelModule('crypto_vault', repoRoot);
}

export function loadCircuitBreaker(repoRoot?: string): KernelCircuitBreakerFacade {
  return loadKernelModule('circuit_breaker', repoRoot);
}

export function createKernelFacade(repoRoot?: string): KernelFacade {
  const resolvedRoot = repoRoot ? path.resolve(repoRoot) : resolveKernelRepoRoot();
  return {
    layer: KERNEL_LAYER,
    repoRoot: resolvedRoot,
    listModules: listKernelModules,
    loadDb: () => loadDbFacade(resolvedRoot),
    loadSqliteDriver: () => loadSqliteDriver(resolvedRoot),
    loadConfigAccess: () => loadConfigAccess(resolvedRoot),
    loadCryptoVault: () => loadCryptoVault(resolvedRoot),
    loadCircuitBreaker: () => loadCircuitBreaker(resolvedRoot)
  };
}

export { getMainDbPath, getLabDbDir, isLabDbPath } from './db_paths.js';
export { resolvePackageRoot } from './host_module_loader.js';
export * from './kernel_modules.js';

export * from './aislop_config.js';
export * from './config_access.js';
export * from './canonical_agents.js';
export * from './circuit_breaker.js';
export * from './chunin_knowledge_ddl.js';
export { VAULT_SCHEMA_TABLES, VAULT_V12_DDL, applyVaultSchema } from './vault_schema_ddl.js';
export {
  getPassphraseVerifierPath,
  createDefaultOsKeychainAdapter,
  setVaultKeyMode,
  initializePassphraseMode,
  unlockVaultWithPassphrase,
  lockVault,
  isVaultLocked,
  getVaultKeyStatus,
  resolveVaultMasterKey,
  resetVaultKeyProviderState
} from './vault_key_provider.js';
export type {
  VaultKeychainAdapter,
  VaultKeyProviderOptions,
  VaultKeyProviderStatus
} from './vault_key_provider.js';
export {
  normalizeVaultCredentialName,
  createVaultCredential,
  getVaultCredentialMeta,
  listVaultCredentialsMeta,
  decryptVaultCredentialPayload,
  updateVaultCredentialMetaAndPolicy,
  rotateVaultCredentialSecret,
  rekeyVaultCredentials,
  deleteVaultCredential,
  recordVaultAudit,
  listVaultAudit,
  listVaultPolicies,
  upsertVaultPolicy,
  deleteVaultPolicy,
  getVaultStoreCounts
} from './vault_store.js';
export type {
  VaultStoreStatement,
  VaultStoreConnection,
  VaultStoreKeyOptions,
  VaultAuditInput
} from './vault_store.js';

// Flat re-exports for host modules migrated off src/* re-export shims.
export { main, runAislopScanPayload } from './aislop_scan_runner.js';
export { authenticate, checkLoginRateLimit, destroyAllSessions, destroySession, getAuthConfig, getAuthStatus, getLoginRateLimitSize, getSession, hashPassword, recordLoginFailure, resetAuthToDefault, resetLoginRateLimit, resetPasswordToDefault, resolveBootstrapPassword, setupInitialPassword, updatePassword, verifyPasswordHash } from './auth.js';
export { SUPPORTED_CLIENTS, backupAllDetectedClients, backupClientConfigs, backupConfigFile, computeSha256, detectFormat, ensureBackupBeforeModify, formatBackupSummaryLines, getBackupRoot, getBackupsRoot, getClientConfigMap, getHomeDir, getKonohaRoot, getOwnershipManifestPath, inferClientAndScope, listClientBackups, loadOwnershipManifest, recordOwnership, restoreFromBackupSnapshot, restoreLatestClientBackups, saveOwnershipManifest, stripJsonComments, validateFileSyntax, verifyBackupIntegrity } from './config_backup_manager.js';
export { KONOHA_END_TAG, KONOHA_START_TAG, applyTargetedTextPatch, computeLineDiffPatch, mergeJsonConfigAppendOnly, mergeJsonConfigFile, mergeObjectAppendOnly, mergePlainTextAppendOnly, mergeTextManagedBlock, mergeTomlConfigAppendOnly, mergeTomlConfigFile, mergeTomlSectionsAppendOnly, mergeXmlConfigAppendOnly, mergeXmlConfigFile, mergeYamlConfigAppendOnly, mergeYamlConfigFile, removeKonohaOwnedEntries } from './config_merger.js';
export { ANCHOR_LINE_RE, extractKeyMiddleAnchors, sliceBytesPreservingHeadMiddleTail, slicePreservingHeadMiddleTail } from './context_budget.js';
export {
  CANONICAL_SKILL_LANGUAGE,
  LANGUAGE_ANCHOR_MAX_BYTES,
  TASK_LANGUAGE_CONTRACT_POLICY_VERSION,
  TASK_LANGUAGE_CONTRACT_SCHEMA_VERSION,
  TASK_TRANSLATION_POLICY,
  assertValidTaskLanguageContract,
  computeTaskLanguageContractHash,
  expandBilingualSkillQuery,
  extractExplicitLanguagePreference,
  extractStatusLanguageMetadata,
  formatLanguageContractAnchor,
  isValidLanguageContractAnchor,
  hasBilingualSectionParity,
  resolveTaskLanguageContract,
  selectBilingualSkillSection,
  stripNonProseForLanguageDetection,
  validateTaskLanguageContract
} from './task_language_contract.js';
export { autoMigrateYamlToDb, auto_migrate_yaml_to_db, bulkImportAgents, bulk_import_agents, deleteAgent, delete_agent, getDbConnection, get_db_connection, importYamlToDb, import_yaml_to_db, listAgents, list_agents, syncDbToYaml, sync_db_to_yaml, upsertAgent, upsert_agent } from './db_agents.js';
export { buildSafeTableDdl, createSchemaNeutralizedProbe, quoteIdent, salvageDatabase, salvageViaNeutralizedSchema } from './db_recovery_salvage.js';
export { getDbStats } from './db_stats.js';
export { MAX_FILES, REPO_ROOT, collectDocsDrift } from './docs_freshness.js';
export { EMBED_CHARS_PER_TOKEN, hashNormalizedText, makeEmbedCacheKey, normalizeForEmbedding, planEmbedBatches } from './embed_batching.js';
export { RULES, classifyEmbedFailure, formatEmbedFailure } from './embed_diagnostics.js';
export { THREAD_CEILING, embedThreadCount, logicalCpuCount, parseCgroupCpuQuota, readCgroupCpuLimit, readSmtTopology, threadCountFor } from './embed_threads.js';
export { getGpuMetrics, getGpuTelemetry, getGpuTelemetryAsync, resetGpuTelemetryCache } from './gpu_telemetry.js';
export { AUDIT_RELATIVE_PATH, DEFAULT_EXCEPTION_TTL_MS, EXCEPTIONS_RELATIVE_PATH, GUARDRAIL_STATE_FILES, MAX_EXCEPTION_TTL_MS, MIN_JUSTIFICATION_CHARS, NON_ACCEPTABLE_CODES, appendGuardrailAudit, guardrailAuditPath, guardrailExceptionsPath, readGuardrailExceptions, recordGuardrailException, revokeGuardrailExceptions } from './guardrail_exceptions.js';
export { PLUGIN_GUARD_BRIDGE_TS, PLUGIN_HOOKS_JSON, PLUGIN_MANIFEST_JSON } from './guardrail_plugin_templates.js';
export { SEMANTIC_SEARCH_ENV, configureHfEnv, dirHasModelArtifacts, hasCachedRepoFiles, isHfOffline, isSemanticSearchEnabled, resolveCacheSearchDirs, resolveCachedRepoLocation, resolveDefaultPackageCacheDir, resolveHfCacheOverride, resolveHubSnapshotDir, resolveStandardHfHubCacheDir } from './hf_cache_resolver.js';
export { DISK_WRITE_COALESCE_MS, HANDOFF_RETENTION_MS, LIVE_ACTIVE_TTL_MS, LIVE_EXECUTING_TTL_MS, LIVE_WAITING_TTL_MS, SELF_LOGGING_TOOLS, SESSION_LIVE_WINDOW_MS, TOOL_CALL_LIVE_BURST_MS, TOOL_DEFAULT_AGENTS, UNATTRIBUTED_AGENTS, beginLiveToolExecution, clearLiveAgentHandoffs, clearLiveAgentPid, clearSessionAgentOverride, endLiveToolExecution, flushPendingDiskWrites, getLiveAgentsDir, getSessionAgentOverride, inferAgentFromTool, inferSessionOwnerHint, isSelfLoggingTool, isUnattributedAgent, liveActivityEvents, normalizeHarnessState, readLiveAgentHandoffs, readLiveAgentStates, recordLiveAgentHandoff, recordLiveAgentState, resetLiveActivityMemory, resolveAttributedAgent, setSessionAgentOverride } from './live_activity_state.js';
export { pidAlive, readPidFile, startDaemonOrphanGuard, startStdioOrphanGuard } from './mcp_orphan_guard.js';
export { MAX_HTTP_RESPONSE_BYTES, MAX_SSRF_REDIRECT_HOPS, classifyIpAddress, createSsrfSafeLookup, httpGetWithSsrfProtection, isLoopbackHost, normalizeHostname, validateSafeHttpUrl } from './network_guard.js';
export {
  POST_QUANTUM_TLS_GROUPS,
  CLASSICAL_TLS_GROUPS,
  PREFERRED_HYBRID_PQ_ECDH_CURVE,
  CLASSICAL_FALLBACK_ECDH_CURVE,
  isTlsGroupSupported,
  probeRuntimeTlsPqCapabilities,
  getPreferredTlsEcdhCurve,
  buildPostQuantumTlsClientOptions,
  classifyTlsKeyExchange,
  inspectTlsSocketKeyExchange,
  resetTlsPqCapabilityCache
} from './tls_post_quantum.js';
export { PROBE_TIMEOUT_MS, findCredentialLeaks, parseModelsPayload, probeOpenAiCompatibleEndpoint } from './provider_sources.js';
export { PROVIDER_USAGE_SOURCES, recordProviderUsage } from './provider_usage_logger.js';
export { checkNodeCandidate, isNodeVersionCompatible, parseNodeVersion, resolveCompatibleNode, resolveCompatibleNodeEnv, writeNodeExecPathRecord, writePythonCmdRecord } from './runtime_resolver.js';
export { AGENTS_DIR, CLAUDE_DIR, CURSOR_DIR, GEMINI_DIR, HOME, KONOHA_DIR, getActiveClient, getActiveSessionId, getMcpContext, getWorkspaceRoot, isIdeInstallationDir, isPathVisible, konohaTmp, normCase, runWithMcpContext, setActiveClient, setActiveSessionId, setWorkspaceRoot } from './runtime_state.js';
export type { McpRequestContext } from './runtime_state.js';
export { CANONICAL_MCP_CLIENTS, detectClientFromEnv, envPointsAtOmpStateDir, mapClientName, resolveClientIdentity, resolveSessionIdForClientEnv } from './client_identity.js';
export { SESSION_TOKEN_BYTES, TOKEN_FILE_NAME, generateSessionToken, getTokenFilePath, persistSessionToken, readPersistedTokenAgeMs, readSessionToken } from './session_token.js';
export { AISLOP_PACKAGE, resolveUvxExecutablePath } from './uvx_runtime.js';
export { backfillAllEmbeddings, indexSingleSkillChunks } from './vector_backfill.js';
export { DEFAULT_EMBED_BATCH_SIZE, DEFAULT_EMBED_CHUNK_TIMEOUT_MS, DEFAULT_EMBED_MAX_LENGTH, DEFAULT_RERANK_BATCH_SIZE, DEFAULT_RERANK_MAX_LENGTH, EMBED_DIM, EMBED_MODEL_REPO, EmbedBudgetExceededError, EmbeddingRuntimeUnavailableError, RERANK_MODEL_REPO, _EMBED_CACHE, _MAX_EMBED_CACHE, cosineSimilarity, disposePipelines, embedBatch, embedText, formatCodeForRerank, getBundledModelsDir, getEmbedPipeline, getRerankPipeline, getRuntimeStatus, hasLoadedPipelines, isSemanticCapable, rerank, resetExecutionProviderStateForTests, resetPipelinesForTest, setEmbedPipelineForTest, setTransformersModuleForTest } from './vector_pipeline.js';
export { chunkDocument, enableLoadExtensionSafe, enable_load_extension_safe, ensureVectorExtension, findSkillHybrid, findSkillSemantic, getPlatformAssetInfo, getPlatformTag, getVendorDir, initVectorTableIfSupported, isSoulBoundDisciplineSkill, loadVectorExtension, queryExplicitlyTargetsDisciplineSkill, reciprocalRankFusion, scanNearestChunks, searchChunksRAG, searchFtsSkillEntries, searchFtsSkills } from './vector_search.js';
export { FTS_MULTILINGUAL_SYNONYMS, FTS_STOP_WORDS, extractCoreQueryTokens, extractTokenSet } from './vector_fts.js';
export type { FtsConnectionLike, FtsScoredSkillEntry } from './vector_fts.js';

// Type re-exports for host modules migrated off src/* re-export shims.
export type { PasswordHashRecord, AuthConfigRecord, AuthSession, AuthenticateResult, PasswordMutationResult, AuthStatusResult } from './auth.js';
export type { ConfigMergeOptions, TomlSectionEntry, TomlSectionsInput, LineDiffHunk, LineDiffResult, TargetedPatchResult } from './config_merger.js';
export type { MiddleAnchorRange, SlicePreservingOptions } from './context_budget.js';
export type {
  BilingualQueryExpansion,
  BilingualSkillSelectionResult,
  ContractValidationResult,
  InputLanguageClassification,
  LanguageDecisionSource,
  ResolveTaskLanguageContractInput,
  SupportedTaskLanguage,
  TaskLanguageContract,
  TranslationPolicy,
  TranslationValidationStatus
} from './task_language_contract.js';
export type { AgentDbRecord } from './db_agents.js';
export type { RejectedObjectEntry, TableDdlFailure, TableDdlSuccess, TableDdlResult, SalvagePassResult, SalvageOptions } from './db_recovery_salvage.js';
export type { DbStatsSummary } from './db_stats.js';
export type { DocFreshnessStatus, DocFreshnessEntry, DocsDriftReport } from './docs_freshness.js';
export type { EmbedFailureRule, EmbedFailure } from './embed_diagnostics.js';
export type { GuardrailExceptionEntry, RecordGuardrailExceptionOptions } from './guardrail_exceptions.js';
export type { LiveExecutionState, HarnessAgentState, LiveAgentRecord, LiveExecutionToken, RecordLiveAgentMeta, RecordLiveAgentOptions, LiveAgentHandoffRecord, LiveActivityBusEvent } from './live_activity_state.js';
export type { StdioGuardOptions, DaemonGuardOptions } from './mcp_orphan_guard.js';
export type { IpClassification, SafeUrlValidation, ValidateUrlOptions } from './network_guard.js';
export type {
  TlsKeyExchangeClass,
  EphemeralKeyInfoLike,
  TlsKeyExchangeClassification,
  TlsSocketLike,
  TlsSocketKeyExchangeInspection,
  RuntimeTlsPqCapabilities
} from './tls_post_quantum.js';
export type { DiscoveredModelEntry, ParsedModelsPayload, ProbeEndpointOptions } from './provider_sources.js';
export type { ProviderUsageEvent, RecordProviderUsageResult } from './provider_usage_logger.js';
export type { ParsedNodeVersion, NodeCandidateInfo, ResolveNodeOptions } from './runtime_resolver.js';
export type { BackfillStatementLike, BackfillConnectionLike, BackfillProgress } from './vector_backfill.js';
export type { EmbedBatchOptions, RerankOptions, RerankDocInput, EmbedMiss, PipelineKind, PipelineExecutionProviderState, ExecutionProviderFallback, ExecutionProviderStatus } from './vector_pipeline.js';

// Type aliases for retired host re-export shims.
export type { SupportedAislopClient, ClientAislopPaths, AislopNormalizedConfig, ResolvedAislopConfig } from './aislop_config.js';
export type { SqliteConnectionLike } from './db_schema_repairs.js';
export { clearSessionLeakLatch, formatLeakIncidentNotice, getLeakFingerprintKey, getSessionLeakLatch, latchSessionOnLeak, listSessionLeakLatches, resolveKonohaTmpRoot, resolveLeakLatchDir, sanitizeResult, sanitizeToolResultFailClosed } from './leak_latch.js';
export type { ClearLeakLatchResult, FormatLeakIncidentInput, LatchSessionInput, LeakLatchOptions, SessionLeakLatchRecord } from './leak_latch.js';
export { scanArtifactsForLeaks } from './leak_scanner.js';
export type { ArtifactLeakFinding, LeakScanOptions, LeakScanReport } from './leak_scanner.js';
export { runSanitizedWrappedCommand } from './leak_wrapper.js';
export type { WrappedCommandOptions, WrappedCommandResult } from './leak_wrapper.js';
export { CLIENT_REDACTION_CAPABILITIES, formatClientCapabilityWarning, getClientRedactionCapability, runSanitizerSelfTest } from './client_redaction_capabilities.js';
export type { ClientCapabilityQueryResult, ClientRedactionCapability, NativeReplacementLevel, RedactionClientKey } from './client_redaction_capabilities.js';
export { CVE_BASE_SCHEMA_TABLES, CVE_SCHEMA_TABLES, CVE_V13_DDL, CVE_V13_FTS_DDL, applyCveSchema } from './cve_schema_ddl.js';
export type { CveSchemaConnLike } from './cve_schema_ddl.js';
