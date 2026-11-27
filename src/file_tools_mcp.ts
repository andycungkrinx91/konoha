#!/usr/bin/env node
'use strict';

/**
 * Konoha file-tools MCP server (stdio JSON-RPC).
 * Node.js orchestrates schemas; Python scripts perform streaming I/O.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as readline from 'node:readline';

// Hook 'vscode' module resolution for bridge compatibility
const ModuleCtor = require('node:module') as {
  _resolveFilename: (request: string, parent: unknown, isMain: boolean, options: unknown) => string;
};
const originalResolveFilename = ModuleCtor._resolveFilename;
const vscodeMockPath = path.join(__dirname, 'bridge', 'vscode-mock.js');
ModuleCtor._resolveFilename = function (request: string, parent: unknown, isMain: boolean, options: unknown): string {
  if (request === 'vscode') {
    return vscodeMockPath;
  }
  return originalResolveFilename.call(this, request, parent, isMain, options);
};

import { startStdioOrphanGuard, startDaemonOrphanGuard } from './mcp_orphan_guard';
import { createRequestScheduler, type JsonRpcRequest } from './mcp/request_scheduler';
import { WORKFLOW_GRAPH_TOOLS } from './mcp/workflow_graph_dispatch';
import { getBaselineBytesForTool } from './file_tools_savings_baseline';
import { createBridgeDaemonManager, type DaemonHandles } from './file_tools_mcp_bridges';

try {
  require('./config_access').applyConfigEnv();
} catch (_) { /* intentional best-effort fallback: config is optional */ }

process.on('unhandledRejection', (reason: unknown) => {
  try {
    const err = reason as { stack?: string } | null;
    process.stderr.write(`[mcp konoha] unhandledRejection: ${err && err.stack ? err.stack : String(reason)}\n`);
  } catch (_) { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }
});

interface FileToolsRouterMod {
  validateInstall: () => string[];
  uriToPath: (uri: string) => string;
  isIdeInstallationDirectory: (dir: string) => boolean;
  setWorkspaceRoot: (root: string | null) => void;
  getWorkspaceRoot: () => string;
  listToolSchemas: () => unknown[];
  prepareToolCall: (toolName: string, args: Record<string, unknown>) => { error?: string; args: Record<string, unknown> };
  dispatchToolAsync: (toolName: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
}

const SERVER_NAME = 'konoha';
const SERVER_VERSION = ((): string => {
  const candidates = [
    path.join(__dirname, '..', 'package.json'),
    path.join(__dirname, '..', '..', 'package.json'),
    path.join(__dirname, 'package.json'),
    path.join(os.homedir(), '.konoha', 'package.json')
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      try {
        const v = (JSON.parse(fs.readFileSync(c, 'utf8')) as { version?: string }).version;
        if (v) return v;
      } catch { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }
    }
  }
  try {
    return String(require('../bin/lib/format').getCliVersion());
  } catch {
    throw new Error('Cannot determine Konoha file-tools MCP server version: package.json missing.');
  }
})();

// Support both dev (require bin/lib/paths) and deployed (~/.konoha/) contexts.
const devPaths = ((): { DB_PATH: string; BRIDGE_PORT: number; GATEWAY_PORT: number } | null => {
  try {
    return require('../bin/lib/paths') as { DB_PATH: string; BRIDGE_PORT: number; GATEWAY_PORT: number };
  } catch {
    return null;
  }
})();
const DB_PATH = devPaths ? devPaths.DB_PATH : path.join(__dirname, 'konoha.db');
const _cfgValue = (require('./config_access') as { getConfigValue: (k: string) => unknown }).getConfigValue;
const bridgePort = devPaths ? devPaths.BRIDGE_PORT : Number(_cfgValue('bridge_port'));
const gatewayPort = devPaths ? devPaths.GATEWAY_PORT : Number(_cfgValue('gateway_port'));

let router: FileToolsRouterMod;
try {
  router = require('./file_tools_router') as FileToolsRouterMod;
} catch (err) {
  process.stderr.write(`[mcp ${SERVER_NAME}] FATAL: cannot load router: ${(err as Error).message}\n`);
  process.exit(1);
}

