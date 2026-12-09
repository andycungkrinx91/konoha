/**
 * src/file_tools_launcher.ts — thin re-export delegating to `@konoha/mcp-server/file_tools_launcher`.
 */

import type * as McpServerApi from '@konoha/mcp-server';
import { loadWorkspacePackage } from './workspace_pkg';

const launcherExports: typeof McpServerApi.fileToolsLauncher = loadWorkspacePackage<typeof McpServerApi.fileToolsLauncher>(
  '@konoha/mcp-server/file_tools_launcher',
  'apps/mcp-server'
);

if (require.main === module && typeof launcherExports.main === 'function') {
  launcherExports.main();
}

export = launcherExports;
