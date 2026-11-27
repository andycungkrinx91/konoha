'use strict';

import http = require('http');
import configAccess = require('../config_access');
import gatewayRouter = require('./gateway_router');
import requestRetry = require('./request_retry');
import gatewayAdapters = require('./gateway_adapters');
import swallowedError = require('../swallowed_error');

let gatewayServer: http.Server | null = null;

function testSinglePort(tryPort: number): Promise<boolean | null> {
  return new Promise((resolve) => {
    const testServer = http.createServer(() => {});
    testServer.once('error', (err: NodeJS.ErrnoException) => {
      resolve(err.code !== 'EADDRINUSE' ? null : false);
    });
    testServer.listen(tryPort, '127.0.0.1', () => {
      testServer.close(() => resolve(true));
    });
  });
}

async function findAvailablePort(startPort: number, maxRetries = 10): Promise<number> {
  for (let offset = 0; offset <= maxRetries; offset++) {
    const tryPort = startPort + offset;
    const isFree = await testSinglePort(tryPort);
    if (isFree === true) return tryPort;
    if (isFree === null) break;
  }
  const errMsg = `listen EADDRINUSE: Exhausted ${maxRetries} sequential ports starting at ${startPort}`;
  process.stderr.write(`[gateway] ${errMsg}\n`);
  throw new Error(errMsg);
}

function handleCorsHeaders(req: http.IncomingMessage, res: http.ServerResponse): void {
  const origin = req.headers['origin'];
  if (typeof origin === 'string' && /^https?:\/\/(localhost(:\d+)?|127\.0\.0\.1(:\d+)?)$/i.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, PATCH, DELETE');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-goog-api-key, x-konoha-gateway-token');
}

function routeIncomingRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  activeBridges: Map<string, gatewayRouter.ActiveBridgeEntry>
): void {
  let reqUrl: URL;
  try {
    reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  } catch {
    gatewayRouter.sendJson(res, 400, { error: { message: 'Malformed request URL or Host header', type: 'invalid_request_error' } });
    return;
  }
  if (reqUrl.pathname === '/healthz') {
    gatewayRouter.sendJson(res, 200, { ok: true });
    return;
  }

  handleCorsHeaders(req, res);
  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }

  const p = reqUrl.pathname;
  if (req.method === 'GET' && (p === '/v1/models' || p === '/models')) {
    void handleGetModels(activeBridges, req, res);
    return;
  }
  if (req.method === 'POST' && (p === '/v1/chat/completions' || p === '/chat/completions')) {
    void handleChatCompletions(activeBridges, req, res);
    return;
  }
  if (req.method === 'POST' && p === '/v1/messages') {
    void gatewayAdapters.handleAnthropicMessages(activeBridges, req, res);
    return;
  }
  if (req.method === 'POST' && p === '/v1/messages/count_tokens') {
    gatewayRouter.readBody(req).then(() => {
      gatewayRouter.sendJson(res, 200, { input_tokens: 0 });
    }).catch((err: unknown) => {
      swallowedError.swallow(err, 'gateway#countTokensRead');
      if (!res.headersSent) gatewayRouter.sendJson(res, 400, { error: 'Could not read request body' });
    });
    return;
  }
  if (p.startsWith('/v1beta/models/')) {
    void gatewayAdapters.handleGeminiRequest(activeBridges, req, res);
    return;
  }

  gatewayRouter.sendJson(res, 404, { error: { message: `Unknown path: ${req.method} ${p}`, type: 'not_found' } });
}

function listenGatewayServer(server: http.Server, boundPort: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.keepAliveTimeout = 65000;
    server.headersTimeout = 66000;
    server.maxRequestsPerSocket = 0;
    server.on('error', (err: Error) => {
      process.stderr.write(`[gateway] Proxy Gateway server error: ${err.message}\n`);
    });
    server.once('error', reject);
    server.listen(boundPort, '127.0.0.1', () => {
      server.removeListener('error', reject);
      const addr = server.address();
      const actualPort = addr && typeof addr === 'object' ? addr.port : boundPort;
      process.stderr.write(`[gateway] Proxy Gateway running on http://127.0.0.1:${actualPort}\n`);
      resolve();
    });
  });
}

function getGatewayServer(): http.Server | null {
  return gatewayServer;
}

let gatewayStartPromise: Promise<void> | null = null;