const installErrors = router.validateInstall();
if (installErrors.length) {
  process.stderr.write(`[mcp ${SERVER_NAME}] FATAL: incomplete install: ${installErrors.join('; ')}\n`);
  process.exit(1);
}

let activeClient: string | null = null;
let _cachedActiveClient: string | null = null;

function detect_active_client_from_env(): string {
  if (_cachedActiveClient) return _cachedActiveClient;
  try {
    const cd = require('./mcp/client_detection') as { detectActiveClient: () => string };
    _cachedActiveClient = cd.detectActiveClient();
    return _cachedActiveClient;
  } catch (_) {
    return 'unattributed';
  }
}

let _savingsLogger: { log: (tool: string, query: string, bytes: number, opts: unknown, baseline: number) => void } | null = null;
function getSavingsLogger(): { log: (tool: string, query: string, bytes: number, opts: unknown, baseline: number) => void } {
  if (!_savingsLogger) {
    _savingsLogger = require('./tools_savings_logger') as {
      log: (tool: string, query: string, bytes: number, opts: unknown, baseline: number) => void;
    };
  }
  return _savingsLogger;
}

let _lastSessionTouchMs = 0;

function resolveCallAgent(toolName: string, args: Record<string, unknown>): string {
  const liveActivity = require('./live_activity_state') as typeof import('./live_activity_state');
  const { isCanonicalAgent, normalizeAgentName } = require('./canonical_agents') as typeof import('./canonical_agents');
  const clientDetection = require('./mcp/client_detection') as typeof import('./mcp/client_detection');

  const explicitArg = args.agent || args.agent_name;
  if (typeof explicitArg === 'string' && !liveActivity.isUnattributedAgent(explicitArg)) {
    const normExplicit = normalizeAgentName(explicitArg);
    if (isCanonicalAgent(normExplicit)) {
      if (!liveActivity.getSessionAgentOverride()) liveActivity.setSessionAgentOverride(normExplicit);
      return normExplicit;
    }
  }

  const normTool = String(toolName || '').trim().toLowerCase();
  if (['find_skill', 'get_skill', 'use_skills', 'get_soul', 'report_from_agent'].includes(normTool)) {
    const skillHint = liveActivity.inferSessionOwnerHint(normTool, args);
    if (skillHint && !liveActivity.getSessionAgentOverride()) {
      liveActivity.setSessionAgentOverride(skillHint);
    }
  }

  const delegationTargets = new Set([
    'sannin', 'kage', 'genin', 'chunin', 'jonin', 'anbu', 'akatsuki', 'yamanaka', 'tokubetsu_jonin', 'tokubetsu-jonin'
  ]);
  if (delegationTargets.has(normTool)) {
    return normalizeAgentName(normTool);
  }

  const detected = clientDetection.detectActiveAgent();
  if (detected && !liveActivity.isUnattributedAgent(detected)) {
    return normalizeAgentName(detected);
  }

  return liveActivity.inferAgentFromTool(toolName, args, 'sannin');
}

function resolveEffectiveSessionId(client: string): string {
  const runtimeState = require('./runtime_state') as typeof import('./runtime_state');
  return (typeof runtimeState.getActiveSessionId === 'function' ? runtimeState.getActiveSessionId() : null)
    || resolveSessionIdForClient(client);
}

function touchActiveSessionHeartbeat(client: string): void {
  const now = Date.now();
  if (now - _lastSessionTouchMs < 5000) return;
  _lastSessionTouchMs = now;
  try {
    const sessionId = resolveEffectiveSessionId(client);
    const dbMod = require('./db') as typeof import('./db');
    const conn = dbMod.getConnection();
    try {
      conn.prepare("UPDATE active_sessions SET last_active_at = datetime('now') WHERE session_id = ?").run(sessionId);
    } finally {
      conn.close();
    }
  } catch (err) {
    require('./swallowed_error').swallow(err, 'file_tools_mcp:touch_session');
  }
}

