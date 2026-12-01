/**
 * src/skill_authorization.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

export type SkillClassification = DomainApi.skillAuthorization.SkillClassification;
export type AuthorizeSkillParams = DomainApi.skillAuthorization.AuthorizeSkillParams;
export type AuthorizeSkillResult = DomainApi.skillAuthorization.AuthorizeSkillResult;
export type AuthorizationDeniedPayload = DomainApi.skillAuthorization.AuthorizationDeniedPayload;
export type SkillQueryConnLike = DomainApi.skillAuthorization.SkillQueryConnLike;

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  SKILL_AUTHORIZATION_DENIED,
  LAB_DB_ISOLATION_VIOLATION,
  RED_SKILLS,
  RED_SKILL_ROOTS,
  RED_MODE_AGENTS,
  RED_SKILL_PREFIXES,
  RED_SKILL_TAGS,
  classifySkill,
  authorizeSkillAccess,
  authorizationDeniedResult,
  lookupSkillTags,
  findUnauthorizedSkill,
  getMainDbPath,
  getLabDbDir,
  isLabDbPath,
  assertLabDbPath
} = domain.skillAuthorization;
