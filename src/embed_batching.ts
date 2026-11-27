/**
 * src/embed_batching.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  EMBED_CHARS_PER_TOKEN, hashNormalizedText, makeEmbedCacheKey,
  normalizeForEmbedding, planEmbedBatches
} = kernel.embedBatching;
