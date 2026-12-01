/**
 * src/docs_freshness.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { DocFreshnessStatus, DocFreshnessEntry, DocsDriftReport } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  MAX_FILES, REPO_ROOT, collectDocsDrift
} = kernel.docsFreshness;
