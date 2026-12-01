/**
 * src/memory_provider_adapter.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

export type GBrainAdapterOptions = DomainApi.memoryProviderAdapter.GBrainAdapterOptions;
export type MemoryProviderFactoryOptions = DomainApi.memoryProviderAdapter.MemoryProviderFactoryOptions;

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  MemoryProviderAdapter,
  NativeSqliteMemoryProvider,
  GBrainMemoryAdapter,
  getMemoryProvider
} = domain.memoryProviderAdapter;
