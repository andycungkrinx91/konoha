/**
 * packages/kernel/src/mcp_tool_names.ts — MCP tool-name registry.
 *
 * `src/mcp_tool_manifest.json` is the source of truth; names are resolved at runtime
 * so call sites and SQL never repeat the literals.
 */
'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import { resolveKernelRepoRoot, resolvePackageRoot } from './host_module_loader.js';

/** Tools that execute asynchronously via the LangGraph workflow scheduler. */
export const WORKFLOW_GRAPH_TOOLS: readonly string[] = Object.freeze(['sannin']);

let cachedToolNames: string[] | null = null;

function manifestCandidatesForRoot(root: string): string[] {
  return [
    path.join(root, 'src', 'mcp_tool_manifest.json'),
    path.join(root, 'dist', 'src', 'mcp_tool_manifest.json'),
    path.join(root, 'mcp_tool_manifest.json')
  ];
}

/** Canonical MCP tool names declared by the shipped manifest. */
export function getCanonicalMcpToolNames(rootOverride?: string): string[] {
  if (!rootOverride && cachedToolNames) return cachedToolNames;
  const candidates = rootOverride
    ? manifestCandidatesForRoot(rootOverride)
    : [...new Set([
        ...manifestCandidatesForRoot(resolveKernelRepoRoot(__dirname)),
        ...manifestCandidatesForRoot(resolvePackageRoot(__dirname))
      ])];
  for (const manifestPath of candidates) {
    try {
      if (!fs.existsSync(manifestPath)) continue;
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { tools?: Array<{ name?: string }> };
      if (Array.isArray(parsed.tools) && parsed.tools.length > 0) {
        const names = parsed.tools.map((t) => String(t.name || '').trim()).filter(Boolean);
        if (!rootOverride) cachedToolNames = names;
        return names;
      }
    } catch { /* try the next candidate */ }
  }
  if (!rootOverride) cachedToolNames = [];
  return [];
}

/**
 * Resolve a manifest tool name by its suffix, e.g. `_grep` for the grep tool.
 *
 * Never returns an empty string: an unresolved name silently removes the tool from
 * the advertised MCP surface and from the savings SQL, so both failure modes throw
 * with the manifest locations instead.
 */
export function resolveMcpToolNameBySuffix(suffix: string, rootOverride?: string): string {
  const names = getCanonicalMcpToolNames(rootOverride);
  if (names.length === 0) {
    throw new Error(
      `MCP tool manifest not found or empty (suffix "${suffix}"); looked in ` +
      (rootOverride
        ? manifestCandidatesForRoot(rootOverride).join(', ')
        : [...manifestCandidatesForRoot(resolveKernelRepoRoot(__dirname)), ...manifestCandidatesForRoot(resolvePackageRoot(__dirname))].join(', '))
    );
  }
  const match = names.find((name) => name.endsWith(suffix));
  if (!match) {
    throw new Error(`No MCP tool name ends with suffix "${suffix}" (manifest declares ${names.length} tools)`);
  }
  return match;
}
