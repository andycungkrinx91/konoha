/**
 * src/vector_search.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  EMBED_MODEL_REPO, EmbeddingRuntimeUnavailableError, RERANK_MODEL_REPO,
  _EMBED_CACHE, backfillAllEmbeddings, chunkDocument,
  cosineSimilarity, embedBatch, embedText,
  enableLoadExtensionSafe, enable_load_extension_safe, ensureVectorExtension,
  findSkillHybrid, findSkillSemantic, getEmbedPipeline,
  getPlatformAssetInfo, getPlatformTag, getRerankPipeline,
  getRuntimeStatus, getVendorDir, hashNormalizedText,
  indexSingleSkillChunks, initVectorTableIfSupported, isSemanticSearchEnabled,
  loadVectorExtension, makeEmbedCacheKey, normalizeForEmbedding,
  reciprocalRankFusion, rerank, resetPipelinesForTest,
  scanNearestChunks, searchChunksRAG
} = kernel.vectorSearch;
