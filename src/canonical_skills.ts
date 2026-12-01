/**
 * src/canonical_skills.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

export type PruneSkillsResult = DomainApi.canonicalSkills.PruneSkillsResult;

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  CANONICAL_SKILL_NAMES,
  KNOWN_EMBEDDED_REFERENCE_SKILLS,
  getEmbeddedReferenceSkills,
  isEmbeddedReference,
  isCanonicalSkill,
  pruneObsoleteStandaloneSkills
} = domain.canonicalSkills;
