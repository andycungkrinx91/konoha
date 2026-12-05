/**
 * src/server.ts — thin re-export delegating to `@konoha/mcp-server`.
 */

import type * as McpServerApi from '@konoha/mcp-server';
import { loadWorkspacePackage } from './workspace_pkg';

const serverExports: typeof McpServerApi.server = loadWorkspacePackage<typeof McpServerApi>(
  '@konoha/mcp-server',
  'apps/mcp-server'
).server;

if (require.main === module && typeof serverExports.runCli === 'function') {
  serverExports.runCli();
}

export = serverExports;
