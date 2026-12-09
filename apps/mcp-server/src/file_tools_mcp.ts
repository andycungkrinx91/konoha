#!/usr/bin/env node
'use strict';

/**
 * Konoha file-tools MCP server (stdio JSON-RPC).
 * Node.js orchestrates schemas and dispatches workspace tools cleanly.
 */

import * as os from 'node:os';
import * as path from 'node:path';
import * as readline from 'node:readline';
import {
  applyConfigEnv,
  dbFacade,
  detectClientFromEnv,
  getConfigValue,
  isCanonicalAgent,
  liveActivityState,
  mcpOrphanGuard,
  normalizeAgentName,
  resolveClientIdentity,
  resolveSessionIdForClientEnv,
  runtimeState,
  resolveMcpToolNameBySuffix,
  swallow,
  WORKFLOW_GRAPH_TOOLS
} from '@konoha/kernel';
import type { DaemonHandles } from './file_tools_mcp_bridges.js';
import {
  loadOptionalHostBinLib,
  requireHostSrcModule,
  resolveKonohaPackageVersion,
  resolveMcpServerRepoRoot,
  resolveVscodeMockPath
} from './host_loader.js';

// Hook 'vscode' module resolution for bridge compatibility in both dev and deployed layouts.
const ModuleCtor = require('node:module') as {
  _resolveFilename: (request: string, parent: unknown, isMain: boolean, options: unknown) => string;
};
const originalResolveFilename = ModuleCtor._resolveFilename;
ModuleCtor._resolveFilename = function (request: string, parent: unknown, isMain: boolean, options: unknown): string {
  if (request === 'vscode') {
    const vscodeMockPath = resolveVscodeMockPath();
    if (vscodeMockPath) return vscodeMockPath;
  }
  return originalResolveFilename.call(this, request, parent, isMain, options);
};

interface JsonRpcRequestShape {
  jsonrpc?: string;
  id?: unknown;
  method?: string;
  params?: { name?: string; [key: string]: unknown };
}

interface RequestSchedulerHost {
  createRequestScheduler: (options: {
    serializedTools?: string[];
    handleRequest: (req: JsonRpcRequestShape) => unknown | Promise<unknown>;
    writeLine?: (obj: unknown) => void;
    onIdleClose?: (() => void) | null;
  }) => {
    enqueueLine: (line: unknown) => Promise<void> | null;
    markClosing: () => void;
  };
}

interface ClientDetectionHost {
  detectActiveClient: () => string;
  detectActiveAgent: () => string;
  detectExplicitAgent?: (opts?: { includeSessionOverride?: boolean }) => string | null;
}

interface SavingsLoggerHost {
  log: (tool: string, query: string, bytes: number, opts: unknown, baseline: number) => void;
}

interface McpRuntimeStateHost {
  setWorkspaceRoot: (r: string | null) => void;
  setActiveClient: (c: string) => void;
  setActiveSessionId: (s: string) => void;
}

interface ToolDispatchHost {
  WORKFLOW_GRAPH_TOOLS: readonly string[];
  executeTool: (name: string, args: Record<string, unknown>) => Promise<string>;
}

const { createRequestScheduler } = requireHostSrcModule<RequestSchedulerHost>('mcp/request_scheduler');

let cachedGetBaselineBytesForTool: ((tool: string, args: Record<string, unknown>) => number) | null = null;
function getBaselineBytes(tool: string, args: Record<string, unknown>): number {
  if (!cachedGetBaselineBytesForTool) {
    cachedGetBaselineBytesForTool = requireHostSrcModule<{
      getBaselineBytesForTool: (tool: string, args: Record<string, unknown>) => number;
    }>('file_tools_savings_baseline').getBaselineBytesForTool;
  }
  return cachedGetBaselineBytesForTool(tool, args);
}

try {
  applyConfigEnv();
} catch (err) {
  swallow(err, 'file_tools_mcp:apply_config_env');
}

