/**
 * @konoha/kernel — ADR-0001 kernel infrastructure facade and lazy module loaders.
 *
 * Layer: kernel — allowed dependencies: contracts, primitives.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as circuitBreakerModule from './circuit_breaker.js';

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
  getConnection(dbPath?: string | null, ensureSchemaFlag?: boolean): KernelSqlConnection;
  getDb(dbPath?: string | null, ensureSchemaFlag?: boolean): KernelSqlConnection;
  openRawConnection(dbPath?: string | null, options?: { fileMustExist?: boolean }): KernelSqlConnection;
  hasFts5Support(): boolean;
  sanitizeFts5Query(input: unknown): string;
  setupSchema(conn: KernelSqlConnection): void;
  ensureSchema(conn: KernelSqlConnection): void;
  backupDatabase(targetPath?: string): KernelBackupResult;
  rebuildAllFts(dbPath?: string | null): KernelRebuildFtsResult;
  validateCanonicalSchema(conn: KernelSqlConnection): unknown;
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
  filename: string,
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
  applyConfigEnv(options?: Record<string, unknown>): unknown;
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
    relativePath: 'src/db.js',
    summary: 'Canonical SQLite database lifecycle, schema management, FTS5 helpers, and backup.'
  },
  sqlite_driver: {
    id: 'sqlite_driver',
    layer: KERNEL_LAYER,
    relativePath: 'src/sqlite_driver.js',
    summary: 'Synchronous node:sqlite driver wrapper exposing prepared statements and transactions.'
  },
  config_access: {
    id: 'config_access',
    layer: KERNEL_LAYER,
    relativePath: 'src/config_access.js',
    summary: 'Layout-tolerant configuration loader and secret-decrypting environment seeding.'
  },
  crypto_vault: {
    id: 'crypto_vault',
    layer: KERNEL_LAYER,
    relativePath: 'src/crypto_vault.js',
    summary: 'AES-256-GCM symmetric credential encryption and masking vault.'
  },
  circuit_breaker: {
    id: 'circuit_breaker',
    layer: KERNEL_LAYER,
    relativePath: 'src/circuit_breaker.js',
    summary: 'Resilience circuit breaker registry for external services and subagent calls.'
  }
});

/** Resolve the Konoha repository root from source or compiled dist locations. */
export function resolveKernelRepoRoot(startDir: string = __dirname): string {
  let cursor = path.resolve(startDir);
  for (let depth = 0; depth < 8; depth += 1) {
    if (
      fs.existsSync(path.join(cursor, 'package.json')) &&
      fs.existsSync(path.join(cursor, 'pnpm-workspace.yaml')) &&
      fs.existsSync(path.join(cursor, 'src'))
    ) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return path.resolve(startDir, '..', '..', '..');
}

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
