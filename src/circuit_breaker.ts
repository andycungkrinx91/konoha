/**
 * src/circuit_breaker.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { CircuitStateValue, CircuitStatus } from '@konoha/kernel';
export type CircuitBreaker = KernelApi.CircuitBreaker;
export type CircuitBreakerRegistry = KernelApi.CircuitBreakerRegistry;

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  CircuitState,
  CircuitBreaker,
  CircuitBreakerRegistry,
  globalCircuitRegistry
} = kernel;
