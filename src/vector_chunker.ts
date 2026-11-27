/**
 * src/vector_chunker.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { ChunkAccumulatorOptions } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  accumulateParagraphs, chunkDocument, partitionSections,
  reciprocalRankFusion, splitLongBlock
} = kernel.vectorChunker;
