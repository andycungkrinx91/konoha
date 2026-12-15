'use strict';

/**
 * Narrow, exact-expression exceptions for pre-existing dynamic host-loader and
 * compatibility-facade imports in workspace packages (Issue #67).
 *
 * Rules:
 * - No package-wide or wildcard allowlists (`targetPattern` matches the exact AST expression).
 * - Adding a new computed `require()` / `import()` even inside a listed file fails `--enforce`.
 */

import type { WorkspaceSourceException } from './check_workspace_source_boundaries';

const WORKSPACE_SOURCE_EXCEPTIONS: WorkspaceSourceException[] = [
  {
    id: 'EXC-CLI-HOST-LOADER-01',
    sourcePath: 'apps/cli/src/host_loader.ts',
    kind: 'dynamic-require',
    targetPattern: 'resolved',
    rationale: 'Resolves host bin/lib modules across monorepo dev, dist, and deployed tarball layouts.',
    owner: '@anbu',
    removalCondition: 'Remove once @konoha/cli bundles or statically imports all CLI runtime modules.'
  },
  {
    id: 'EXC-CLI-ENTRY-01',
    sourcePath: 'apps/cli/src/index.ts',
    kind: 'dynamic-require',
    targetPattern: 'resolveCliEntrypoint(repoRoot)',
    rationale: 'Dispatches to compiled or source CLI entrypoint resolved from repoRoot.',
    owner: '@anbu',
    removalCondition: 'Remove once CLI entrypoint ships as a single static package export.'
  },
  {
    id: 'EXC-MCP-LAUNCHER-01',
    sourcePath: 'apps/mcp-server/src/file_tools_launcher.ts',
    kind: 'dynamic-require',
    targetPattern: 'MCP_SCRIPT',
    rationale: 'Launches stdio MCP script resolved dynamically at runtime.',
    owner: '@anbu',
    removalCondition: 'Remove once launcher uses static workspace entrypoint import.'
  },
  {
    id: 'EXC-MCP-HOST-LOADER-01',
    sourcePath: 'apps/mcp-server/src/host_loader.ts',
    kind: 'dynamic-require',
    targetPattern: 'localKernel',
    rationale: 'Fallback loader for @konoha/kernel dist path when package symlink is absent in deployed tarball.',
    owner: '@anbu',
    removalCondition: 'Remove once @konoha/kernel is always resolved via Node module graph in deployed installs.'
  },
  {
    id: 'EXC-MCP-HOST-LOADER-02',
    sourcePath: 'apps/mcp-server/src/host_loader.ts',
    kind: 'dynamic-require',
    targetPattern: 'resolved',
    rationale: 'Resolves optional and required host src/ modules for @konoha/mcp-server compatibility facade.',
    owner: '@anbu',
    removalCondition: 'Remove once remaining host src/modules migrate into typed workspace packages.'
  },
  {
    id: 'EXC-MCP-ENTRY-01',
    sourcePath: 'apps/mcp-server/src/index.ts',
    kind: 'dynamic-require',
    targetPattern: 'entrypoint',
    rationale: 'Loads web_server or stdio MCP server entrypoint resolved dynamically by runtime root.',
    owner: '@anbu',
    removalCondition: 'Remove once web and stdio servers are imported statically from workspace packages.'
  },
  {
    id: 'EXC-ADAPTERS-VSCODE-MOCK-01',
    sourcePath: 'packages/adapters/src/bridge/server.ts',
    kind: 'dynamic-require',
    targetPattern: "path.join(__dirname, 'vscode-mock')",
    rationale: 'Standalone bridge daemon loads local vscode-mock shim outside VS Code extension host.',
    owner: '@anbu',
    removalCondition: 'Remove once standalone bridge uses a static conditional import without vscode global mock.'
  },
  {
    id: 'EXC-ADAPTERS-WEBSERVER-01',
    sourcePath: 'packages/adapters/src/http/web_server.ts',
    kind: 'dynamic-require',
    targetPattern: 'candidate',
    rationale: 'Loads optional host web controller modules across dist/src and deployed runtime layouts.',
    owner: '@anbu',
    removalCondition: 'Remove once all web controllers live statically inside @konoha/adapters.'
  },
  {
    id: 'EXC-ADAPTERS-WEBSERVER-02',
    sourcePath: 'packages/adapters/src/http/web_server.ts',
    kind: 'dynamic-import',
    targetPattern: 'pathToFileURL(handlerPath).href',
    rationale: 'Loads built SvelteKit ESM handler.js dynamically from CommonJS web_server runtime.',
    owner: '@jonin',
    removalCondition: 'Retain while web_server (CJS) serves ESM SvelteKit build output.'
  },
  {
    id: 'EXC-ADAPTERS-BARREL-01',
    sourcePath: 'packages/adapters/src/index.ts',
    kind: 'dynamic-require',
    targetPattern: 'resolvedPath',
    rationale: 'Lazy barrel accessor defers adapter submodule loading until accessed.',
    owner: '@kage',
    removalCondition: 'Remove once package consumers migrate to subpath exports.'
  },
  {
    id: 'EXC-ADAPTERS-BRIDGE-01',
    sourcePath: 'packages/adapters/src/workspace_bridge.ts',
    kind: 'dynamic-require',
    targetPattern: 'resolved',
    rationale: 'Cache-aware host module loader bridging @konoha/adapters to remaining root src/ modules.',
    owner: '@anbu',
    removalCondition: 'Remove once remaining host src/ modules are extracted into workspace packages.'
  },
  {
    id: 'EXC-DOMAIN-CYBERPACK-01',
    sourcePath: 'packages/domain/src/cyber_pack.ts',
    kind: 'dynamic-require',
    targetPattern: 'candidate',
    rationale: 'Compatibility fallback probing bin/lib/paths layout for opt-in cyber pack residue sweep.',
    owner: '@akatsuki',
    removalCondition: 'Remove once client skill directory registry lives solely in @konoha/domain.'
  },
  {
    id: 'EXC-DOMAIN-BARREL-01',
    sourcePath: 'packages/domain/src/index.ts',
    kind: 'dynamic-require',
    targetPattern: 'resolvedPath',
    rationale: 'Lazy barrel accessor keeps startup memory and import latency bounded.',
    owner: '@kage',
    removalCondition: 'Remove once package consumers migrate to subpath exports.'
  },
  {
    id: 'EXC-DOMAIN-ADVISOR-01',
    sourcePath: 'packages/domain/src/workflow/kage-reviewer/advisor_monitor.ts',
    kind: 'dynamic-require',
    targetPattern: 'candidate',
    rationale: 'Optional fallback loading structured_judgment across package dist and legacy dist/src paths.',
    owner: '@anbu',
    removalCondition: 'Remove once legacy dist/src mirror fallback is retired.'
  },
  {
    id: 'EXC-DOMAIN-BRIDGE-01',
    sourcePath: 'packages/domain/src/workspace_bridge.ts',
    kind: 'dynamic-require',
    targetPattern: 'pkgName',
    rationale: 'Resolves sibling workspace packages lazily across linked and standalone layouts.',
    owner: '@anbu',
    removalCondition: 'Remove once @konoha/domain uses static workspace imports exclusively.'
  },
  {
    id: 'EXC-DOMAIN-BRIDGE-02',
    sourcePath: 'packages/domain/src/workspace_bridge.ts',
    kind: 'dynamic-require',
    targetPattern: 'distEntry',
    rationale: 'Fallback loader for sibling package dist entry when node_modules symlink is unavailable.',
    owner: '@anbu',
    removalCondition: 'Remove once standalone tarball ships complete workspace resolution.'
  },
  {
    id: 'EXC-DOMAIN-BRIDGE-03',
    sourcePath: 'packages/domain/src/workspace_bridge.ts',
    kind: 'dynamic-require',
    targetPattern: 'resolved',
    rationale: 'Cache-aware host loader bridging @konoha/domain to legacy root src/ modules.',
    owner: '@anbu',
    removalCondition: 'Remove once host src/ modules migrate into workspace packages.'
  },
  {
    id: 'EXC-KERNEL-AISLOP-01',
    sourcePath: 'packages/kernel/src/aislop_scan_runner.ts',
    kind: 'dynamic-import',
    targetPattern: 'pathToFileURL(resolvedIndex).href',
    rationale: 'Loads optional ESM aislop CLI package from resolved node_modules path.',
    owner: '@anbu',
    removalCondition: 'Retain while aislop ships ESM-only entry resolved at runtime.'
  },
  {
    id: 'EXC-KERNEL-CONFIG-01',
    sourcePath: 'packages/kernel/src/config_access.ts',
    kind: 'dynamic-require',
    targetPattern: 'candidate',
    rationale: 'Facade loading bin/lib/config_defaults across dev, flat mirror, and nested layouts (ADR-0001).',
    owner: '@kage',
    removalCondition: 'Remove once config_defaults moves into @konoha/primitives or @konoha/contracts.'
  },
  {
    id: 'EXC-KERNEL-COMPACTION-01',
    sourcePath: 'packages/kernel/src/context_compaction.ts',
    kind: 'dynamic-require',
    targetPattern: 'domainPackage',
    rationale: 'Legacy lazy bridge loading checkpointer from @konoha/domain inside kernel (tracked ADR-0001 debt).',
    owner: '@kage',
    removalCondition: 'Invert via CheckpointerPort in @konoha/contracts and inject from domain/apps.'
  },
  {
    id: 'EXC-KERNEL-COMPACTION-02',
    sourcePath: 'packages/kernel/src/context_compaction.ts',
    kind: 'dynamic-require',
    targetPattern: 'distCandidate',
    rationale: 'Fallback dist path for legacy lazy checkpointer bridge inside context_compaction (tracked ADR-0001 debt).',
    owner: '@kage',
    removalCondition: 'Invert via CheckpointerPort in @konoha/contracts and inject from domain/apps.'
  },
  {
    id: 'EXC-KERNEL-HOST-LOADER-01',
    sourcePath: 'packages/kernel/src/host_module_loader.ts',
    kind: 'dynamic-require',
    targetPattern: 'resolved',
    rationale: 'Core cache-aware CJS host loader used by compatibility facades during v3 migration.',
    owner: '@anbu',
    removalCondition: 'Remove once legacy root src/ modules finish migrating into workspace packages.'
  },
  {
    id: 'EXC-KERNEL-HOST-LOADER-02',
    sourcePath: 'packages/kernel/src/host_module_loader.ts',
    kind: 'dynamic-import',
    targetPattern: 'specifier',
    rationale: 'Core ESM host loader helper for dynamic runtime plugin/CLI imports.',
    owner: '@anbu',
    removalCondition: 'Review when all host ESM imports become static.'
  },
  {
    id: 'EXC-KERNEL-HOST-LOADER-03',
    sourcePath: 'packages/kernel/src/host_module_loader.ts',
    kind: 'dynamic-import',
    targetPattern: 'pathToFileURL(entry).href',
    rationale: 'Core ESM file-URL loader helper for resolved runtime module entry.',
    owner: '@anbu',
    removalCondition: 'Review when all host ESM imports become static.'
  },
  {
    id: 'EXC-KERNEL-HOST-LOADER-04',
    sourcePath: 'packages/kernel/src/host_module_loader.ts',
    kind: 'dynamic-import',
    targetPattern: 'pathToFileURL(resolved).href',
    rationale: 'Core ESM file-URL loader helper for resolved host module path.',
    owner: '@anbu',
    removalCondition: 'Review when all host ESM imports become static.'
  },
  {
    id: 'EXC-KERNEL-BARREL-01',
    sourcePath: 'packages/kernel/src/index.ts',
    kind: 'dynamic-require',
    targetPattern: 'resolvedPath',
    rationale: 'Lazy barrel accessor keeps heavy kernel deps (vector_pipeline, crypto_vault, sqlite_driver) off hot path.',
    owner: '@kage',
    removalCondition: 'Remove once consumers exclusively use package subpath exports.'
  },
  {
    id: 'EXC-KERNEL-PRIMITIVES-BRIDGE-01',
    sourcePath: 'packages/kernel/src/primitives_bridge.ts',
    kind: 'dynamic-require',
    targetPattern: 'distFallback',
    rationale: 'Fallback loader for @konoha/primitives dist entry when workspace symlink is absent.',
    owner: '@anbu',
    removalCondition: 'Remove once deployed installs guarantee workspace package resolution.'
  }
];

module.exports = {
  WORKSPACE_SOURCE_EXCEPTIONS
};