function logToolCallSavings(
  toolName: string,
  args: Record<string, unknown>,
  returnedBytes: number,
  agent?: string
): void {
  try {
    const liveActivity = require('./live_activity_state') as typeof import('./live_activity_state');
    if (liveActivity.isSelfLoggingTool(toolName)) return;
    const queryStr = JSON.stringify(args || {}).slice(0, 500);
    const baselineBytes = getBaselineBytesForTool(toolName, args || {});
    const client = activeClient || detect_active_client_from_env() || '';
    const resolvedAgent = agent || resolveCallAgent(toolName, args || {});
    getSavingsLogger().log(toolName, queryStr, returnedBytes, { client, agent: resolvedAgent }, baselineBytes);
  } catch (err) {
    require('./swallowed_error').swallow(err, 'file_tools_mcp:log_savings');
  }
}

let initialized = false;
let negotiatedProtocol = '2024-11-05';
const SUPPORTED_PROTOCOL_VERSIONS = ['2024-11-05', '2024-10-07', '2025-03-26', '2025-11-25', '2025-06-18', '0.1.0', '1.0.0'];

function detectClientFromInfoOrEnv(params: Record<string, unknown>): string {
  const envClient = (process.env.ACTIVE_CLIENT || process.env.KONOHA_CLIENT || '').toLowerCase().trim();
  if (envClient) {
    if (envClient.includes('pi')) return 'pi';
    if (envClient.includes('claude')) return 'claudecode';
    if (envClient.includes('cursor')) return 'cursor';
    if (envClient.includes('opencode')) return 'opencode';
    if (envClient.includes('commandcode') || envClient.includes('command-code')) return 'commandcode';
    if (envClient.includes('codex') || envClient.includes('openai')) return 'codex';
    if (envClient.includes('omp')) return 'omp';
    if (envClient.includes('agy') || envClient.includes('antigravity-cli')) return 'antigravity';
    if (envClient.includes('antigravity') || envClient.includes('ide')) return 'antigravity';
  }

  const client_info = (params.clientInfo || {}) as { name?: string };
  const client_name = (client_info.name || '').toLowerCase();
  if (
    client_name === 'pi' ||
    client_name.startsWith('pi-mcp') ||
    client_name.includes('pi-mcp') ||
    client_name.includes('pi.dev') ||
    client_name.includes('pi-coding-agent')
  ) {
    return 'pi';
  }
  if (client_name.includes('cursor')) return 'cursor';
  if (client_name.includes('claude')) return 'claudecode';
  if (client_name.includes('opencode')) return 'opencode';
  if (client_name.includes('commandcode') || client_name.includes('command-code')) return 'commandcode';
  if (client_name.includes('codex') || client_name.includes('openai')) return 'codex';
  if (client_name.includes('omp')) return 'omp';
  if (client_name.includes('antigravity-cli') || client_name.includes('agy')) return 'antigravity';
  if (client_name.includes('antigravity') || client_name.includes('ide')) return 'antigravity';

  return detect_active_client_from_env();
}

function resolveWorkspaceRootFromParams(params: Record<string, unknown>): string | null {
  if (typeof params.rootUri === 'string' && params.rootUri) return router.uriToPath(params.rootUri);
  if (Array.isArray(params.workspaceFolders) && params.workspaceFolders[0]) {
    const first = params.workspaceFolders[0] as { uri?: string };
    if (first.uri) return router.uriToPath(first.uri);
  }
  if (typeof params.rootPath === 'string' && params.rootPath) return router.uriToPath(params.rootPath);
  const cwd = process.cwd();
  return cwd && !router.isIdeInstallationDirectory(cwd) ? cwd : null;
}

