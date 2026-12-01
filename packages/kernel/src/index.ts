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
import * as configBackupManager from './config_backup_manager.js';
import * as configMerger from './config_merger.js';
import * as vectorSearch from './vector_search.js';
import * as vectorPipeline from './vector_pipeline.js';
import * as embedDiagnostics from './embed_diagnostics.js';
import dbModule = require('./db.js');
import SqliteDatabase = require('./sqlite_driver.js');
import { resolveKernelRepoRoot } from './host_module_loader.js';

export {
  networkGuard,
  contextBudget,
  runtimeState,
  configBackupManager,
  configMerger,
  vectorSearch,
  vectorPipeline,
  embedDiagnostics,
  configAccessModule as configAccess
};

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
  safeSymlink,
  expandUser,
  uriToPath,
  detectPython,
  getUvCommand,
  getRtkCommand,
  isRtkInstalled,
  resolveRepoAsset,
  ensureUserBinInPath,
  isCommandAvailable,
  detectPythonOrDefault,
  normalizeCommand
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
  encryptSecret,
  decryptSecret,
  isEncrypted,
  isLegacyV1,
  maskSecret,
  getVaultKey,
  resetVaultKeyCache
} from './crypto_vault.js';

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
}

export interface KernelRebuildFtsResult {
  readonly rebuilt: boolean;
  readonly reason?: string;
  readonly tables: string[];
}

export interface KernelDbFacade {
  DB_PATH: string;
  getConnection(dbPath?: string | null, loadVector?: boolean): SqliteDatabase;
  get_connection(dbPath?: string | null, loadVector?: boolean): SqliteDatabase;
  getDb(dbPath?: string | null, loadVector?: boolean): SqliteDatabase;
  openRawConnection(dbPath: string, options?: KernelOpenRawConnectionOptions): SqliteDatabase;
  hasFts5Support(conn: Partial<dbSchemaModule.DbSchemaConnection> | null | undefined): boolean;
  has_fts5_support(conn: Partial<dbSchemaModule.DbSchemaConnection> | null | undefined): boolean;
  sanitizeFts5Query(input: unknown): string;
  sanitize_fts5_query(input: unknown): string;
  setupSchema(conn: dbSchemaModule.DbSchemaConnection): dbSchemaModule.DbSchemaConnection;
  setup_schema(conn: dbSchemaModule.DbSchemaConnection): dbSchemaModule.DbSchemaConnection;
  ensureSchema(conn: dbSchemaModule.DbSchemaConnection): void;
  ensure_schema(conn: dbSchemaModule.DbSchemaConnection): void;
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
  encryptSecret(plaintext: unknown): string;
  decryptSecret(value: unknown): string;
  isEncrypted(value: unknown): boolean;
  maskSecret(value: unknown, visibleCount?: number): string;
  getVaultKey(): Buffer;
  resetVaultKeyCache(): void;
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
    relativePath: 'dist/src/sqlite_driver.js',
    summary: 'Synchronous node:sqlite driver wrapper exposing prepared statements and transactions.'
  },
  config_access: {
    id: 'config_access',
    layer: KERNEL_LAYER,
    relativePath: 'dist/src/config_access.js',
    summary: 'Layout-tolerant configuration loader and secret-decrypting environment seeding.'
  },
  crypto_vault: {
    id: 'crypto_vault',
    layer: KERNEL_LAYER,
    relativePath: 'dist/src/crypto_vault.js',
    summary: 'AES-256-GCM symmetric credential encryption and masking vault.'
  },
  circuit_breaker: {
    id: 'circuit_breaker',
    layer: KERNEL_LAYER,
    relativePath: 'dist/src/circuit_breaker.js',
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
