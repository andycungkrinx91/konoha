/**
 * src/vector_extension.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { VectorConnectionLike } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  SQLITE_VECTOR_VERSION, VECTOR_DIMENSION, enableLoadExtensionSafe,
  ensureVectorExtension, getPlatformAssetInfo, getPlatformTag,
  getVendorDir, initVectorTableIfSupported, loadVectorExtension
} = kernel.vectorExtension;