function resolveSessionIdForClient(client: string): string {
  if (client === 'antigravity') return process.env.ANTIGRAVITY_CONVERSATION_ID || '';
  if (client === 'claudecode') return process.env.CLAUDE_CONVERSATION_ID || process.env.CLAUDE_CODE_SESSION_ID || '';
  if (client === 'pi') {
    let sessId = process.env.PI_SESSION_ID || '';
    if (!sessId && process.env.PI_SESSION_FILE) {
      try {
        sessId = path.basename(process.env.PI_SESSION_FILE, path.extname(process.env.PI_SESSION_FILE));
      } catch (_) { /* ignore */ }
    }
    return sessId;
  }
  if (client === 'cursor') return process.env.CURSOR_SESSION_ID || '';
  if (client === 'opencode') return process.env.OPENCODE_SESSION_ID || '';
  if (client === 'commandcode') return process.env.COMMANDCODE_SESSION_ID || '';
  if (client === 'codex') return process.env.CODEX_THREAD_ID || process.env.CODEX_SESSION || '';
  if (client === 'omp') return process.env.OMP_SESSION_ID || process.env.OMP_AGENT_ID || '';
  return '';
}

function recordActiveSession(client: string, root: string | null): void {
  try {
    const runtimeState = require('./mcp/runtime_state') as {
      setWorkspaceRoot: (r: string | null) => void;
      setActiveClient: (c: string) => void;
      setActiveSessionId: (s: string) => void;
    };
    runtimeState.setWorkspaceRoot(root);
    runtimeState.setActiveClient(client);

    let sessId = resolveSessionIdForClient(client);
    if (!sessId) sessId = `sess_${client || 'unknown'}_${Date.now().toString(36)}_${process.pid}`;
    runtimeState.setActiveSessionId(sessId);

    const personaMemory = require('./persona_memory') as {
      computeProjectHash: (r: string) => string;
      saveOrUpdateProject: (r: string) => void;
    };
    const effectiveRoot = root || process.cwd();
    const pHash = personaMemory.computeProjectHash(effectiveRoot);
    try { personaMemory.saveOrUpdateProject(effectiveRoot); } catch (_) { /* non-fatal */ }

    const db = require('./db') as {
      getConnection: () => {
        prepare: (sql: string) => { run: (...args: unknown[]) => unknown };
        close: () => void;
      };
    };
    const conn = db.getConnection();
    try {
      conn.prepare(`
        INSERT INTO active_sessions (client, workspace_root, session_id, project_hash, last_active_at)
        VALUES (?, ?, ?, ?, datetime('now'))
        ON CONFLICT(client, workspace_root, session_id) DO UPDATE SET
          last_active_at = excluded.last_active_at,
          project_hash = COALESCE(excluded.project_hash, active_sessions.project_hash)
      `).run(client || 'unknown', effectiveRoot, sessId, pHash);
    } finally {
      conn.close();
    }
  } catch (err) {
    require('./swallowed_error').swallow(err, 'file_tools_mcp:record_active_session');
  }
}

