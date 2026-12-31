/**
 * @konoha/domain CVE bounded context barrel.
 */

export * from './types.js';
export {
  buildCveChunkTexts,
  createIndexerJob,
  getCveById,
  getCveDatasetStatus,
  hasActiveIndexerJob,
  hasCveFtsTable,
  listCvesByLevel,
  listIndexerJobs,
  listSourceCheckpoints,
  rebuildCveFtsIndex,
  rowToCanonicalRecord,
  searchCvesFts,
  updateIndexerJob,
  upsertCveBatch,
  upsertSourceCheckpoint
} from './store.js';
export {
  normalizeCisaKevRecord,
  normalizeCveV5Record,
  normalizeFirstEpssRecord,
  normalizeNvdRecord,
  normalizeOsvRecord,
  syncAuthoritativeCveSources
} from './sources.js';
export {
  buildCveIndex,
  getCveIndexerDoctor,
  probeCveEmbeddingProvider,
  rebuildCveDerivedIndexes,
  retryFailedCveIndexJobs,
  searchCveVectors
} from './indexer.js';
export {
  buildCveIndexService,
  getCveDatasetStatusService,
  getCveIndexerDiagnostics,
  listCvesByLevelService,
  lookupCve,
  rebuildCveIndex,
  retryCveIndex,
  searchCveHybrid,
  syncCveSources
} from './service.js';
export type {
  CveHybridSearchOptions,
  CveHybridSearchResponse,
  CveListLevelResponse,
  CveLookupResponse
} from './service.js';
