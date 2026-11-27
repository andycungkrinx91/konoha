/**
 * HTTP/SSE gateway routing, model resolution, header sanitization, and chunked model rewriting.
 */

import * as http from 'node:http';
import { getConfigValue } from '../config_access';

export interface ActiveBridgeEntry {
  bridgeConfig: { port: number; [key: string]: unknown };
  [key: string]: unknown;
}

export interface BridgeCacheEntry {
  data: Array<{ id: string }>;
  timestamp: number;
}

export interface BridgeTarget {
  active: ActiveBridgeEntry;
  bridgeName: string;
  targetModel: string;
}

export interface PipeRewriteOptions {
  baseModel?: string;
  originalModel?: string;
  onActivity?: () => void;
}

export const httpAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 60000,
  maxSockets: 256,
  maxFreeSockets: 64,
  timeout: 120000
});

export const bridgeModelsCache = new Map<string, BridgeCacheEntry>();
export const CACHE_TTL_MS = 30000;
export const STREAM_TIMEOUT_MS = Number(getConfigValue('stream_timeout_ms'));
export const STREAM_INACTIVITY_MS = 45000;

export function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

function parseBridgeModelsBuffer(chunks: Buffer[]): Array<{ id: string }> | null {
  try {
    const json = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { data?: unknown };
    return Array.isArray(json?.data) ? (json.data as Array<{ id: string }>) : null;
  } catch {
    return null;
  }
}

const MAX_BRIDGE_MODELS_BYTES = 2 * 1024 * 1024;
const MAX_STREAM_LINE_BUFFER_BYTES = 16 * 1024 * 1024;

function sendBridgeModelsRequest(
  port: number,
  agent: http.Agent,
  resolve: (models: Array<{ id: string }> | null) => void
): void {
  let settled = false;
  let ended = false;
  const finish = (models: Array<{ id: string }> | null): void => {
    if (settled) return;
    settled = true;
    resolve(models);
  };
  const clientReq = http.get(`http://127.0.0.1:${port}/v1/models`, { agent }, (clientRes) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    clientRes.on('data', (chunk: Buffer) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_BRIDGE_MODELS_BYTES) {
        clientRes.destroy();
        finish(null);
        return;
      }
      chunks.push(chunk);
    });
    clientRes.on('error', () => finish(null));
    clientRes.on('aborted', () => finish(null));
    clientRes.on('end', () => {
      ended = true;
      finish(parseBridgeModelsBuffer(chunks));
    });
    clientRes.on('close', () => {
      if (!ended) finish(null);
    });
  });
  clientReq.on('error', () => finish(null));
  clientReq.setTimeout(3000, () => {
    clientReq.destroy();
    finish(null);
  });
}

function fetchModelsFromBridge(port: number, agent: http.Agent): Promise<Array<{ id: string }> | null> {
  return new Promise((resolve) => sendBridgeModelsRequest(port, agent, resolve));
}

export async function getBridgeModels(bridgeName: string, activeBridge: ActiveBridgeEntry): Promise<Set<string>> {
  const now = Date.now();
  const existing = bridgeModelsCache.get(bridgeName);
  if (existing && (now - existing.timestamp) < CACHE_TTL_MS) {
    return new Set(existing.data.map((m) => m.id));
  }

  const models = await fetchModelsFromBridge(activeBridge.bridgeConfig.port, httpAgent);
  if (models) {
    bridgeModelsCache.set(bridgeName, { data: models, timestamp: Date.now() });
    return new Set(models.map((m) => m.id));
  }
  return new Set();
}

export async function populateBridgeModels(
  name: string,
  active: ActiveBridgeEntry,
  bridgeModelMap: Map<string, { bridgeName: string; bridge: ActiveBridgeEntry }>
): Promise<void> {
  const models = await getBridgeModels(name, active);
  for (const modelId of models) {
    if (!bridgeModelMap.has(modelId)) {
      bridgeModelMap.set(modelId, { bridgeName: name, bridge: active });
    }
  }
}

function matchPrefixBridge(
  model: string,
  activeBridges: Map<string, ActiveBridgeEntry>,
  bridgeModelMap: Map<string, { bridgeName: string; bridge: ActiveBridgeEntry }>
): BridgeTarget | null {
  for (const [name, active] of activeBridges.entries()) {
    const prefix = `${name}-`;
    if (model.startsWith(prefix)) {
      const targetModel = bridgeModelMap.has(model) ? model : model.substring(prefix.length);
      return { active, bridgeName: name, targetModel };
    }
  }
  return null;
}