function handleInitialize(id: unknown, params: Record<string, unknown>): Record<string, unknown> {
  const requestedProtocol = (params.protocolVersion as string | undefined) || SUPPORTED_PROTOCOL_VERSIONS[0];
  if (!SUPPORTED_PROTOCOL_VERSIONS.includes(requestedProtocol)) {
    return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unsupported protocol version: ${requestedProtocol}` } };
  }
  negotiatedProtocol = requestedProtocol;
  activeClient = detectClientFromInfoOrEnv(params);

  const root = resolveWorkspaceRootFromParams(params);
  router.setWorkspaceRoot(root);
  recordActiveSession(activeClient, root);

  initialized = true;
  process.stderr.write(`[mcp ${SERVER_NAME}] Initialized workspace: ${router.getWorkspaceRoot()} (client: ${activeClient})\n`);

  return {
    jsonrpc: '2.0',
    id,
    result: {
      protocolVersion: negotiatedProtocol,
      capabilities: { tools: {}, resources: {}, prompts: {} },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION }
    }
  };
}

const AGENT_DELEGATION_TOOLS = ['genin', 'kage', 'jonin', 'anbu', 'chunin', 'tokubetsu_jonin', 'sannin', 'akatsuki', 'yamanaka'];

// Tool arguments arrive as an object, JSON string, or bare prose string.
function parseToolArguments(toolName: string, rawArgs: unknown): { args: Record<string, unknown>; error: string | null } {
  if (rawArgs === undefined || rawArgs === null) return { args: {}, error: null };
  if (typeof rawArgs === 'object' && !Array.isArray(rawArgs)) return { args: rawArgs as Record<string, unknown>, error: null };
  if (typeof rawArgs === 'string') {
    const trimmed = rawArgs.trim();
    if (!trimmed) return { args: {}, error: null };
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      if (AGENT_DELEGATION_TOOLS.includes(toolName)) return { args: { task: trimmed }, error: null };
      return { args: {}, error: `JSON Parse error: ${(err as Error).message}` };
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { args: parsed as Record<string, unknown>, error: null };
    }
    return { args: {}, error: `arguments must be a JSON object, got ${Array.isArray(parsed) ? 'array' : typeof parsed}` };
  }
  return { args: {}, error: `arguments must be a JSON object, got ${typeof rawArgs}` };
}

function _toolErrorFlag(text: string): boolean {
  try {
    const parsed = JSON.parse(text) as { error?: unknown; status?: unknown; ok?: unknown } | null;
    if (!parsed || typeof parsed !== 'object') return false;
    return Boolean(parsed.error) || parsed.status === 'error' || parsed.ok === false;
  } catch (_) {
    return false;
  }
}

async function _dispatchToolText(toolName: string, args: Record<string, unknown>): Promise<{ text: string; isError?: boolean }> {
  const dispatcher = require('./mcp/tool_dispatch') as {
    WORKFLOW_GRAPH_TOOLS: readonly string[];
    executeTool: (name: string, args: Record<string, unknown>) => Promise<string>;
  };
  if (!dispatcher.WORKFLOW_GRAPH_TOOLS.includes(toolName)) {
    return await router.dispatchToolAsync(toolName, args);
  }
  const prepared = router.prepareToolCall(toolName, args);
  if (prepared.error) return { text: JSON.stringify({ error: prepared.error }), isError: true };
  const text = await dispatcher.executeTool(toolName, prepared.args);
  return { text, isError: _toolErrorFlag(text) };
}

async function handleToolCall(id: unknown, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const toolName = String(params.name || '');
  const { args, error: argsError } = parseToolArguments(toolName, params.arguments);

  if (argsError) {
    process.stderr.write(`[mcp ${SERVER_NAME}] invalid arguments for ${toolName}: ${argsError}\n`);
    return {
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: JSON.stringify({ error: 'invalid_arguments', message: argsError, tool: toolName }) }],
        isError: true
      }
    };
  }

  process.stderr.write(`[mcp ${SERVER_NAME}] tool_call: ${toolName}(${JSON.stringify(args)})\n`);

  const liveActivity = require('./live_activity_state') as typeof import('./live_activity_state');
  const client = activeClient || detect_active_client_from_env() || 'antigravity';
  const resolvedAgent = resolveCallAgent(toolName, args);
  touchActiveSessionHeartbeat(client);
  const liveToken = liveActivity.beginLiveToolExecution({
    agent: resolvedAgent,
    client,
    sessionId: resolveEffectiveSessionId(client),
    workspaceRoot: router.getWorkspaceRoot(),
    tool: toolName,
    source: 'mcp_stdio'
  });

  let outcome: { text: string; isError?: boolean };
  let toolErrored = false;
  try {
    outcome = await _dispatchToolText(toolName, args);
    toolErrored = Boolean(outcome.isError) || _toolErrorFlag(outcome.text);
  } catch (err) {
    toolErrored = true;
    outcome = { text: JSON.stringify({ error: `Tool execution failed: ${(err as Error).message}` }), isError: true };
  } finally {
    liveActivity.endLiveToolExecution(liveToken, true, toolErrored ? { needsLook: true, detail: `${toolName} failed` } : undefined);
  }
  const { text } = outcome;
  const isError = outcome.isError;
  const retBytes = Buffer.byteLength(text, 'utf8');
  logToolCallSavings(toolName, args, retBytes, resolvedAgent);
  return {
    jsonrpc: '2.0',
    id,
    result: {
      content: [{ type: 'text', text }],
      isError: Boolean(isError)
    }
  };
}

async function handleRequest(req: JsonRpcRequest): Promise<Record<string, unknown> | null> {
  const { method, id, params = {} } = req;

  if (id === undefined && method?.startsWith('notifications/')) {
    if (method === 'notifications/initialized') initialized = true;
    return null;
  }

  if (method === 'initialize') return handleInitialize(id, params);
  if (method === 'notifications/initialized') { initialized = true; return null; }

  if ((method === 'tools/list' || method === 'tools/call') && !initialized) {
    return { jsonrpc: '2.0', id, error: { code: -32002, message: 'Server is not initialized' } };
  }

  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
  if (method === 'resources/list') return { jsonrpc: '2.0', id, result: { resources: [] } };
  if (method === 'resources/templates/list') return { jsonrpc: '2.0', id, result: { resourceTemplates: [] } };
  if (method === 'prompts/list') return { jsonrpc: '2.0', id, result: { prompts: [] } };
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: router.listToolSchemas() } };
  if (method === 'tools/call') return await handleToolCall(id, params);

  if (id !== undefined) {
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
  }
  return null;
}

const bridgeDaemon = createBridgeDaemonManager({
  serverName: SERVER_NAME,
  dbPath: DB_PATH,
  bridgePort,
  gatewayPort
});

function setupStdioMcpListener(handles: DaemonHandles): void {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity
  });
  const orphanGuard = startStdioOrphanGuard();

  const scheduler = createRequestScheduler({
    serializedTools: [...WORKFLOW_GRAPH_TOOLS],
    handleRequest,
    writeLine: (obj: unknown) => process.stdout.write(`${JSON.stringify(obj)}\n`),
    onIdleClose: () => process.exit(0)
  });

  const clearOwnLiveHeartbeats = (): void => {
    try {
      (require('./live_activity_state') as typeof import('./live_activity_state')).clearLiveAgentPid(process.pid);
    } catch (err) {
      require('./swallowed_error').swallow(err, 'file_tools_mcp:clear_live_pid');
    }
  };

  process.once('exit', clearOwnLiveHeartbeats);
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    const onSignal = (): void => {
      clearOwnLiveHeartbeats();
      process.kill(process.pid, sig);
    };
    process.once(sig, onSignal);
  }

  rl.on('close', () => {
    clearOwnLiveHeartbeats();
    orphanGuard.stop();
    if (handles.pollInterval) clearInterval(handles.pollInterval);
    if (handles.watcher) handles.watcher.close();
    try {
      const { stopGateway } = require('./bridge/gateway') as { stopGateway: () => Promise<void> };
      stopGateway().catch((err: unknown) => {
        require('./swallowed_error').swallow(err, 'file_tools_mcp:stop_gateway');
      });
    } catch (err) {
      require('./swallowed_error').swallow(err, 'file_tools_mcp:stop_gateway_require');
    }
    scheduler.markClosing();
  });

  rl.on('line', (line: string) => {
    orphanGuard.noteActivity();
    scheduler.enqueueLine(line);
  });
}

function main(): void {
  let handles: DaemonHandles = { pollInterval: null, watcher: null };
  if (process.env.KONOHA_DAEMON === 'true') {
    handles = bridgeDaemon.startDaemonBackgroundServices();
    startDaemonOrphanGuard();
  } else {
    setupStdioMcpListener(handles);
  }

  process.on('uncaughtException', (err: Error) => {
    process.stderr.write(`[mcp ${SERVER_NAME}] uncaughtException: ${err.stack || err.message}\n`);
    process.exit(1);
  });
}

if (require.main === module) {
  main();
}

export { handleRequest, parseToolArguments, handleToolCall, setupStdioMcpListener, SERVER_NAME, SERVER_VERSION, main };
