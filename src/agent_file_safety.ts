/**
 * src/agent_file_safety.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

export type AgentDescriptor = DomainApi.agentFileSafety.AgentDescriptor;
export type ConflictRecord = DomainApi.agentFileSafety.ConflictRecord;
export type SafeWriteOptions = DomainApi.agentFileSafety.SafeWriteOptions;
export type SafeWriteResult = DomainApi.agentFileSafety.SafeWriteResult;
export type RuleSnapshot = DomainApi.agentFileSafety.RuleSnapshot;

const mod = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain').agentFileSafety;

export const AGENT_OWNERSHIP_MARKER: 'generated_by: konoha' = mod.AGENT_OWNERSHIP_MARKER;
export const TOML_OWNERSHIP_MARKER: '# generated_by: konoha' = mod.TOML_OWNERSHIP_MARKER;
export const DEFAULT_ROLE_DESCRIPTIONS: Readonly<Record<string, string>> = mod.DEFAULT_ROLE_DESCRIPTIONS;
export const isReadOnlyAgent: (agent: string | AgentDescriptor | null | undefined) => boolean = mod.isReadOnlyAgent;
export const isRouterAgent: (agent: string | AgentDescriptor | null | undefined) => boolean = mod.isRouterAgent;
export const getRoleDescription: (agent?: AgentDescriptor) => string = mod.getRoleDescription;
export const isKonohaOwnedAgentFile: (filePath: string) => boolean = mod.isKonohaOwnedAgentFile;
export const isKonohaManagedRuleFile: (filePath: string) => boolean = mod.isKonohaManagedRuleFile;
export const listAgentConflicts: (home?: string) => ConflictRecord[] = mod.listAgentConflicts;
export const writeAgentFileSafe: (
  targetPath: string, content: string, agentName: string, options?: SafeWriteOptions
) => SafeWriteResult = mod.writeAgentFileSafe;
export const writeManagedFileSafe: (
  targetPath: string, content: string, options?: SafeWriteOptions
) => SafeWriteResult = mod.writeManagedFileSafe;
export const snapshotNonKonohaRuleFiles: (filePaths: string[] | null | undefined) => RuleSnapshot[] =
  mod.snapshotNonKonohaRuleFiles;
export const restoreNonKonohaRuleFiles: (snapshots: RuleSnapshot[] | null | undefined) => void =
  mod.restoreNonKonohaRuleFiles;
