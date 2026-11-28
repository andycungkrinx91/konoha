/**
 * src/file_tools_mcp.ts — thin re-export delegating to `@konoha/mcp-server`.
 */

import type * as McpServerApi from '@konoha/mcp-server';
import { loadWorkspacePackage } from './workspace_pkg';

const mcpExports: typeof McpServerApi.fileToolsMcp = loadWorkspacePackage<typeof McpServerApi>(
  '@konoha/mcp-server',
  'apps/mcp-server'
).fileToolsMcp;

if (require.main === module && typeof mcpExports.main === 'function') {
  mcpExports.main();
}

export = mcpExports;
