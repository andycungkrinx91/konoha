/**
 * @konoha/adapters — ADR-0001 adapters descriptors and transport loaders.
 *
 * Layer: adapters — allowed dependencies: contracts, primitives, kernel, domain.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type * as http from 'node:http';
import { resolveAdaptersRepoRoot } from './repo_root.js';

export const ADAPTERS_LAYER = 'adapters' as const;
export const ADAPTERS_ALLOWED_LAYER_DEPS = ['contracts', 'primitives', 'kernel', 'domain'] as const;

export type AdapterId = 'mcp' | 'http' | 'bridge' | 'telegram' | 'mcp_clients';

export interface AdapterDescriptor {
  readonly id: AdapterId;
  readonly layer: typeof ADAPTERS_LAYER;
  readonly entryPath: string;
  readonly backingModules: readonly string[];
  readonly transport: string;
  readonly summary: string;
}

export interface McpAdapterFacade {
  readonly SERVER_NAME: string;
  readonly SERVER_VERSION: string;
  handleRequest(req: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  handleToolCall(toolName: string, args: Record<string, unknown>): Promise<{ text: string; isError?: boolean }>;
  setupStdioMcpListener(handles: Record<string, unknown>): void;
  main(): void;
}

export interface HttpServerHandle {
  readonly server: http.Server;
  readonly port: number;
  readonly host: string;
  readonly token: string;
  getToken(): string;
  broadcastEvent(type: string, data: unknown): void;
  start(): Promise<{ url: string; port: number; host: string; token: string }>;
  stop(): Promise<void>;
}

export interface HttpAdapterFacade {
  createWebServer(options?: { port?: number; host?: string; token?: string; version?: string }): HttpServerHandle;
  startWebServer(options?: { port?: number; host?: string; token?: string; version?: string }): Promise<{ url: string; port: number; host: string; token: string }>;
  getDistDir(): string;
  handleWebServerRequest(req: http.IncomingMessage, res: http.ServerResponse, ctx: Record<string, unknown>): Promise<void>;
  generateSessionToken(): string;
  persistSessionToken(token: string): void;
}

export interface BridgeAdapterFacade {
  startServer(ctx?: Record<string, unknown>): Promise<unknown>;
  stopServer(ctx?: Record<string, unknown>): Promise<void>;
  isLocalhostOrigin(origin: unknown): boolean;
}

export interface TelegramAdapterFacade {
  isPollerRunning(): boolean;
  startPoller(): void;
  stopPoller(): Promise<void>;
  pollOnce(): Promise<void>;
  handleMessage(msg: Record<string, unknown>): Promise<void>;
  handleCallbackQuery(query: Record<string, unknown>): Promise<void>;
}

export interface McpClientsAdapterFacade {
  readonly KONOHA_MCP_NAMES: readonly string[];
  isClaudeCodeInstalled(): boolean;
  isCommandCodeInstalled(): boolean;
  ensureClaudeCodeSetup(options?: Record<string, unknown>): unknown;
  ensureCommandCodeSetup(options?: Record<string, unknown>): unknown;
  getClaudeCodeStatus(): Record<string, unknown>;
  getCommandCodeStatus(): Record<string, unknown>;
}

export interface AdapterModuleMap {
  mcp: McpAdapterFacade;
  http: HttpAdapterFacade;
  bridge: BridgeAdapterFacade;
  telegram: TelegramAdapterFacade;
  mcp_clients: McpClientsAdapterFacade;
}

export const ADAPTER_DESCRIPTORS: Readonly<Record<AdapterId, AdapterDescriptor>> = Object.freeze({
  mcp: {
    id: 'mcp',
    layer: ADAPTERS_LAYER,
    entryPath: 'dist/src/file_tools_mcp.js',
    backingModules: [
      'dist/src/file_tools_mcp.js',
      'dist/src/server.js',
      'dist/src/mcp/protocol.js',
      'dist/src/mcp/manifest.js',
      'dist/src/mcp/tool_dispatch.js'
    ],
    transport: 'stdio-jsonrpc',
    summary: 'Stdio JSON-RPC MCP transport, request scheduler, and 58-tool manifest dispatch.'
  },
  http: {
    id: 'http',
    layer: ADAPTERS_LAYER,
    entryPath: 'dist/src/web_server.js',
    backingModules: [
      'dist/src/web_server.js',
      'dist/src/web/activity_sse_watcher.js',
      'dist/src/web/controllers/activity_controller.js'
    ],
    transport: 'http-sse',
    summary: 'Native TypeScript HTTP/SSE Web UI server, CSRF/auth endpoints, and live telemetry stream.'
  },
  bridge: {
    id: 'bridge',
    layer: ADAPTERS_LAYER,
    entryPath: 'dist/src/bridge/server.js',
    backingModules: ['dist/src/bridge/server.js', 'dist/src/bridge/gateway.js', 'dist/src/bridge/gateway_router.js'],
    transport: 'http-proxy',
    summary: 'Localhost OpenAI/Anthropic/Gemini LLM bridge HTTP server and gateway.'
  },
  telegram: {
    id: 'telegram',
    layer: ADAPTERS_LAYER,
    entryPath: 'dist/src/telegram/poller.js',
    backingModules: ['dist/src/telegram/poller.js', 'dist/src/telegram/notifier.js', 'dist/src/telegram/config.js'],
    transport: 'telegram-long-poll',
    summary: 'Two-way Telegram bot long-poller, HITL gate approval actions, and session commands.'
  },
  mcp_clients: {
    id: 'mcp_clients',
    layer: ADAPTERS_LAYER,
    entryPath: 'dist/src/mcp_clients_manager.js',
    backingModules: [
      'dist/src/mcp_clients_manager.js',
      'dist/src/mcp_clients/common.js',
      'dist/src/mcp_clients/claude_code.js',
      'dist/src/mcp_clients/command_code.js'
    ],
    transport: 'client-config-sync',
    summary: 'Client harness configuration adapters for Claude Code, Command Code, Cursor, Codex, and peers.'
  }
});

export { resolveAdaptersRepoRoot } from './repo_root.js';

export function listAdapters(): readonly AdapterDescriptor[] {
  return Object.values(ADAPTER_DESCRIPTORS);
}

export function getAdapterDescriptor(adapterId: AdapterId): AdapterDescriptor {
  const descriptor = ADAPTER_DESCRIPTORS[adapterId];
  if (!descriptor) {
    throw new Error(`Unknown adapter descriptor: ${String(adapterId)}`);
  }
  return descriptor;
}

export function resolveAdapterEntrypoint(adapterId: AdapterId, repoRoot?: string): string {
  const descriptor = getAdapterDescriptor(adapterId);
  const root = repoRoot ? path.resolve(repoRoot) : resolveAdaptersRepoRoot();
  const target = path.join(root, descriptor.entryPath);
  if (!fs.existsSync(target)) {
    throw new Error(`Adapter "${adapterId}" entry not found at ${target}`);
  }
  return target;
}

export function loadAdapter<K extends AdapterId>(adapterId: K, repoRoot?: string): AdapterModuleMap[K] {
  const resolvedPath = resolveAdapterEntrypoint(adapterId, repoRoot);
  return require(resolvedPath) as AdapterModuleMap[K];
}

export function loadMcpAdapter(repoRoot?: string): McpAdapterFacade {
  return loadAdapter('mcp', repoRoot);
}

export function loadHttpAdapter(repoRoot?: string): HttpAdapterFacade {
  return loadAdapter('http', repoRoot);
}

export function loadBridgeAdapter(repoRoot?: string): BridgeAdapterFacade {
  return loadAdapter('bridge', repoRoot);
}

export function loadTelegramAdapter(repoRoot?: string): TelegramAdapterFacade {
  return loadAdapter('telegram', repoRoot);
}

export function loadMcpClientsAdapter(repoRoot?: string): McpClientsAdapterFacade {
  return loadAdapter('mcp_clients', repoRoot);
}

export * as telegram from './telegram/index.js';
export * as bridge from './bridge/index.js';
export * as http from './http/index.js';
