/**
 * src/code_intel/lsp_client.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

export type {
  LspPosition,
  LspRange,
  LspLocationLike,
  NormalizedLocation,
  LspTaggedError,
  LspPendingEntry,
  LspClientOptions,
  LspRequestOptions,
  IncomingCallItem
} from '@konoha/domain';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  LspClient,
  _encodeJsonRpc,
  _safeUriToRelPath
} = domain.codeIntelLspClient;
