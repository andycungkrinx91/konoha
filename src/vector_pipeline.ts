/**
 * src/vector_pipeline.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { EmbedBatchOptions, RerankOptions, RerankDocInput, EmbedMiss } from '@konoha/kernel';

export type EmbeddingRuntimeUnavailableError = KernelApi.EmbeddingRuntimeUnavailableError;

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  DEFAULT_EMBED_BATCH_SIZE, DEFAULT_EMBED_MAX_LENGTH, DEFAULT_RERANK_BATCH_SIZE,
  DEFAULT_RERANK_MAX_LENGTH, EMBED_DIM, EMBED_MODEL_REPO,
  EmbeddingRuntimeUnavailableError, RERANK_MODEL_REPO, SEMANTIC_SEARCH_ENV,
  _EMBED_CACHE, _MAX_EMBED_CACHE, cosineSimilarity,
  embedBatch, embedText, embedThreadCount,
  formatCodeForRerank, getBundledModelsDir, getEmbedPipeline, getRerankPipeline,
  getRuntimeStatus, hashNormalizedText, isSemanticCapable,
  isSemanticSearchEnabled, makeEmbedCacheKey, normalizeForEmbedding,
  rerank, resetPipelinesForTest
} = kernel.vectorPipeline;
