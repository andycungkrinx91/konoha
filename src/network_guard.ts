/**
 * src/network_guard.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { IpClassification, SafeUrlValidation, ValidateUrlOptions } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  MAX_HTTP_RESPONSE_BYTES, MAX_SSRF_REDIRECT_HOPS, classifyIpAddress,
  createSsrfSafeLookup, httpGetWithSsrfProtection, isLoopbackHost,
  normalizeHostname, validateSafeHttpUrl
} = kernel.networkGuard;
