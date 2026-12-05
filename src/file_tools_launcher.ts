/**
 * src/file_tools_launcher.ts — thin re-export delegating to `@konoha/mcp-server`.
 */

import type * as McpServerApi from '@konoha/mcp-server';
import { loadWorkspacePackage } from './workspace_pkg';

const launcherExports: typeof McpServerApi.fileToolsLauncher = loadWorkspacePackage<typeof McpServerApi>(
  '@konoha/mcp-server',
  'apps/mcp-server'
).fileToolsLauncher;

if (require.main === module && typeof launcherExports.main === 'function') {
  launcherExports.main();
}

export = launcherExports;
