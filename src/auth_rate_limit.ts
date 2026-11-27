/**
 * src/auth_rate_limit.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { RateLimitVerdict } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  RATE_LIMIT_IDLE_MS, RATE_LIMIT_MAX_ENTRIES, checkLoginRateLimit,
  getLoginRateLimitSize, recordLoginFailure, resetLoginRateLimit
} = kernel.authRateLimit;
