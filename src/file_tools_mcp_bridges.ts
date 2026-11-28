/**
 * src/file_tools_mcp_bridges.ts — thin re-export delegating to `@konoha/mcp-server`.
 */

import type * as McpServerApi from '@konoha/mcp-server';
import { loadWorkspacePackage } from './workspace_pkg';

const bridgeExports: typeof McpServerApi.fileToolsMcpBridges = loadWorkspacePackage<typeof McpServerApi>(
  '@konoha/mcp-server',
  'apps/mcp-server'
).fileToolsMcpBridges;

export = bridgeExports;
