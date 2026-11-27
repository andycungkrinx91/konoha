'use strict';

import path = require('path');
import http = require('http');
import utils = require('./utils');
import modelsHandler = require('./handlers/models');
import openaiHandler = require('./handlers/openai');
import anthropicHandler = require('./handlers/anthropic');
import geminiHandler = require('./handlers/gemini');
import proxyHandler = require('./handlers/proxy');
import debugHandler = require('./handlers/debug');
import type bridgeContext = require('./context');
import type sidecarDiscovery = require('./sidecar/discovery');

interface VscodeConfigLike {
  get: (key: string, defaultValue: unknown) => unknown;
}

interface VscodeModuleLike {
  workspace: {
    getConfiguration: (section: string) => VscodeConfigLike;
  };
}

let vscode: VscodeModuleLike;
try {
  vscode = require('vscode') as VscodeModuleLike;
} catch {
  vscode = require(path.join(__dirname, 'vscode-mock')) as VscodeModuleLike;
}

export interface BridgeServerContext extends Omit<bridgeContext.BridgeContext, 'bridgeConfig' | 'sidecarInfo'> {
  bridgeConfig?: { port?: number; provider?: string; targetUrl?: string; apiKey?: string; supportsStreamUsage?: unknown };
  sidecarInfo: sidecarDiscovery.SidecarInfo | null;
  requestedModel?: string;
  chatRequestsInFlight: number;
  MAX_CONCURRENT_REQUESTS: number;
  outputChannel?: utils.BridgeOutputChannel & { show?: () => void };
  statusBarItem?: utils.BridgeStatusBarItem;
}

interface GeminiIncomingMessage extends http.IncomingMessage {
  _geminiStream?: boolean;
}

function _sanitizeErrorMessage(msg: string): string {
  return msg
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\b/g, '\\b')
    .replace(/\f/g, '\\f')
    .replace(/"/g, '\\"')
    .replace(/\0/g, '')
    .replace(/[^\x20-\x7E\x08\x0C]/g, '');
}

function _handleServerErrorResponse(res: http.ServerResponse, err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  if (!res.headersSent) {
    utils.sendJson(res, 500, { error: { message: msg, type: 'internal_error' } });
    return;
  }
  if (!res.writableEnded) {
    const safeMessage = _sanitizeErrorMessage(msg);
    res.write(`data: {"error": "${safeMessage}"}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  }
}

function _tryBindPort(server: http.Server, port: number, ctx: BridgeServerContext): Promise<boolean> {
  return new Promise((resolve, reject) => {
    function onError(err: NodeJS.ErrnoException): void {
      if (err.code === 'EADDRINUSE') resolve(false);
      else reject(err);
    }
    server.once('error', onError);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', onError);
      utils.log(ctx, `✅ Server running on http://localhost:${port}`);
      utils.updateStatusBar(ctx, true, port);
      resolve(true);
    });
  });
}

function _attachServerErrorHandler(server: http.Server, ctx: BridgeServerContext): void {
  server.on('error', (err: Error) => {
    utils.log(ctx, `❌ Server runtime error: ${err.message}`, true);
    utils.updateStatusBar(ctx, false);
  });
}

async function startServer(ctx: BridgeServerContext): Promise<void> {
  const config = vscode.workspace.getConfiguration('agLocalBridge');
  const basePort = (ctx.bridgeConfig && ctx.bridgeConfig.port) || Number(config.get('port', 11435));
  if (ctx.server) await stopServer(ctx);

  const server = http.createServer((req, res) => {
    handleRequest(ctx, req as GeminiIncomingMessage, res).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      utils.log(ctx, `Request error: ${msg}`, true);
      _handleServerErrorResponse(res, err);
    });
  });
  ctx.server = server;

  server.timeout = 0;
  server.keepAliveTimeout = 0;

  let bound = false;
  const maxRetries = ctx.bridgeConfig ? 0 : 10;
  for (let offset = 0; offset <= maxRetries; offset++) {
    const port = basePort + offset;
    try {
      await _tryBindPort(server, port, ctx);

      if (server.listening) {
        bound = true;
        _attachServerErrorHandler(server, ctx);
        break;
      }
    } catch (err) {
      ctx.server = null;
      const msg = err instanceof Error ? err.message : String(err);
      utils.log(ctx, `❌ Server startup failed: ${msg}`, true);
      utils.updateStatusBar(ctx, false);
      throw err;
    }
  }

  if (!bound) {
    ctx.server = null;
    const errMsg = `listen EADDRINUSE: Exhausted ${maxRetries} sequential ports starting at ${basePort}`;
    utils.log(ctx, `❌ Server failed: ${errMsg}`, true);
    utils.updateStatusBar(ctx, false);
    throw new Error(errMsg);
  }
}

function stopServer(ctx: Pick<BridgeServerContext, 'server' | 'outputChannel' | 'statusBarItem'>): Promise<void> {
  return new Promise((resolve) => {
    const server = ctx.server as (http.Server & {
      closeIdleConnections?: () => void;
      closeAllConnections?: () => void;
    }) | null;
    if (!server) {
      resolve();
      return;
    }
    if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
    const forceTimer = setTimeout(() => {
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
    }, 2000);
    if (typeof forceTimer.unref === 'function') forceTimer.unref();
    server.close(() => {
      clearTimeout(forceTimer);
      ctx.server = null;
      utils.updateStatusBar(ctx, false);
      resolve();
    });
  });
}

function isLocalhostOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  try {
    const url = new URL(origin);
    return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  } catch {
    return false;
  }
}

async function handleRequest(ctx: BridgeServerContext, req: GeminiIncomingMessage, res: http.ServerResponse): Promise<unknown> {
  const origin = req.headers['origin'];
  if (origin) {
    if (!isLocalhostOrigin(origin)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Forbidden: Invalid Origin', type: 'forbidden' } }));
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-goog-api-key');
    res.setHeader('Vary', 'Origin');
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(origin ? 204 : 403);
    res.end();
    return;
  }

  const url = new URL(req.url || '/', 'http://localhost');

  if (req.method === 'GET' && (url.pathname === '/v1/models' || url.pathname === '/models')) {
    return modelsHandler.handleModels(ctx as modelsHandler.ModelsHandlerContext, req, res);
  }
  if (req.method === 'POST' && (url.pathname === '/v1/chat/completions' || url.pathname === '/chat/completions')) {
    return openaiHandler.handleChatCompletions(ctx as openaiHandler.OpenAiHandlerContext, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/v1/messages') {
    return anthropicHandler.handleAnthropicMessages(ctx, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/v1/messages/count_tokens') {
    return anthropicHandler.handleCountTokens(ctx, req, res);
  }
  if (req.method === 'POST' && url.pathname.startsWith('/v1beta/models/')) {
    const { model, isStream } = geminiHandler.parseGeminiPath(url.pathname);
    req._geminiStream = isStream;
    return geminiHandler.handleGeminiGenerateContent(ctx, req, res, model ?? undefined);
  }

  if (req.method === 'GET' && url.pathname === '/v1/debug') return debugHandler.handleDebug(ctx, req, res);
  if (req.method === 'POST' && url.pathname === '/v1/proxy') return proxyHandler.handleProxy(ctx, req, res);

  utils.sendJson(res, 404, { error: { message: `Unknown: ${req.method} ${url.pathname}`, type: 'not_found' } });
  return undefined;
}

export { startServer, stopServer, isLocalhostOrigin };
