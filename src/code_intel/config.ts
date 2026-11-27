/**
 * src/code_intel/config.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  EXCLUDED_DIRS,
  EXCLUDED_EXTENSIONS,
  MAX_FILE_BYTES,
  MAX_FILES_PER_ROOT,
  MAX_SYMBOLS_PER_FILE,
  MAX_REFS_PER_FILE,
  CHUNK_MAX_LINES,
  CHUNK_MAX_CHARS,
  CHUNK_OVERLAP_LINES,
  CHUNK_TOKEN_TARGET,
  CHUNK_TOKEN_MIN,
  CONTENT_KINDS,
  SEARCH_MAX_HITS,
  SEARCH_SNIPPET_MAX_CHARS,
  IMPACT_MAX_DEPTH,
  IMPACT_MAX_NODES,
  EXCLUDED_BASENAMES,
  isExcludedDir,
  isExcludedFile
} = domain.codeIntelConfig;
