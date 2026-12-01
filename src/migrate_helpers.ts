/**
 * src/migrate_helpers.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

export type MigrateDbStatement = DomainApi.migrateHelpers.MigrateDbStatement;
export type MigrateDbConnection = DomainApi.migrateHelpers.MigrateDbConnection;
export type AgentSeedRecord = DomainApi.migrateHelpers.AgentSeedRecord;
export type ParsedMigrationCliArgs = DomainApi.migrateHelpers.ParsedMigrationCliArgs;
export type LegacyNormalizationResult = DomainApi.migrateHelpers.LegacyNormalizationResult;
export type SkillSourceProvenance = DomainApi.migrateHelpers.SkillSourceProvenance;

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  seedAgents,
  extractTagsFromFrontmatter,
  extractTagsFromFilename,
  shieldPromptInjection,
  optimizeContent,
  printSummary,
  hasSkillFiles,
  autoDetectSkills,
  parseCliArgs,
  normalizeLegacySkillNames,
  verifyRequiredSkills,
  resolveCandidateSkillRoots,
  parseCyberSkillFrontmatter,
  isSafeExternalSkillFile,
  classifySkillSourceProvenance
} = domain.migrateHelpers;
