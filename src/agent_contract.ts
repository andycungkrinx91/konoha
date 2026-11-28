/**
 * src/agent_contract.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

const agentContractExports: typeof DomainApi.agentContract = loadWorkspacePackage<typeof DomainApi>(
  '@konoha/domain',
  'domain'
).agentContract;

export = agentContractExports;
