/**
 * src/file_tools_mcp.ts — thin re-export delegating to `@konoha/mcp-server/file_tools_mcp`.
 */

import type * as McpServerApi from '@konoha/mcp-server';
import { loadWorkspacePackage } from './workspace_pkg';

const mcpExports: typeof McpServerApi.fileToolsMcp = loadWorkspacePackage<typeof McpServerApi.fileToolsMcp>(
  '@konoha/mcp-server/file_tools_mcp',
  'apps/mcp-server'
);

if (require.main === module && typeof mcpExports.main === 'function') {
  mcpExports.main();
}

export = mcpExports;
