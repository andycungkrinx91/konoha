/**
 * src/skill_package_resolver.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

export type SkillPackageInfo = DomainApi.skillPackageResolver.SkillPackageInfo;
export type SkillPackageSkipped = DomainApi.skillPackageResolver.SkillPackageSkipped;
export type ReadSkillPackageResult = DomainApi.skillPackageResolver.ReadSkillPackageResult;

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  SCOPE,
  NAME_PREFIX,
  readSkillPackage,
  resolveSkillPackages,
  getSkillPackageDirs
} = domain.skillPackageResolver;
