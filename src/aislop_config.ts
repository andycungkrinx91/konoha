/**
 * src/aislop_config.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { SupportedAislopClient, ClientAislopPaths, AislopNormalizedConfig, ResolvedAislopConfig } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  DEFAULT_GLOBAL_AISLOP_EXCLUDES, DEFAULT_GLOBAL_AISLOP_IGNORE_PATTERNS, buildClientAislopEnv,
  buildDefaultAislopConfigYaml, buildDefaultAislopIgnoreContent, ensureClientAislopConfig,
  getClientAislopPaths, normalizeAislopClient, normalizeAislopConfigObject,
  readIgnorePatternsFile, resolveClientAislopConfig
} = kernel.aislopConfig;
