/**
 * src/db_agents.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { AgentDbRecord } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  autoMigrateYamlToDb, auto_migrate_yaml_to_db, bulkImportAgents,
  bulk_import_agents, deleteAgent, delete_agent,
  getDbConnection, get_db_connection, importYamlToDb,
  import_yaml_to_db, listAgents, list_agents,
  syncDbToYaml, sync_db_to_yaml, upsertAgent,
  upsert_agent
} = kernel.dbAgents;
