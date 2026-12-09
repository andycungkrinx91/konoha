/**
 * Single loader for the installed MCP tool manifest.
 *
 * Both file_tools_router.js and arg_validation.js need it and cannot require
 * each other, so the candidate search lives here instead of being copied.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

export interface McpToolManifest {
  protocol_versions: string[];
  tools: unknown[];
  [key: string]: unknown;
}

export function loadManifest(): McpToolManifest {
  const pkgRoot = (require('@konoha/kernel') as { resolvePackageRoot: (d: string) => string }).resolvePackageRoot(__dirname);
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  const konohaHome = process.env.KONOHA_HOME ? path.resolve(process.env.KONOHA_HOME) : path.join(home, '.konoha');
  const candidates = [
    path.resolve(__dirname, '..', '..', '..', 'src', 'mcp_tool_manifest.json'),
    path.join(pkgRoot, 'src', 'mcp_tool_manifest.json'),
    path.join(pkgRoot, 'mcp_tool_manifest.json'),
    path.join(konohaHome, 'mcp_tool_manifest.json'),
    path.join(__dirname, '..', 'mcp_tool_manifest.json')
  ];
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    try {
      return JSON.parse(fs.readFileSync(candidate, 'utf8')) as McpToolManifest;
    } catch {
      /* unreadable candidate: fall through to the next one */
    }
  }
  return { protocol_versions: ['2024-11-05'], tools: [] };
}
