/**
 * src/chunin_knowledge_ddl.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { SqliteExecConnectionLike } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  CHUNIN_KNOWLEDGE_TABLE,
  CHUNIN_KNOWLEDGE_FTS,
  CHUNIN_KNOWLEDGE_V11_DDL,
  CHUNIN_KNOWLEDGE_COLUMNS,
  applyChuninKnowledgeSchema
} = kernel;
