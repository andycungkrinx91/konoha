/**
 * src/langgraph_checkpointer.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

export type PutCheckpointSyncInput = DomainApi.langgraphCheckpointer.PutCheckpointSyncInput;
export type PutCheckpointSyncResult = DomainApi.langgraphCheckpointer.PutCheckpointSyncResult;
export type SyncCheckpointResult = DomainApi.langgraphCheckpointer.SyncCheckpointResult;

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const { KonohaCheckpointSaver } = domain.langgraphCheckpointer;
