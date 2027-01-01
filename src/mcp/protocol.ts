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
  setActiveSessionId,
  runWithMcpContext,
  resolveClientIdentity,
  resolveSessionIdForClientEnv,
  uriToPath,
  isIdeInstallationDir,
  getLeakFingerprintKey,
  getSessionLeakLatch,
  latchSessionOnLeak,
  formatLeakIncidentNotice,
  sanitizeToolResultFailClosed,
  HOME
} = require('@konoha/kernel') as typeof import('@konoha/kernel');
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
    return String(require('@konoha/kernel').loadBinLib('format').getCliVersion());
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

interface ProtocolConnectionState {
  initialized: boolean;
  activeClient: string | null;
  sessionId: string | null;
  workspaceRoot: string | null;
}

let _protocolSessionSeq = 0;

function resolveClientFromInfo(clientInfo: AnyRec | undefined): string {
  return resolveClientIdentity({
    clientInfo: clientInfo as { name?: unknown } | undefined,
    env: process.env,
    allowEnvFallback: true
  });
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

function _buildProtocolSessionId(client: string): string {
  const fromEnv = resolveSessionIdForClientEnv(client, process.env);
  if (fromEnv) return fromEnv;
  _protocolSessionSeq += 1;
  const slug = String(client || 'unattributed').toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  return `sess_${slug}_${Date.now().toString(36)}_${process.pid}_${_protocolSessionSeq}`;
}

function _handleInitializeForState(state: ProtocolConnectionState, syncGlobals: boolean, p: AnyRec, rid: unknown): AnyRec {
  const requestedProtocol = p.protocolVersion || SUPPORTED_PROTOCOL_VERSIONS[0];
  if (!SUPPORTED_PROTOCOL_VERSIONS.includes(requestedProtocol)) {
    return { jsonrpc: '2.0', id: rid, error: { code: -32602, message: `Unsupported protocol version: ${requestedProtocol}` } };
  }

  const client = resolveClientFromInfo(p.clientInfo);
  const sessId = _buildProtocolSessionId(client);
  const newWs = resolveWorkspaceFromParams(p);
  state.activeClient = client;
  state.sessionId = sessId;
  if (newWs) state.workspaceRoot = newWs;
  if (syncGlobals) {
    setActiveClient(client);
    setActiveSessionId(sessId);
    if (newWs) setWorkspaceRoot(newWs);
  }

  const currentWs = state.workspaceRoot || getWorkspaceRoot() || process.cwd();
  process.stderr.write(`[mcp konoha] Initialized with workspace root: ${currentWs} (client: ${client})\n`);
  try {
    runWithMcpContext({ client, sessionId: sessId, workspaceRoot: currentWs }, () => autoMigrateProjectSkills(currentWs));
  } catch (_) { /* ignore */ }

  state.initialized = true;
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

interface ProtocolSessionOptions {
  syncGlobals?: boolean;
  latchDir?: string;
  executeToolOverride?: (toolName: string, args: Record<string, unknown>) => Promise<string>;
  sanitizerEnabled?: boolean;
  sanitizerImpl?: import('@konoha/primitives').FailClosedSanitizeOptions['sanitizerImpl'];
}

function _latchAndBuildQuarantineResponse(
  rid: unknown,
  toolName: string,
  sessionId: string,
  findings: readonly import('@konoha/primitives').SanitizeFinding[],
  reason: string,
  latchDir: string | undefined
): AnyRec {
  const latch = latchSessionOnLeak({
    sessionId,
    toolName,
    findings,
    reason,
    latchDir
  });
  const notice = formatLeakIncidentNotice({
    sessionId,
    toolName,
    findings: latch.findings,
    latched: true,
    failClosed: true,
    reason,
    latchedAt: latch.latchedAt
  });
  return {
    jsonrpc: '2.0',
    id: rid,
    result: {
      content: [{ type: 'text', text: JSON.stringify(notice) }],
      isError: true
    }
  };
}

function _finalizeToolCallResult(
  rid: unknown,
  toolName: string,
  sessionId: string,
  rawText: string,
  baseIsError: boolean,
  sessionOpts: ProtocolSessionOptions
): AnyRec {
  const enabled = sessionOpts.sanitizerEnabled !== undefined
    ? sessionOpts.sanitizerEnabled
    : process.env.KONOHA_RESULT_SANITIZER_DISABLED !== '1';
  const sanitized = sanitizeToolResultFailClosed(rawText, {
    toolName,
    sessionId,
    fingerprintKey: getLeakFingerprintKey({ latchDir: sessionOpts.latchDir }),
    replaceOnLeak: true,
    enabled,
    ...(sessionOpts.sanitizerImpl ? { sanitizerImpl: sessionOpts.sanitizerImpl } : {})
  });

  if (sanitized.failClosed) {
    return _latchAndBuildQuarantineResponse(
      rid,
      toolName,
      sessionId,
      sanitized.findings,
      sanitized.reason || 'sanitizer_fail_closed',
      sessionOpts.latchDir
    );
  }

  if (sanitized.leakDetected) {
    return _latchAndBuildQuarantineResponse(
      rid,
      toolName,
      sessionId,
      sanitized.findings,
      'credential_leak_detected',
      sessionOpts.latchDir
    );
  }

  return {
    jsonrpc: '2.0',
    id: rid,
    result: {
      content: [{ type: 'text', text: rawText }],
      isError: baseIsError
    }
  };
}

async function _handleToolsCall(
  p: AnyRec,
  rid: unknown,
  sessionId: string,
  sessionOpts: ProtocolSessionOptions
): Promise<AnyRec> {
  const toolName = p.name;
  const args = _normalizeToolArgs(p.arguments, toolName);
  const knownTools = new Set((MCP_MANIFEST.tools || []).map((t: AnyRec) => t.name));
  if (!toolName || !knownTools.has(toolName)) {
    return { jsonrpc: '2.0', id: rid, error: { code: -32601, message: `Unknown tool: ${toolName}` } };
  }

  const activeLatch = getSessionLeakLatch(sessionId, { latchDir: sessionOpts.latchDir });
  if (activeLatch) {
    const notice = formatLeakIncidentNotice({
      sessionId,
      toolName,
      findings: activeLatch.findings,
      latched: true,
      failClosed: true,
      reason: 'session_quarantined',
      latchedAt: activeLatch.latchedAt
    });
    return {
      jsonrpc: '2.0',
      id: rid,
      result: {
        content: [{ type: 'text', text: JSON.stringify(notice) }],
        isError: true
      }
    };
  }

  try {
    validateManifestArguments(toolName, args);
  } catch (err) {
    const invalidText = JSON.stringify({ error: 'invalid_arguments', message: (err as Error).message, tool: toolName });
    return _finalizeToolCallResult(rid, toolName, sessionId, invalidText, true, sessionOpts);
  }

  const runTool = sessionOpts.executeToolOverride ?? executeTool;
  let resultText: string;
  try {
    resultText = await runTool(toolName, (args || {}) as Record<string, unknown>);
  } catch (e) {
    const errText = JSON.stringify({ error: `Tool execution failed: ${(e as Error).message}` });
    return _finalizeToolCallResult(rid, toolName, sessionId, errText, true, sessionOpts);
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

  return _finalizeToolCallResult(rid, toolName, sessionId, resultText, isError, sessionOpts);
}

function createProtocolSession(opts: ProtocolSessionOptions = {}) {
  const syncGlobals = opts.syncGlobals === true;
  const state: ProtocolConnectionState = {
    initialized: false,
    activeClient: null,
    sessionId: null,
    workspaceRoot: null
  };

  async function dispatchRequest(req: AnyRec): Promise<AnyRec | null> {
    if (!req || typeof req !== 'object') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }
    const { method, id: rid, params } = req;
    if (rid === undefined && method !== 'initialize') {
      return null;
    }
    if (['tools/list', 'tools/call'].includes(method) && !state.initialized) {
      return { jsonrpc: '2.0', id: rid, error: { code: -32002, message: 'Server is not initialized' } };
    }

    if (method === 'initialize') {
      return _handleInitializeForState(state, syncGlobals, params || {}, rid);
    }

    if (method === 'notifications/initialized') {
      state.initialized = true;
      return null;
    }

    if (method === 'tools/list') {
      const tools = MCP_MANIFEST.tools || [];
      return { jsonrpc: '2.0', id: rid, result: { tools } };
    }

    if (method === 'tools/call') {
      const ctxClient = state.activeClient || resolveClientFromInfo(undefined);
      if (!state.sessionId) state.sessionId = _buildProtocolSessionId(ctxClient);
      const ctxSessId = state.sessionId;
      const ctxWs = state.workspaceRoot ?? getWorkspaceRoot();
      return await runWithMcpContext(
        { client: ctxClient, sessionId: ctxSessId, workspaceRoot: ctxWs },
        () => _handleToolsCall(params || {}, rid, ctxSessId, opts)
      );
    }

    if (rid !== undefined) {
      return { jsonrpc: '2.0', id: rid, error: { code: -32601, message: `Method not found: ${method}` } };
    }
    return null;
  }

  return {
    handleRequest: dispatchRequest,
    isInitialized: () => state.initialized,
    setInitialized: (val: unknown) => { state.initialized = Boolean(val); },
    getClient: () => state.activeClient,
    getSessionId: () => state.sessionId
  };
}

const _defaultProtocolSession = createProtocolSession({ syncGlobals: true });

async function handleRequest(req: AnyRec): Promise<AnyRec | null> {
  return _defaultProtocolSession.handleRequest(req);
}

async function main(): Promise<void> {
  const session = createProtocolSession({ syncGlobals: true });
  const rl = readline.createInterface({
    input: process.stdin,
    terminal: false
  });
  let resolveDone: ((value?: unknown) => void) | undefined;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  const scheduler = createRequestScheduler({
    serializedTools: WORKFLOW_GRAPH_TOOLS.slice(),
    handleRequest: session.handleRequest,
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
  isInitialized: _defaultProtocolSession.isInitialized,
  setInitialized: _defaultProtocolSession.setInitialized,
  createProtocolSession,
  handleRequest,
  resolveClientFromInfo,
  main
};
