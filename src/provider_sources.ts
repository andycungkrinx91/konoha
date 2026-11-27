/**
 * src/provider_sources.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { DiscoveredModelEntry, ParsedModelsPayload, ProbeEndpointOptions } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  PROBE_TIMEOUT_MS, findCredentialLeaks, isLoopbackHost,
  parseModelsPayload, probeOpenAiCompatibleEndpoint
} = kernel.providerSources;
