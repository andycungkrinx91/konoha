/**
 * src/embed_diagnostics.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { EmbedFailureRule, EmbedFailure } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  RULES, classifyEmbedFailure, formatEmbedFailure
} = kernel.embedDiagnostics;
