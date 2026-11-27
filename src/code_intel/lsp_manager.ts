/**
 * src/code_intel/lsp_manager.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

export type {
  LspCommandSpecInput,
  LspManagerOptions,
  AcquireClientOptions,
  ServerSpecSuccess,
  ServerSpecFailure,
  ServerSpecResult,
  AcquireClientResult,
  AnchorSymbolLike,
  LspPoolEntry
} from '@konoha/domain';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  LspManager,
  defaultManager,
  _findExecutable
} = domain.codeIntelLspManager;
