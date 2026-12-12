/**
 * @konoha/domain/vault — Phase 3 Zero-Leakage Credential Vault Broker, Policy,
 * Allowlist Child Environment, SSRF/DNS Guard, and Cross-OS Ephemeral Injectors.
 */

'use strict';

export { buildVaultChildEnv, sanitizeUserEnvOverrides } from './env.js';
export {
  ipv4ToInt,
  matchesIpv4Cidr,
  extractTargetHost,
  hostMatchesPattern,
  isHostAllowed,
  classifyResolvedIp,
  isCloudMetadataTarget,
  validateHttpTargetUrl
} from './ssrf.js';
export type {
  DnsLookupEntry,
  DnsLookupFn,
  ResolvedIpClass,
  HttpTargetValidationResult
} from './ssrf.js';
export { globMatchesSafe, evaluateVaultPolicy } from './policy.js';
export type {
  VaultPolicyRequest,
  VaultPolicyOptions,
  VaultPolicyDecision
} from './policy.js';
export { executeHttpVaultRequest } from './http_injector.js';
export type {
  VaultFetchImpl,
  HttpInjectorOptions,
  InjectorExecResult
} from './http_injector.js';
export {
  createEphemeralWorkspace,
  defaultVaultSpawnRunner,
  executeVaultInjection
} from './injectors.js';
export type {
  VaultSpawnSpec,
  VaultSpawnRunner,
  EphemeralWorkspace,
  VaultInjectorOptions
} from './injectors.js';
export { extractPayloadSecrets, runVaultBroker } from './broker.js';
export type {
  VaultHitlContext,
  VaultHitlApprover,
  VaultBrokerOptions
} from './broker.js';
