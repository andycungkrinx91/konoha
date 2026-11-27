/**
 * src/hf_cache_resolver.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  SEMANTIC_SEARCH_ENV, configureHfEnv, dirHasModelArtifacts,
  hasCachedRepoFiles, isHfOffline, isSemanticSearchEnabled,
  resolveCacheSearchDirs, resolveCachedRepoLocation, resolveDefaultPackageCacheDir,
  resolveHfCacheOverride, resolveHubSnapshotDir, resolveStandardHfHubCacheDir
} = kernel.hfCacheResolver;