process.on('unhandledRejection', (reason: unknown) => {
  try {
    const err = reason as { stack?: string } | null;
    process.stderr.write(`[mcp konoha] unhandledRejection: ${err && err.stack ? err.stack : String(reason)}\n`);
  } catch (logErr) {
    swallow(logErr, 'file_tools_mcp:unhandled_rejection_log');
  }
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
  const pkgVersion = resolveKonohaPackageVersion();
  if (pkgVersion) return pkgVersion;
  const formatLib = loadOptionalHostBinLib<{ getCliVersion: () => string }>('format');
  if (formatLib && typeof formatLib.getCliVersion === 'function') {
    return String(formatLib.getCliVersion());
  }
  throw new Error('Cannot determine Konoha file-tools MCP server version: package.json missing.');
})();

// Support both dev (bin/lib/paths) and deployed (~/.konoha/) contexts.
const devPaths = loadOptionalHostBinLib<{ DB_PATH: string; BRIDGE_PORT: number; GATEWAY_PORT: number }>('paths');
const DB_PATH = devPaths
  ? devPaths.DB_PATH
  : (process.env.KONOHA_DB_PATH || path.join(resolveMcpServerRepoRoot(), 'konoha.db') || path.join(os.homedir(), '.konoha', 'konoha.db'));
const bridgePort = devPaths ? devPaths.BRIDGE_PORT : Number(getConfigValue('bridge_port'));
const gatewayPort = devPaths ? devPaths.GATEWAY_PORT : Number(getConfigValue('gateway_port'));

let router: FileToolsRouterMod;
try {
  router = requireHostSrcModule<FileToolsRouterMod>('file_tools_router');
} catch (err) {
  process.stderr.write(`[mcp ${SERVER_NAME}] FATAL: cannot load router: ${(err as Error).message}\n`);
  process.exit(1);
}

const installErrors = router.validateInstall();
if (installErrors.length) {
  process.stderr.write(`[mcp ${SERVER_NAME}] FATAL: incomplete install: ${installErrors.join('; ')}\n`);
  process.exit(1);
}

interface McpConnectionState {
  activeClient: string | null;
  activeSessionId: string | null;
  workspaceRoot: string | null;
  initialized: boolean;
  negotiatedProtocol: string;
  lastSessionTouchMs: number;
}

let _sessionSeq = 0;

function _detectCliFallbackClient(): string {
  return detectClientFromEnv(process.env);
}

let _savingsLogger: SavingsLoggerHost | null = null;
function getSavingsLogger(): SavingsLoggerHost {
  if (!_savingsLogger) {
    _savingsLogger = requireHostSrcModule<SavingsLoggerHost>('tools_savings_logger');
  }
  return _savingsLogger;
}