async function startGateway(
  activeBridges: Map<string, gatewayRouter.ActiveBridgeEntry>,
  port: number = Number(configAccess.getConfigValue('gateway_port'))
): Promise<void> {
  if (gatewayStartPromise) {
    return gatewayStartPromise;
  }
  gatewayStartPromise = (async () => {
    if (gatewayServer) {
      await stopGateway();
    }
    const boundPort = await findAvailablePort(port);
    gatewayServer = http.createServer((req, res) => {
      routeIncomingRequest(req, res, activeBridges);
    });
    await listenGatewayServer(gatewayServer, boundPort);
  })();
  try {
    return await gatewayStartPromise;
  } finally {
    gatewayStartPromise = null;
  }
}

async function stopGateway(): Promise<void> {
  if (!gatewayServer) return;
  const srv = gatewayServer as http.Server & {
    closeIdleConnections?: () => void;
    closeAllConnections?: () => void;
  };
  return new Promise((resolve) => {
    srv.close(() => {
      process.stderr.write('[gateway] Proxy Gateway server stopped.\n');
      if (gatewayServer === srv) gatewayServer = null;
      resolve();
    });
    if (typeof srv.closeIdleConnections === 'function') srv.closeIdleConnections();
    if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
  });
}

interface RawModelItem {
  id: string;
  display_name?: string;
  name?: string;
  created_at?: string;
  created?: number;
  [key: string]: unknown;
}

function parseBridgeModelsResponse(data: string, name: string): RawModelItem[] {
  try {
    const json = JSON.parse(data) as { data?: RawModelItem[] };
    if (json && Array.isArray(json.data)) {
      gatewayRouter.bridgeModelsCache.set(name, { data: json.data, timestamp: Date.now() });
      return json.data.map((m) => ({ ...m, id: `${name}-${m.id}` }));
    }
  } catch (err) {
    swallowedError.swallow(err, 'bridge.gateway.parse_models');
  }
  return [];
}

function requestBridgeModels(port: number, name: string, resolve: (items: RawModelItem[]) => void): void {
  let settled = false;
  const finish = (items: RawModelItem[]): void => {
    if (settled) return;
    settled = true;
    resolve(items);
  };
  const clientReq = http.get(`http://127.0.0.1:${port}/v1/models`, (clientRes) => {
    let data = '';
    clientRes.on('data', (chunk: Buffer) => { data += chunk.toString(); });
    clientRes.on('error', () => finish([]));
    clientRes.on('end', () => finish(parseBridgeModelsResponse(data, name)));
  });
  clientReq.on('error', () => finish([]));
  clientReq.setTimeout(10000, () => {
    clientReq.destroy();
    finish([]);
  });
}

function fetchBridgeModelsCached(name: string, port: number): Promise<RawModelItem[]> {
  const cached = gatewayRouter.bridgeModelsCache.get(name);
  if (cached && (Date.now() - cached.timestamp) < gatewayRouter.CACHE_TTL_MS) {
    const cachedData = Array.isArray(cached.data) ? cached.data : [];
    return Promise.resolve(cachedData.map((m) => ({ ...m, id: `${name}-${m.id}` })));
  }

  return new Promise((resolve) => requestBridgeModels(port, name, resolve));
}

function mapAnthropicModels(allModels: RawModelItem[]): Array<{
  type: 'model';
  id: string;
  display_name: string;
  created_at: string;
}> {
  return allModels.map((m) => {
    let displayName = m.display_name || m.name || m.id;
    if (!m.display_name && !m.name) {
      displayName = m.id.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    }
    const createdAt = m.created_at || (m.created ? new Date(m.created * 1000).toISOString() : new Date().toISOString());
    return {
      type: 'model',
      id: m.id,
      display_name: displayName,
      created_at: createdAt
    };
  });
}

async function handleGetModels(
  activeBridges: Map<string, gatewayRouter.ActiveBridgeEntry>,
  req: http.IncomingMessage,
  res: http.ServerResponse
): Promise<void> {
  const modelPromises: Array<Promise<RawModelItem[]>> = [];
  for (const [name, active] of activeBridges.entries()) {
    modelPromises.push(fetchBridgeModelsCached(name, active.bridgeConfig.port));
  }

  const results = await Promise.all(modelPromises);
  const allModels = results.flat();

  const ua = req.headers['user-agent'];
  const isAnthropic = Boolean(
    req.headers['anthropic-version'] ||
    req.headers['x-api-key'] ||
    (typeof ua === 'string' && ua.toLowerCase().includes('claude-code'))
  );

  if (isAnthropic) {
    const data = mapAnthropicModels(allModels);
    gatewayRouter.sendJson(res, 200, {
      data,
      has_more: false,
      first_id: data.length > 0 ? data[0].id : null,
      last_id: data.length > 0 ? data[data.length - 1].id : null
    });
  } else {
    gatewayRouter.sendJson(res, 200, { object: 'list', data: allModels });
  }
}

