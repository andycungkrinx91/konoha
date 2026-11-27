'use strict';

import { loadKernel } from '../workspace_bridge.js';

const kernel = loadKernel();

export type { AdditiveColumnSpec } from '@konoha/kernel';

export const {
  CODE_INTELLIGENCE_DDL,
  CODE_INTELLIGENCE_V7_DDL,
  CODE_INTELLIGENCE_FTS_DDL,
  CODE_CHUNKS_CANONICAL_COLUMNS,
  V7_ADDITIVE_COLUMNS,
  applyV7AdditiveColumns,
  hasCanonicalCodeChunksLayout,
  ensureCodeChunksCanonicalLayout,
  ensureCodeChunksFts
} = kernel;
