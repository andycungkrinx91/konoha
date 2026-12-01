/**
 * src/soul_sync.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

export type SoulSyncOptions = DomainApi.soulSync.SoulSyncOptions;
export type SoulSyncResult = DomainApi.soulSync.SoulSyncResult;

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  backupOnce,
  resolveSoulSource,
  syncSoulAcrossClients
} = domain.soulSync;
