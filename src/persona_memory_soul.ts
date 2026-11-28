/**
 * src/persona_memory_soul.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

export type SoulMemoryItem = DomainApi.personaMemorySoul.SoulMemoryItem;
export type SoulProjectProfile = DomainApi.personaMemorySoul.SoulProjectProfile;
export type SoulArchetype = DomainApi.personaMemorySoul.SoulArchetype;
export type SoulTenet = DomainApi.personaMemorySoul.SoulTenet;
export type ParsedSoul = DomainApi.personaMemorySoul.ParsedSoul;
export type GetSoulOptions = DomainApi.personaMemorySoul.GetSoulOptions;

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  UNIVERSAL_ADHD_STANDARD,
  UNIVERSAL_STE100_STANDARD,
  formatMemoriesForPrompt,
  formatProjectContextForPrompt,
  resolveSoulPath,
  parseSoulMarkdown,
  formatSoulBehavior,
  getSoul
} = domain.personaMemorySoul;
