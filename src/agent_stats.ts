#!/usr/bin/env node
/**
 * src/agent_stats.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

export type AgentStatBucket = DomainApi.agentStats.AgentStatBucket;
export type AgentStatsResult = DomainApi.agentStats.AgentStatsResult;
export type PruneAgentStatsResult = DomainApi.agentStats.PruneAgentStatsResult;

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  getAgentStats,
  computeStats,
  normalizeAgentName,
  pruneAgentStats
} = domain.agentStats;