export async function resolveBridgeAndModel(
  model: unknown,
  activeBridges: Map<string, ActiveBridgeEntry>
): Promise<BridgeTarget | null> {
  if (!model || typeof model !== 'string') return null;

  const bridgeModelMap = new Map<string, { bridgeName: string; bridge: ActiveBridgeEntry }>();
  for (const [name, active] of activeBridges.entries()) {
    await populateBridgeModels(name, active, bridgeModelMap);
  }

  const prefixMatch = matchPrefixBridge(model, activeBridges, bridgeModelMap);
  if (prefixMatch) return prefixMatch;

  const matched = bridgeModelMap.get(model);
  if (matched) {
    return { active: matched.bridge, bridgeName: matched.bridgeName, targetModel: model };
  }

  if (activeBridges.size > 0) {
    const fallbackName = activeBridges.keys().next().value;
    const active = fallbackName ? activeBridges.get(fallbackName) : undefined;
    if (active && fallbackName) return { active, bridgeName: fallbackName, targetModel: model };
  }
  return null;
}

export function sanitizeForwardHeaders(reqHeaders: http.IncomingHttpHeaders): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(reqHeaders)) {
    if (value === undefined) continue;
    const lower = name.toLowerCase();
    if (/^(authorization|x-api-key|x-forwarded[-_]for|x-forwarded[-_]proto|x-request-id|x-client-|x-konoha-gateway|cookie|proxy-authorization|x-auth-token)/.test(lower)) {
      continue;
    }
    headers[name] = Array.isArray(value) ? value.join(', ') : value;
  }
  delete headers['accept-encoding'];
  delete headers['Accept-Encoding'];
  return headers;
}

interface BodyReadState {
  chunks: Buffer[];
  totalBytes: number;
  overflow: boolean;
}

function trackBodyChunk(chunk: Buffer, state: BodyReadState, maxBytes: number, req: http.IncomingMessage): boolean {
  state.totalBytes += chunk.length;
  if (state.totalBytes > maxBytes) {
    state.overflow = true;
    req.destroy();
    return false;
  }
  state.chunks.push(chunk);
  return true;
}

export function readBody(req: http.IncomingMessage, maxBytes: number = 200 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const state: BodyReadState = { chunks: [], totalBytes: 0, overflow: false };
    let settled = false;
    const finishResolve = (val: string): void => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const finishReject = (err: Error): void => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk: Buffer) => {
      if (!trackBodyChunk(chunk, state, maxBytes, req)) finishReject(new Error('PAYLOAD_TOO_LARGE'));
    });
    req.on('end', () => finishResolve(Buffer.concat(state.chunks).toString('utf8')));
    req.on('aborted', () => finishReject(new Error('Request aborted')));
    req.on('close', () => {
      if (!state.overflow && !req.complete) {
        finishReject(new Error('Request closed before completion'));
      }
    });
    req.on('error', (err: Error) => finishReject(err));
  });
}

function handleUnmodifiedStream(forwardRes: http.IncomingMessage, res: http.ServerResponse, onActivity?: () => void): void {
  let ended = false;
  const onDownstreamClose = (): void => {
    if (!res.writableEnded && typeof forwardRes.destroy === 'function') forwardRes.destroy();
  };
  const cleanup = (): void => {
    if (typeof res.removeListener === 'function') res.removeListener('close', onDownstreamClose);
  };
  if (typeof res.on === 'function') res.on('close', onDownstreamClose);
  forwardRes.pipe(res, { end: false });
  forwardRes.on('data', () => { if (onActivity) onActivity(); });
  forwardRes.on('end', () => {
    ended = true;
    cleanup();
    if (!res.writableEnded) res.end();
  });
  forwardRes.on('aborted', () => {
    cleanup();
    if (!res.writableEnded) res.end();
  });
  forwardRes.on('close', () => {
    cleanup();
    if (!ended && !res.writableEnded) res.end();
  });
  forwardRes.on('error', () => {
    cleanup();
    if (!res.headersSent) {
      sendJson(res, 502, { error: { message: 'Upstream bridge stream error', type: 'gateway_error' } });
      return;
    }
    if (!res.writableEnded) res.end();
  });
}

