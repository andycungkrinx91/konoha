/**
 * src/code_intel/vector_cache.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

export type {
  VectorSlabMeta,
  VectorSlab,
  ScoredCandidate,
  VectorCacheStatementLike,
  VectorCacheConnLike,
  ExcludeSetLike,
  VectorSearchOptions
} from '@konoha/domain';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  VECTOR_SLAB_MAX_ROOTS,
  VECTOR_SLAB_MAX_CHUNKS_PER_ROOT,
  VECTOR_SLAB_MAX_BYTES,
  VECTOR_SCAN_PAGE_SIZE,
  _vectorSlabs,
  invalidateVectorSlab,
  getVectorSlab,
  searchVectorCandidates
} = domain.codeIntelVectorCache;
