/**
 * src/agent_contract.ts — thin re-export delegating to `@konoha/domain/agent_contract`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

const agentContractExports: typeof DomainApi.agentContract = loadWorkspacePackage<typeof DomainApi.agentContract>(
  '@konoha/domain/agent_contract',
  'domain'
);

export = agentContractExports;
