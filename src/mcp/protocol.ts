/**
 * Konoha MCP Subsystem - Protocol Handler, JSON-RPC & Stdio Loop
 * Extracted from server.js as part of modularization refactor (Phase 7)
 */

'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const {
  getWorkspaceRoot,
  setWorkspaceRoot,
  setActiveClient,
  uriToPath,
  isIdeInstallationDir,
  HOME
} = require('./runtime_state') as typeof import('./runtime_state');
const { detectActiveClient } = require('./client_detection') as typeof import('./client_detection');
const { autoMigrateProjectSkills } = require('./skills') as typeof import('./skills');
interface ToolDispatchBoundary {
  executeTool(toolName: string, args: Record<string, unknown>): Promise<string>;
  validateManifestArguments(toolName: string, args: unknown): unknown;
  readonly WORKFLOW_GRAPH_TOOLS: readonly string[];
}
// tool_dispatch.ts declares its surface via `module.exports`, which leaves no
// static `export` for `typeof import()` to read; type the boundary explicitly.
const { executeTool, WORKFLOW_GRAPH_TOOLS, validateManifestArguments } = require('./tool_dispatch') as ToolDispatchBoundary;
const { createRequestScheduler } = require('./request_scheduler') as typeof import('./request_scheduler');

type AnyRec = Record<string, any>;

function getServerVersion(): string {
  const pkgRoot = (require('@konoha/kernel') as { resolvePackageRoot: (d: string) => string }).resolvePackageRoot(__dirname);
  const candidates = [
    path.join(pkgRoot, 'package.json'),
    path.resolve(__dirname, '..', '..', 'package.json'),
    path.resolve(__dirname, '..', '..', '..', 'package.json'),
    path.resolve(__dirname, '..', 'package.json'),
    path.join(HOME, '.konoha', 'package.json')
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      try {
        const data = JSON.parse(fs.readFileSync(c, 'utf8'));
        if (data.version) return String(data.version);
      } catch (_) { /* ignore */ }
    }
  }
  try {
    return String(require('../config_access').loadBinLib('format').getCliVersion());
  } catch {
    throw new Error('Cannot determine Konoha MCP server version: package.json missing.');
  }
}

const SERVER_VERSION = getServerVersion();

let MCP_MANIFEST: AnyRec = { protocol_versions: ['2024-11-05'], tools: [] };
// The manifest sits beside the deployed `mcp/` directory, and in `src/` when run
// from a compiled `dist/mcp/` tree. Probing one root silently served an empty
// tool list from a build.
const MCP_MANIFEST_CANDIDATES = [
  path.resolve(__dirname, '..', 'mcp_tool_manifest.json'),
  path.resolve(__dirname, '..', 'src', 'mcp_tool_manifest.json'),
  path.resolve(__dirname, '..', '..', 'src', 'mcp_tool_manifest.json'),
  path.resolve(__dirname, '..', '..', '..', 'src', 'mcp_tool_manifest.json')
];
const MCP_MANIFEST_PATH = MCP_MANIFEST_CANDIDATES.find((p) => {
  try { return fs.existsSync(p); } catch { return false; }
}) || MCP_MANIFEST_CANDIDATES[0];
try {
  MCP_MANIFEST = JSON.parse(fs.readFileSync(MCP_MANIFEST_PATH, 'utf8'));
} catch (_) { /* ignore */ }

const SUPPORTED_PROTOCOL_VERSIONS: string[] = MCP_MANIFEST.protocol_versions || ['2024-11-05'];
let MCP_INITIALIZED = false;


function resolveClientFromInfo(clientInfo: AnyRec | undefined): string {
  const clientName = (clientInfo?.name || '').toLowerCase();
  if (clientName.includes('cursor')) return 'cursor';
  if (clientName.includes('claude')) return 'claudecode';
  if (clientName.includes('opencode')) return 'opencode';
  if (clientName.includes('commandcode')) return 'commandcode';
  if (clientName.includes('codex')) return 'codex';
  // OMP before Pi: OMP reuses Pi's environment and a reported name can carry
  // both tokens, so the more specific harness must win.
  if (clientName.includes('omp')) return 'omp';
  if (clientName.includes('pi')) return 'pi';
  if (clientName.includes('antigravity-cli') || clientName.includes('agy')) return 'antigravity';
  // `agy` is the CLI binary name, not a client identity: CLI and IDE are one
  // harness, so both spellings resolve here and the database never sees two.
  if (clientName.includes('antigravity') || clientName.includes('ide')) return 'antigravity';
  return detectActiveClient();
}

function resolveWorkspaceFromParams(p: AnyRec): string | null {
  if (p.rootUri) {
    const cand = uriToPath(p.rootUri);
    if (cand && !isIdeInstallationDir(cand)) return cand;
  }
  if (Array.isArray(p.workspaceFolders) && p.workspaceFolders.length > 0) {
    const cand = uriToPath(p.workspaceFolders[0]?.uri);
    if (cand && !isIdeInstallationDir(cand)) return cand;
  }
  if (p.rootPath) {
    const cand = uriToPath(p.rootPath);
    if (cand && !isIdeInstallationDir(cand)) return cand;
  }
  return null;
}