function resolveCallAgent(toolName: string, args: Record<string, unknown>): string {
  const clientDetection = requireHostSrcModule<ClientDetectionHost>('mcp/client_detection');
  const isChildWorker = process.env.KONOHA_IS_CHILD_WORKER === '1';
  const explicitIdentity = typeof clientDetection.detectExplicitAgent === 'function'
    ? clientDetection.detectExplicitAgent({ includeSessionOverride: false })
    : null;
  const normExplicitIdentity = explicitIdentity && !liveActivityState.isUnattributedAgent(explicitIdentity)
    ? normalizeAgentName(explicitIdentity)
    : '';
  const isAkatsukiAuth = normExplicitIdentity === 'akatsuki'
    || normalizeAgentName(process.env.KONOHA_DISPATCH_AGENT || '') === 'akatsuki';

  const explicitArg = args.agent || args.agent_name;
  if (typeof explicitArg === 'string' && !liveActivityState.isUnattributedAgent(explicitArg)) {
    const normExplicit = normalizeAgentName(explicitArg);
    if (isCanonicalAgent(normExplicit) && (normExplicit !== 'akatsuki' || isAkatsukiAuth)) {
      if (!isChildWorker) liveActivityState.setSessionAgentOverride(normExplicit);
      return normExplicit;
    }
  }

  const normTool = String(toolName || '').trim().toLowerCase();
  const delegationTargets = new Set([
    'sannin', 'kage', 'genin', 'chunin', 'jonin', 'anbu', 'akatsuki', 'yamanaka', 'tokubetsu_jonin', 'tokubetsu-jonin'
  ]);
  if (delegationTargets.has(normTool)) {
    const target = normalizeAgentName(normTool);
    if (target !== 'akatsuki' || isAkatsukiAuth) {
      if (!isChildWorker) liveActivityState.setSessionAgentOverride(target);
      return target;
    }
    return normExplicitIdentity || 'sannin';
  }

  if (['get_skill', 'use_skills', 'get_soul', 'report_from_agent'].includes(normTool)) {
    const skillHint = liveActivityState.inferSessionOwnerHint(normTool, args);
    if (skillHint && (skillHint !== 'akatsuki' || isAkatsukiAuth)) {
      if (!isChildWorker) liveActivityState.setSessionAgentOverride(skillHint);
      return skillHint;
    }
  }

  if (normTool === 'find_skill') {
    const skillHint = liveActivityState.inferSessionOwnerHint(normTool, args);
    if (skillHint && (skillHint !== 'akatsuki' || isAkatsukiAuth) && !isChildWorker && !liveActivityState.getSessionAgentOverride()) {
      const existingDetected = clientDetection.detectActiveAgent();
      if (!existingDetected || liveActivityState.isUnattributedAgent(existingDetected)) {
        liveActivityState.setSessionAgentOverride(skillHint);
        return skillHint;
      }
    }
  }

  if (normExplicitIdentity) {
    return normExplicitIdentity;
  }

  const specialistDefault = liveActivityState.TOOL_DEFAULT_AGENTS?.[normTool] || '';
  if (specialistDefault && specialistDefault !== 'genin' && specialistDefault !== 'sannin') {
    return specialistDefault;
  }

  const detected = clientDetection.detectActiveAgent();
  if (detected && !liveActivityState.isUnattributedAgent(detected)) {
    return normalizeAgentName(detected);
  }

  return liveActivityState.inferAgentFromTool(toolName, args, 'sannin');
}

function resolveEffectiveSessionId(client: string, connState?: McpConnectionState): string {
  if (connState?.activeSessionId) return connState.activeSessionId;
  return (typeof runtimeState.getActiveSessionId === 'function' ? runtimeState.getActiveSessionId() : null)
    || resolveSessionIdForClient(client);
}

function touchActiveSessionHeartbeat(client: string, connState?: McpConnectionState): void {
  const now = Date.now();
  const prevTouch = connState ? connState.lastSessionTouchMs : 0;
  if (now - prevTouch < 5000) return;
  if (connState) connState.lastSessionTouchMs = now;
  try {
    const sessionId = resolveEffectiveSessionId(client, connState);
    if (!sessionId) return;
    const conn = dbFacade.acquirePooledConnection(null, false);
    try {
      conn.prepare("UPDATE active_sessions SET last_active_at = datetime('now') WHERE session_id = ?").run(sessionId);
    } finally {
      conn.close();
    }
  } catch (err) {
    swallow(err, 'file_tools_mcp:touch_session');
  }
}

function logToolCallSavings(
  toolName: string,
  args: Record<string, unknown>,
  returnedBytes: number,
  agent?: string,
  explicitClient?: string
): void {
  try {
    if (liveActivityState.isSelfLoggingTool(toolName)) return;
    const queryStr = JSON.stringify(args || {}).slice(0, 500);
    const baselineBytes = getBaselineBytes(toolName, args || {});
    const client = explicitClient || runtimeState.getMcpContext()?.client || _detectCliFallbackClient() || 'unattributed';
    const resolvedAgent = agent || resolveCallAgent(toolName, args || {});
    getSavingsLogger().log(toolName, queryStr, returnedBytes, { client, agent: resolvedAgent }, baselineBytes);
  } catch (err) {
    swallow(err, 'file_tools_mcp:log_savings');
  }
}

