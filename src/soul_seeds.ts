/**
 * src/soul_seeds.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

export type SoulArchetypeSeed = DomainApi.soulSeeds.SoulArchetypeSeed;
export type SqliteStatementLike = DomainApi.soulSeeds.SqliteStatementLike;
export type SqliteConnectionLike = DomainApi.soulSeeds.SqliteConnectionLike;

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  SOUL_ARCHETYPE_SEED,
  seedSoulArchetypes
} = domain.soulSeeds;