function rewriteChunkLine(line: string, modelRegex: RegExp, modelRegexSSE: RegExp, originalModel: string): string {
  return line
    .replace(modelRegex, (_m, prefix: string) => `${prefix}"${originalModel}"`)
    .replace(modelRegexSSE, (_m, prefix: string) => `${prefix}"${originalModel}"`);
}

interface StreamContext {
  res: http.ServerResponse;
  modelRegex: RegExp;
  modelRegexSSE: RegExp;
  baseModel: string;
  originalModel: string;
  onActivity?: () => void;
}

function handleChunkData(chunk: Buffer, state: { buffer: string; overflow?: boolean }, context: StreamContext): boolean {
  state.buffer += chunk.toString('utf8');
  if (context.onActivity) context.onActivity();
  if (Buffer.byteLength(state.buffer, 'utf8') > MAX_STREAM_LINE_BUFFER_BYTES) {
    state.overflow = true;
    return false;
  }
  const lines = state.buffer.split('\n');
  state.buffer = lines.pop() ?? '';
  for (const line of lines) {
    if (context.res.writableEnded) break;
    context.res.write(`${rewriteChunkLine(line, context.modelRegex, context.modelRegexSSE, context.originalModel)}\n`);
  }
  return true;
}

function handleStreamEnd(state: { buffer: string }, context: StreamContext): void {
  if (state.buffer && !context.res.writableEnded) {
    let rewritten = rewriteChunkLine(state.buffer, context.modelRegex, context.modelRegexSSE, context.originalModel);
    if (rewritten === state.buffer) rewritten = state.buffer.replaceAll(context.baseModel, context.originalModel);
    context.res.write(rewritten);
  }
  if (!context.res.writableEnded) context.res.end();
}

export function pipeWithModelRewrite(
  forwardRes: http.IncomingMessage,
  res: http.ServerResponse,
  options: PipeRewriteOptions
): void {
  const { baseModel, originalModel, onActivity } = options;
  const headers: http.IncomingHttpHeaders = { ...forwardRes.headers };
  delete headers['content-length'];
  res.writeHead(forwardRes.statusCode ?? 200, headers);
  if (onActivity) onActivity();

  if (!baseModel || !originalModel || baseModel === originalModel) {
    handleUnmodifiedStream(forwardRes, res, onActivity);
    return;
  }

  const escapedBase = baseModel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const context: StreamContext = {
    res,
    modelRegex: new RegExp(`("model"\\s*:\\s*)"${escapedBase}"(?!\\w)`),
    modelRegexSSE: new RegExp(`(data:\\s*"model"\\s*:\\s*)"${escapedBase}"(?!\\w)`),
    baseModel,
    originalModel,
    onActivity
  };
  const state = { buffer: '', overflow: false };
  let settled = false;
  let ended = false;
  const onDownstreamClose = (): void => {
    if (!res.writableEnded && typeof forwardRes.destroy === 'function') forwardRes.destroy();
  };
  const cleanup = (): void => {
    if (typeof res.removeListener === 'function') res.removeListener('close', onDownstreamClose);
  };
  if (typeof res.on === 'function') res.on('close', onDownstreamClose);

  forwardRes.on('data', (chunk: Buffer) => {
    if (settled) return;
    if (!handleChunkData(chunk, state, context)) {
      settled = true;
      cleanup();
      if (typeof forwardRes.destroy === 'function') forwardRes.destroy();
      if (!res.writableEnded) res.end();
    }
  });
  forwardRes.on('end', () => {
    ended = true;
    if (settled) return;
    settled = true;
    cleanup();
    handleStreamEnd(state, context);
  });
  forwardRes.on('aborted', () => {
    if (settled) return;
    settled = true;
    cleanup();
    if (!res.writableEnded) res.end();
  });
  forwardRes.on('close', () => {
    if (!ended && !settled) {
      settled = true;
      cleanup();
      if (!res.writableEnded) res.end();
    }
  });
  forwardRes.on('error', () => {
    if (settled) return;
    settled = true;
    cleanup();
    if (!res.writableEnded) res.end();
  });
}