const SUPPORTED_PROTOCOL_VERSIONS = ['2024-11-05', '2024-10-07', '2025-03-26', '2025-11-25', '2025-06-18', '0.1.0', '1.0.0'];

function detectClientFromInfoOrEnv(params: Record<string, unknown>): string {
  return resolveClientIdentity({
    clientInfo: params.clientInfo as { name?: unknown } | undefined,
    env: process.env,
    allowEnvFallback: true
  });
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
  return resolveSessionIdForClientEnv(client, process.env);
}

function recordActiveSession(client: string, root: string | null, connState: McpConnectionState, syncGlobals: boolean): void {
  try {
    let sessId = resolveSessionIdForClient(client);
    if (!sessId) {
      _sessionSeq += 1;
      const slug = String(client || 'unattributed').toLowerCase().replace(/[^a-z0-9_-]/g, '_');
      sessId = `sess_${slug}_${Date.now().toString(36)}_${process.pid}_${_sessionSeq}`;
    }
    connState.activeSessionId = sessId;
    if (syncGlobals) {
      const mcpRuntimeState = requireHostSrcModule<McpRuntimeStateHost>('mcp/runtime_state');
      mcpRuntimeState.setWorkspaceRoot(root);
      mcpRuntimeState.setActiveClient(client);
      mcpRuntimeState.setActiveSessionId(sessId);
    }

    const effectiveRoot = root || process.cwd();
    const personaMemoryProjects = require('@konoha/domain/persona_memory_projects') as typeof import('@konoha/domain/persona_memory_projects');
    const pHash = personaMemoryProjects.computeProjectHash(effectiveRoot);
    try {
      personaMemoryProjects.saveOrUpdateProject(effectiveRoot);
    } catch (projErr) {
      swallow(projErr, 'file_tools_mcp:save_or_update_project');
    }

    const conn = dbFacade.acquirePooledConnection(null, false);
    try {
      conn.prepare(`
        INSERT INTO active_sessions (client, workspace_root, session_id, project_hash, last_active_at)
        VALUES (?, ?, ?, ?, datetime('now'))
        ON CONFLICT(client, workspace_root, session_id) DO UPDATE SET
          last_active_at = excluded.last_active_at,
          project_hash = COALESCE(excluded.project_hash, active_sessions.project_hash)
      `).run(client || 'unattributed', effectiveRoot, sessId, pHash);
    } finally {
      conn.close();
    }
  } catch (err) {
    swallow(err, 'file_tools_mcp:record_active_session');
  }
}

function _scheduleStartupPrewarm(workspaceRoot: string | null | undefined): void {
  if (!workspaceRoot) return;
  try {
    const mod = require('@konoha/domain/code_intel/tools') as { startBackgroundPrewarm?: (r: string) => boolean };
    mod.startBackgroundPrewarm?.(workspaceRoot);
  } catch (err) { swallow(err, 'file_tools_mcp:startup_prewarm'); }
}

