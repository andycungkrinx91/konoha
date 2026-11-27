/**
 * src/canonical_agents.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { CanonicalNinjaDescriptor, CanonicalAgentDefinition } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  FALLBACK_AGENT_NAMES,
  CANONICAL_NINJAS,
  CANONICAL_AGENT_NAMES,
  CANONICAL_AGENT_SET,
  RESIDENT_SUPERVISOR_AGENTS,
  RESIDENT_SUPERVISOR_SET,
  ADVISOR_AGENT_DEFINITION,
  getAdvisorAgentDefinition,
  isResidentSupervisorAgent,
  getDeployableAgentNames,
  getDeployableAgents,
  normalizeAgentName,
  getCanonicalAgentNames,
  isCanonicalAgent,
  getCanonicalAgent,
  getCanonicalIdentitySkills,
  resetCanonicalAgentCache
} = kernel;
