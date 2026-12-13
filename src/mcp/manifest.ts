/**
 * Single loader for the installed MCP tool manifest.
 *
 * Both file_tools_router.js and arg_validation.js need it and cannot require
 * each other, so the candidate search lives here instead of being copied.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

export interface ManifestToolEntry {
  name: string;
  inputSchema?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface McpToolManifest {
  protocol_versions: string[];
  tools: ManifestToolEntry[];
  [key: string]: unknown;
}

let _cachedKey: string | null = null;
let _cachedManifest: McpToolManifest | null = null;
let _cachedToolMap: Map<string, ManifestToolEntry> | null = null;

function _indexTools(manifest: McpToolManifest): Map<string, ManifestToolEntry> {
  const map = new Map<string, ManifestToolEntry>();
  if (Array.isArray(manifest.tools)) {
    for (const tool of manifest.tools) {
      if (tool && typeof tool.name === 'string') {
        map.set(tool.name, tool);
      }
    }
  }
  return map;
}

function _readManifestFromDisk(): McpToolManifest {
  const errors: string[] = [];
  const fastLocal = path.resolve(__dirname, '..', '..', '..', 'src', 'mcp_tool_manifest.json');
  const fastSibling = path.join(__dirname, '..', 'mcp_tool_manifest.json');
  for (const candidate of [fastLocal, fastSibling]) {
    if (!fs.existsSync(candidate)) continue;
    try {
      return JSON.parse(fs.readFileSync(candidate, 'utf8')) as McpToolManifest;
    } catch (err) {
      errors.push(`${candidate}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const wsPkgJs = path.join(__dirname, '..', 'workspace_pkg.js');
  const wsPkgTs = path.join(__dirname, '..', 'workspace_pkg.ts');
  let pkgRoot = path.resolve(__dirname, '..', '..', '..');
  if (fs.existsSync(wsPkgJs) || fs.existsSync(wsPkgTs)) {
    const { loadWorkspacePackage } = require('../workspace_pkg') as typeof import('../workspace_pkg');
    const { resolvePackageRoot } = loadWorkspacePackage<{ resolvePackageRoot: (d: string) => string }>(
      '@konoha/kernel/host_module_loader',
      'kernel'
    );
    pkgRoot = resolvePackageRoot(__dirname);
  }
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  const konohaHome = process.env.KONOHA_HOME ? path.resolve(process.env.KONOHA_HOME) : path.join(home, '.konoha');
  const candidates = [
    path.join(pkgRoot, 'src', 'mcp_tool_manifest.json'),
    path.join(pkgRoot, 'mcp_tool_manifest.json'),
    path.join(konohaHome, 'mcp_tool_manifest.json')
  ];
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    try {
      return JSON.parse(fs.readFileSync(candidate, 'utf8')) as McpToolManifest;
    } catch (err) {
      errors.push(`${candidate}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (errors.length > 0) {
    console.warn(`[mcp/manifest] Failed to load manifest candidate(s): ${errors.join('; ')}`);
  }
  return { protocol_versions: ['2024-11-05'], tools: [] };
}

export function loadManifest(): McpToolManifest {
  const cacheKey = `${process.env.KONOHA_HOME || ''}|${process.env.HOME || ''}|${process.env.USERPROFILE || ''}`;
  if (_cachedManifest && _cachedKey === cacheKey) {
    return _cachedManifest;
  }
  const parsed = _readManifestFromDisk();
  _cachedKey = cacheKey;
  _cachedManifest = parsed;
  _cachedToolMap = _indexTools(parsed);
  return parsed;
}

export function getToolEntry(name: string): ManifestToolEntry | undefined {
  loadManifest();
  return _cachedToolMap?.get(name);
}
