/**
 * src/workflow/kage-reviewer/skill_guardian.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export type GuardianPatternRule = DomainApi.GuardianPatternRule;
export type GuardianFinding = DomainApi.GuardianFinding;
export type GuardianScanResult = DomainApi.GuardianScanResult;

export const {
  DANGEROUS_PATTERNS,
  GUARDIAN_THRESHOLD,
  buildSanitizedEnvironment,
  recordGuardianFindingToKnowledge,
  validateSkillSourceTarget
} = domain.workflowKageSkillGuardian;

export const scanSkillDirectory: (skillDir: string, skillName?: string) => GuardianScanResult =
  domain.workflowKageSkillGuardian.scanSkillDirectory;

export const installSkillWithGuardian: (
  repoUrl: string,
  skillName: string,
  options?: Record<string, unknown>
) => Promise<string> = domain.workflowKageSkillGuardian.installSkillWithGuardian;
