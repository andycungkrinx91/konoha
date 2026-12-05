/**
 * src/code_intel/walker.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

export type { WalkOptions, WalkedFileEntry, WalkSkippedEntry, WalkResult } from '@konoha/domain';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const { walk, walkAsync } = domain.codeIntelWalker;
