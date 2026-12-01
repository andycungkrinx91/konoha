/**
 * src/auth.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { PasswordHashRecord, AuthConfigRecord, AuthSession, AuthenticateResult, PasswordMutationResult, AuthStatusResult } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  authenticate, checkLoginRateLimit, destroyAllSessions,
  destroySession, getAuthConfig, getAuthStatus,
  getLoginRateLimitSize, getSession, hashPassword,
  recordLoginFailure, resetAuthToDefault, resetLoginRateLimit,
  resetPasswordToDefault, resolveBootstrapPassword, setupInitialPassword,
  updatePassword, verifyPasswordHash
} = kernel.auth;
