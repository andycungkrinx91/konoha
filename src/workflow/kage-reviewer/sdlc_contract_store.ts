/**
 * src/workflow/kage-reviewer/sdlc_contract_store.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  CONTRACT_JSONL_NAME,
  CONTRACT_SCHEMA_VERSION,
  ensureContractsTable,
  getContracts,
  getLatestContract,
  getLatestPlanFromContract,
  readContractJsonlRecords,
  recordContract,
  writeContractJsonlRecord,
  writeFinalReportContract,
  writePlanContract
} = domain.workflowKageSdlcContractStore;
