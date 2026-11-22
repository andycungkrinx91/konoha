/**
 * MCP tool manifest boundary, implemented by `src/mcp/manifest.js`.
 *
 * The manifest is resolved from several candidate locations because an
 * installed tree, a repo checkout and a mirrored `~/.konoha` copy disagree on
 * where it lives. Consumers ask for a loaded manifest instead of reimplementing
 * that candidate search.
 */
export interface ToolDefinition {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: Record<string, unknown>;
  readonly [key: string]: unknown;
}

export interface ToolManifest {
  readonly protocol_versions: string[];
  readonly tools: ToolDefinition[];
}

export interface ToolRegistryPort {
  loadManifest(): ToolManifest;
}