async function handleChatCompletions(
  activeBridges: Map<string, gatewayRouter.ActiveBridgeEntry>,
  req: http.IncomingMessage,
  res: http.ServerResponse
): Promise<unknown> {
  try {
    const bodyStr = await gatewayRouter.readBody(req);
    let body: { model?: unknown };
    try {
      body = JSON.parse(bodyStr) as { model?: unknown };
    } catch {
      return gatewayRouter.sendJson(res, 400, { error: { message: 'Invalid JSON request body', type: 'invalid_request_error' } });
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return gatewayRouter.sendJson(res, 400, { error: { message: 'Request body must be a JSON object', type: 'invalid_request_error' } });
    }
    const model = body.model;
    if (!model || typeof model !== 'string') {
      return gatewayRouter.sendJson(res, 400, { error: { message: 'Missing model parameter', type: 'invalid_request_error' } });
    }

    const resolved = await gatewayRouter.resolveBridgeAndModel(model, activeBridges);
    if (!resolved) {
      return gatewayRouter.sendJson(res, 404, { error: { message: `No suitable bridge found for model: "${model}"`, type: 'not_found' } });
    }

    const { active, bridgeName, targetModel } = resolved;
    body.model = targetModel;
    const rewrittenBody = JSON.stringify(body);

    const headers: http.OutgoingHttpHeaders = gatewayRouter.sanitizeForwardHeaders(req.headers);
    headers.host = `127.0.0.1:${active.bridgeConfig.port}`;
    headers['content-length'] = Buffer.byteLength(rewrittenBody);
    if (typeof active.bridgeConfig.apiKey === 'string' && active.bridgeConfig.apiKey) {
      headers['authorization'] = `Bearer ${active.bridgeConfig.apiKey}`;
    }

    const abortController = new AbortController();
    const onCloseAbort = (): void => {
      if (!res.writableEnded) abortController.abort();
    };
    if (typeof req.on === 'function') req.on('aborted', onCloseAbort);
    if (typeof res.on === 'function') res.on('close', onCloseAbort);

    const forwardUrl = `http://127.0.0.1:${active.bridgeConfig.port}${req.url || '/v1/chat/completions'}`;
    try {
      const result = await requestRetry.forwardWithRetry({
        url: forwardUrl,
        headers,
        body: rewrittenBody,
        res,
        signal: abortController.signal,
        onRetry: ({ attempt, delayMs, decision }) => {
          if (!requestRetry.hasFlushed(res)) {
            process.stderr.write(`[gateway] retrying "${bridgeName}" (attempt ${attempt + 1}) after ${decision.reason} in ${delayMs}ms\n`);
          }
        }
      });

      if (result.delivered && result.response && result.response.kind === 'response') {
        gatewayRouter.pipeWithModelRewrite(result.response.body, res, { baseModel: targetModel, originalModel: model });
        return undefined;
      }
      if (!res.headersSent && result.error) {
        return gatewayRouter.sendJson(res, result.error.error.final_status || 502, result.error);
      }
      if (!res.writableEnded) res.end();
      return undefined;
    } finally {
      if (typeof req.removeListener === 'function') req.removeListener('aborted', onCloseAbort);
      if (typeof res.removeListener === 'function') res.removeListener('close', onCloseAbort);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!res.headersSent) {
      const status = msg === 'PAYLOAD_TOO_LARGE' ? 413 : 500;
      gatewayRouter.sendJson(res, status, { error: { message: msg, type: 'internal_error' } });
    }
    return undefined;
  }
}

const anthropicMessagesToOpenAi = gatewayAdapters.anthropicMessagesToOpenAi;
const extractAnthropicSystemText = gatewayAdapters.extractAnthropicSystemText;
const anthropicToolsToOpenAi = gatewayAdapters.anthropicToolsToOpenAi;
const openAIResponseToAnthropic = gatewayAdapters.openAIResponseToAnthropic;
const handleAnthropicMessages = gatewayAdapters.handleAnthropicMessages;
const handleGeminiRequest = gatewayAdapters.handleGeminiRequest;
const resolveBridgeAndModel = gatewayRouter.resolveBridgeAndModel;
const pipeWithModelRewrite = gatewayRouter.pipeWithModelRewrite;

export {
  startGateway,
  stopGateway,
  getGatewayServer,
  handleGetModels,
  handleChatCompletions,
  anthropicMessagesToOpenAi,
  extractAnthropicSystemText,
  anthropicToolsToOpenAi,
  openAIResponseToAnthropic,
  handleAnthropicMessages,
  handleGeminiRequest,
  resolveBridgeAndModel,
  pipeWithModelRewrite
};
