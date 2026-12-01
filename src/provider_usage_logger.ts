/**
 * src/provider_usage_logger.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { ProviderUsageEvent, RecordProviderUsageResult } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  PROVIDER_USAGE_SOURCES, recordProviderUsage
} = kernel.providerUsageLogger;