function _handleInitialize(p: AnyRec, rid: unknown): AnyRec {
  const requestedProtocol = p.protocolVersion || SUPPORTED_PROTOCOL_VERSIONS[0];
  if (!SUPPORTED_PROTOCOL_VERSIONS.includes(requestedProtocol)) {
    return { jsonrpc: '2.0', id: rid, error: { code: -32602, message: `Unsupported protocol version: ${requestedProtocol}` } };
  }

  setActiveClient(resolveClientFromInfo(p.clientInfo));
  const newWs = resolveWorkspaceFromParams(p);
  if (newWs) setWorkspaceRoot(newWs);

  const currentWs = getWorkspaceRoot() || process.cwd();
  process.stderr.write(`[mcp konoha] Initialized with workspace root: ${currentWs}\n`);
  try { autoMigrateProjectSkills(currentWs); } catch (_) { /* ignore */ }

  MCP_INITIALIZED = true;
  return {
    jsonrpc: '2.0',
    id: rid,
    result: {
      protocolVersion: requestedProtocol,
      capabilities: { tools: {} },
      serverInfo: { name: 'konoha', version: SERVER_VERSION }
    }
  };
}

function _normalizeToolArgs(rawArgs: unknown, toolName: string): unknown {
  const args = rawArgs ?? {};
  if (typeof args !== 'string') return args;
  const trimmed = args.trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed);
  } catch (_) {
    const AGENT_DELEGATION_TOOLS = ['genin', 'kage', 'jonin', 'anbu', 'chunin', 'tokubetsu_jonin', 'sannin', 'akatsuki', 'yamanaka'];
    if (AGENT_DELEGATION_TOOLS.includes(toolName)) {
      return { task: trimmed };
    }
    return args;
  }
}

async function _handleToolsCall(p: AnyRec, rid: unknown): Promise<AnyRec> {
  const toolName = p.name;
  const args = _normalizeToolArgs(p.arguments, toolName);
  const knownTools = new Set((MCP_MANIFEST.tools || []).map((t: AnyRec) => t.name));
  if (!toolName || !knownTools.has(toolName)) {
    return { jsonrpc: '2.0', id: rid, error: { code: -32601, message: `Unknown tool: ${toolName}` } };
  }

  try {
    validateManifestArguments(toolName, args);
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id: rid,
      result: {
        content: [{ type: 'text', text: JSON.stringify({ error: 'invalid_arguments', message: (err as Error).message, tool: toolName }) }],
        isError: true
      }
    };
  }

  let resultText: string;
  try {
    resultText = await executeTool(toolName, (args || {}) as Record<string, unknown>);
  } catch (e) {
    return {
      jsonrpc: '2.0',
      id: rid,
      result: {
        content: [{ type: 'text', text: JSON.stringify({ error: `Tool execution failed: ${(e as Error).message}` }) }],
        isError: true
      }
    };
  }

  let isError = false;
  try {
    const parsed = JSON.parse(resultText) as { error?: unknown; status?: unknown; ok?: unknown } | null;
    isError = Boolean(
      typeof parsed === 'object' &&
      parsed !== null &&
      (Boolean(parsed.error) || parsed.status === 'error' || parsed.ok === false)
    );
  } catch (_) { /* non-JSON output */ }

  return {
    jsonrpc: '2.0',
    id: rid,
    result: {
      content: [{ type: 'text', text: resultText }],
      isError
    }
  };
}

async function handleRequest(req: AnyRec): Promise<AnyRec | null> {
  if (!req || typeof req !== 'object') {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
  }
  const { method, id: rid, params } = req;
  if (rid === undefined && method !== 'initialize') {
    return null;
  }
  if (['tools/list', 'tools/call'].includes(method) && !MCP_INITIALIZED) {
    return { jsonrpc: '2.0', id: rid, error: { code: -32002, message: 'Server is not initialized' } };
  }

  if (method === 'initialize') {
    return _handleInitialize(params || {}, rid);
  }

  if (method === 'notifications/initialized') {
    MCP_INITIALIZED = true;
    return null;
  }

  if (method === 'tools/list') {
    const tools = MCP_MANIFEST.tools || [];
    return { jsonrpc: '2.0', id: rid, result: { tools } };
  }

  if (method === 'tools/call') {
    return await _handleToolsCall(params || {}, rid);
  }

  if (rid !== undefined) {
    return { jsonrpc: '2.0', id: rid, error: { code: -32601, message: `Method not found: ${method}` } };
  }
  return null;
}

async function main(): Promise<void> {
  const rl = readline.createInterface({
    input: process.stdin,
    terminal: false
  });
  let resolveDone: ((value?: unknown) => void) | undefined;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  const scheduler = createRequestScheduler({
    serializedTools: WORKFLOW_GRAPH_TOOLS.slice(),
    handleRequest,
    writeLine: (obj: unknown) => console.log(JSON.stringify(obj)),
    onIdleClose: resolveDone
  });

  rl.on('line', (line: string) => scheduler.enqueueLine(line));
  rl.on('close', () => scheduler.markClosing());
  await done;
}

module.exports = {
  getServerVersion,
  SERVER_VERSION,
  MCP_MANIFEST,
  SUPPORTED_PROTOCOL_VERSIONS,
  isInitialized: () => MCP_INITIALIZED,
  setInitialized: (val: unknown) => { MCP_INITIALIZED = Boolean(val); },
  handleRequest,
  resolveClientFromInfo,
  main
};