function createMcpSession(opts: { syncGlobals?: boolean } = {}) {
  const syncGlobals = opts.syncGlobals === true;
  const connState: McpConnectionState = {
    activeClient: null,
    activeSessionId: null,
    workspaceRoot: null,
    initialized: false,
    negotiatedProtocol: '2024-11-05',
    lastSessionTouchMs: 0
  };

  function handleInitialize(id: unknown, params: Record<string, unknown>): Record<string, unknown> {
    const requestedProtocol = (params.protocolVersion as string | undefined) || SUPPORTED_PROTOCOL_VERSIONS[0];
    if (!SUPPORTED_PROTOCOL_VERSIONS.includes(requestedProtocol)) {
      return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unsupported protocol version: ${requestedProtocol}` } };
    }
    connState.negotiatedProtocol = requestedProtocol;
    connState.activeClient = detectClientFromInfoOrEnv(params);

    const root = resolveWorkspaceRootFromParams(params);
    connState.workspaceRoot = root;
    if (syncGlobals) router.setWorkspaceRoot(root);
    recordActiveSession(connState.activeClient, root, connState, syncGlobals);

    connState.initialized = true;
    const effectiveWs = connState.workspaceRoot || router.getWorkspaceRoot();
    _scheduleStartupPrewarm(effectiveWs);
    process.stderr.write(`[mcp ${SERVER_NAME}] Initialized workspace: ${effectiveWs} (client: ${connState.activeClient})\n`);

    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: connState.negotiatedProtocol,
        capabilities: { tools: {}, resources: {}, prompts: {} },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION }
      }
    };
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

    const client = connState.activeClient || _detectCliFallbackClient() || 'unattributed';
    const sessionId = resolveEffectiveSessionId(client, connState);
    const workspaceRoot = connState.workspaceRoot ?? router.getWorkspaceRoot();

    return await runtimeState.runWithMcpContext(
      { client, sessionId, workspaceRoot },
      async () => {
        const resolvedAgent = resolveCallAgent(toolName, args);
        touchActiveSessionHeartbeat(client, connState);
        const liveToken = liveActivityState.beginLiveToolExecution({
          agent: resolvedAgent,
          client,
          sessionId,
          workspaceRoot,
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
          liveActivityState.endLiveToolExecution(liveToken, !toolErrored, toolErrored ? { needsLook: true, detail: `${toolName} failed` } : undefined);
        }
        const { text } = outcome;
        const isError = outcome.isError;
        const retBytes = Buffer.byteLength(text, 'utf8');
        logToolCallSavings(toolName, args, retBytes, resolvedAgent, client);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text }],
            isError: Boolean(isError)
          }
        };
      }
    );
  }

  async function handleRequest(req: JsonRpcRequestShape): Promise<Record<string, unknown> | null> {
    const { method, id, params = {} } = req;

    if (id === undefined && method?.startsWith('notifications/')) {
      if (method === 'notifications/initialized') connState.initialized = true;
      return null;
    }

    if (method === 'initialize') return handleInitialize(id, params);
    if (method === 'notifications/initialized') { connState.initialized = true; return null; }

    if ((method === 'tools/list' || method === 'tools/call') && !connState.initialized) {
      return { jsonrpc: '2.0', id, error: { code: -32002, message: 'Server is not initialized' } };
    }

    if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
    if (method === 'resources/list') return { jsonrpc: '2.0', id, result: { resources: [] } };
    if (method === 'resources/templates/list') return { jsonrpc: '2.0', id, result: { resourceTemplates: [] } };
    if (method === 'prompts/list') return { jsonrpc: '2.0', id, result: { prompts: [] } };
    if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: selectAdvertisedTools(router.listToolSchemas()) } };
    if (method === 'tools/call') return await handleToolCall(id, params);

    if (id !== undefined) {
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
    }
    return null;
  }

  return {
    handleRequest,
    handleToolCall,
    getConnectionState: (): Readonly<McpConnectionState> => ({ ...connState })
  };
}

const defaultSession = createMcpSession({ syncGlobals: true });
const handleRequest = defaultSession.handleRequest;
const handleToolCall = defaultSession.handleToolCall;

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
  } catch (err) {
    swallow(err, 'file_tools_mcp:parse_tool_error_flag');
    return false;
  }
}

async function _dispatchToolText(toolName: string, args: Record<string, unknown>): Promise<{ text: string; isError?: boolean }> {
  if (!WORKFLOW_GRAPH_TOOLS.includes(toolName)) {
    return await router.dispatchToolAsync(toolName, args);
  }
  const dispatcher = requireHostSrcModule<ToolDispatchHost>('mcp/tool_dispatch');
  const prepared = router.prepareToolCall(toolName, args);
  if (prepared.error) return { text: JSON.stringify({ error: prepared.error }), isError: true };
  const text = await dispatcher.executeTool(toolName, prepared.args);
  return { text, isError: _toolErrorFlag(text) };
}

// Minimal always-advertised surface for restricted MCP profiles (tool names, not provider IDs).
// The grep name comes from the shipped manifest; a missing manifest throws here instead of
// dropping the tool from the core surface silently.
const CORE_MCP_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
  'read_file_range',
  resolveMcpToolNameBySuffix('_grep'),
  'sannin',
  'report_from_agent'
]);

// Code-task profile: expands the core surface with AST/graph code-intel and bounded
// structural discovery while keeping orchestration/doc/red-team schemas out of context.
const CODE_MCP_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
  ...CORE_MCP_TOOL_NAMES,
  'code_symbol',
  'code_impact',
  'code_search',
  'code_related',
  'get_file_structure',
  'find_files_clean',
  'read_file_head'
]);

function selectAdvertisedTools(allTools: unknown[]): unknown[] {
  const explicitProfile = (process.env.KONOHA_MCP_PROFILE || '').trim().toLowerCase();
  if (explicitProfile === 'full') return allTools;
  const allowed: ReadonlySet<string> | null =
    explicitProfile === 'code'
      ? CODE_MCP_TOOL_NAMES
      : (explicitProfile === 'core' || process.env.OPENCODE_CLIENT === '1' ? CORE_MCP_TOOL_NAMES : null);
  if (!allowed) return allTools;
  return allTools.filter((t) => {
    const name = t && typeof t === 'object' ? String((t as { name?: unknown }).name || '') : '';
    return allowed.has(name);
  });
}

function stopGatewayIfNeeded(handles: DaemonHandles): void {
  if (process.env.KONOHA_DAEMON !== 'true' && !handles.pollInterval && !handles.watcher) return;
  try {
    const { bridge: adaptersBridge } = require('@konoha/adapters') as typeof import('@konoha/adapters');
    adaptersBridge.gateway.stopGateway().catch((err: unknown) => {
      swallow(err, 'file_tools_mcp:stop_gateway');
    });
  } catch (err) {
    swallow(err, 'file_tools_mcp:stop_gateway_require');
  }
}

function setupStdioMcpListener(handles: DaemonHandles): void {
  dbFacade.setPoolIdleMs(5000);
  const stdioSession = createMcpSession({ syncGlobals: true });
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity
  });
  const orphanGuard = mcpOrphanGuard.startStdioOrphanGuard();

  const scheduler = createRequestScheduler({
    serializedTools: [...WORKFLOW_GRAPH_TOOLS],
    handleRequest: stdioSession.handleRequest,
    writeLine: (obj: unknown) => process.stdout.write(`${JSON.stringify(obj)}\n`),
    onIdleClose: () => {
      dbFacade.closePooledConnections();
      process.exit(0);
    }
  });

  const cleanupRuntimeResources = (): void => {
    try {
      liveActivityState.clearLiveAgentPid(process.pid);
    } catch (err) {
      swallow(err, 'file_tools_mcp:clear_live_pid');
    }
    try {
      dbFacade.closePooledConnections();
    } catch (err) {
      swallow(err, 'file_tools_mcp:close_pooled_connections');
    }
  };

  process.once('exit', cleanupRuntimeResources);
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    const onSignal = (): void => {
      cleanupRuntimeResources();
      process.kill(process.pid, sig);
    };
    process.once(sig, onSignal);
  }

  rl.on('close', () => {
    cleanupRuntimeResources();
    orphanGuard.stop();
    if (handles.pollInterval) clearInterval(handles.pollInterval);
    if (handles.watcher) handles.watcher.close();
    stopGatewayIfNeeded(handles);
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
    const { createBridgeDaemonManager } = require('./file_tools_mcp_bridges.js') as typeof import('./file_tools_mcp_bridges.js');
    const bridgeDaemon = createBridgeDaemonManager({
      serverName: SERVER_NAME,
      dbPath: DB_PATH,
      bridgePort,
      gatewayPort
    });
    handles = bridgeDaemon.startDaemonBackgroundServices();
    mcpOrphanGuard.startDaemonOrphanGuard();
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

export { createMcpSession, handleRequest, parseToolArguments, handleToolCall, setupStdioMcpListener, SERVER_NAME, SERVER_VERSION, main };
