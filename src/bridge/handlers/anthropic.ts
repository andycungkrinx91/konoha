'use strict';

import crypto = require('crypto');
import fs = require('fs');
import path = require('path');
import utils = require('../utils');
import models = require('../models');
import images = require('../images');
import sanitize = require('../sanitize');
import anthropicFormat = require('./anthropic_format');

type RawSidecarModule = typeof import('../sidecar/raw');
type RawToolCall = import('../sidecar/raw').RawToolCall;
type RawChatMessage = import('../sidecar/raw').RawChatMessage;
type RawToolDefinition = import('../sidecar/raw').RawToolDefinition;

function loadRawSidecar(): RawSidecarModule {
  const srcRaw = path.resolve(__dirname, '../../../src/bridge/sidecar/raw.js');
  if (fs.existsSync(srcRaw)) return require(srcRaw) as RawSidecarModule;
  return require('../sidecar/raw') as RawSidecarModule;
}

export interface GatewayAdapterResponse extends utils.JsonResponseLike, utils.StreamResponseLike {
  headersSent?: boolean;
  writableEnded?: boolean;
  writeHead(statusCode: number, headers?: Record<string, string>): void;
  write(chunk: string): unknown;
  end(body?: string): void;
}

export type AnthropicHandlerContext = utils.BridgeUiContext & import('../sidecar/raw').RawInferenceContext & {
  bridgeConfig?: import('../sidecar/raw').RawBridgeConfig;
  requestedModel?: string;
  lastResponseTimestamp: number;
  MIN_REQUEST_INTERVAL_MS: number;
  chatRequestsInFlight: number;
  MAX_CONCURRENT_REQUESTS: number;
};

export interface AnthropicMessagesRequest extends utils.ReadableRequestLike {}

function usageWire(raw: unknown): Record<string, number> | null {
  const ga = require('../gateway_adapters') as {
    buildAnthropicUsage: (r: unknown) => Record<string, unknown>;
    anthropicUsageWire: (u: unknown) => Record<string, number>;
  };
  const wire = ga.anthropicUsageWire(ga.buildAnthropicUsage(raw));
  if (typeof wire.input_tokens !== 'number' || typeof wire.output_tokens !== 'number') return null;
  return wire;
}

function recordUsage(ctx: AnthropicHandlerContext, raw: { usage?: unknown } | null | undefined, stream: boolean): void {
  try {
    const pul = require('../../provider_usage_logger') as {
      recordProviderUsage: (e: Record<string, unknown>) => unknown;
      PROVIDER_USAGE_SOURCES: { GATEWAY: string };
    };
    pul.recordProviderUsage({
      source: pul.PROVIDER_USAGE_SOURCES.GATEWAY,
      usage: raw && raw.usage,
      provider: (ctx.bridgeConfig && ctx.bridgeConfig.provider) || null,
      model: ctx.requestedModel || null,
      stream
    });
  } catch (_) { /* telemetry must never break a response */ }
}

const VALUE_TO_MODEL_ENUM: Readonly<Record<number, string>> = {
  1018: 'MODEL_PLACEHOLDER_M18',
  1037: 'MODEL_PLACEHOLDER_M16',
  1036: 'MODEL_PLACEHOLDER_M36',
  1035: 'MODEL_PLACEHOLDER_M35',
  1026: 'MODEL_PLACEHOLDER_M26',
  342: 'MODEL_OPENAI_GPT_OSS_120B_MEDIUM'
};

function ensureAnthropicStreamHeaders(res: GatewayAdapterResponse): void {
  if (res.headersSent) return;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.writeHead(200);
}

function writeAnthropicEvent(res: GatewayAdapterResponse, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function sendUsageUnavailable(res: GatewayAdapterResponse, isStream: boolean): void {
  const { USAGE_UNAVAILABLE_MESSAGE } = require('../gateway_adapters') as { USAGE_UNAVAILABLE_MESSAGE: string };
  const body = { type: 'error', error: { type: 'api_error', message: USAGE_UNAVAILABLE_MESSAGE } };
  if (isStream) {
    ensureAnthropicStreamHeaders(res);
    writeAnthropicEvent(res, 'error', body);
    res.end();
    return;
  }
  utils.sendJson(res, 502, body);
}

function streamRawAnthropicResponse(
  res: GatewayAdapterResponse,
  raw: { content?: string | null; toolCalls?: RawToolCall[] | null; usage?: unknown },
  responseText: string,
  msgId: string,
  model: string
): void {
  const wireUsage = usageWire(raw);
  if (!wireUsage) {
    sendUsageUnavailable(res, true);
    return;
  }
  ensureAnthropicStreamHeaders(res);
  writeAnthropicEvent(res, 'message_start', {
    type: 'message_start',
    message: anthropicFormat.buildAnthropicMessage(msgId, model, wireUsage)
  });
  if (raw.toolCalls && raw.toolCalls.length > 0) {
    for (let i = 0; i < raw.toolCalls.length; i++) {
      const tc = raw.toolCalls[i];
      writeAnthropicEvent(res, 'content_block_start', {
        type: 'content_block_start',
        index: i,
        content_block: { type: 'tool_use', id: tc.id, name: tc.function?.name, input: {} }
      });
      writeAnthropicEvent(res, 'content_block_delta', {
        type: 'content_block_delta',
        index: i,
        delta: { type: 'input_json_delta', partial_json: tc.function?.arguments || '{}' }
      });
      writeAnthropicEvent(res, 'content_block_stop', { type: 'content_block_stop', index: i });
    }
    writeAnthropicEvent(res, 'message_delta', {
      type: 'message_delta',
      delta: { stop_reason: 'tool_use', stop_sequence: null },
      usage: wireUsage
    });
  } else {
    writeAnthropicEvent(res, 'content_block_start', {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' }
    });
    if (responseText) {
      writeAnthropicEvent(res, 'content_block_delta', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: responseText }
      });
    }
    writeAnthropicEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 0 });
    writeAnthropicEvent(res, 'message_delta', {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: wireUsage
    });
  }
  writeAnthropicEvent(res, 'message_stop', { type: 'message_stop' });
  res.end();
}

function sendNonStreamAnthropicResponse(
  res: GatewayAdapterResponse,
  raw: { content?: string | null; toolCalls?: RawToolCall[] | null; usage?: unknown },
  responseText: string,
  msgId: string,
  modelKey: string
): void {
  const content: Array<Record<string, unknown>> = [];
  if (raw.toolCalls && raw.toolCalls.length > 0) {
    for (const tc of raw.toolCalls) {
      let input: unknown;
      try { input = JSON.parse(tc.function?.arguments || '{}'); } catch { input = {}; }
      content.push({ type: 'tool_use', id: tc.id, name: tc.function?.name, input });
    }
  }
  if (responseText) content.push({ type: 'text', text: responseText });
  const wireUsage = usageWire(raw);
  if (!wireUsage) {
    sendUsageUnavailable(res, false);
    return;
  }
  utils.sendJson(res, 200, {
    id: `msg_${msgId}`,
    type: 'message',
    role: 'assistant',
    model: modelKey,
    content,
    stop_reason: raw.toolCalls ? 'tool_use' : 'end_turn',
    stop_sequence: null,
    usage: wireUsage
  });
}

function handleAnthropicError(ctx: AnthropicHandlerContext, err: unknown, res: GatewayAdapterResponse): void {
  const errObj = err as { message?: string; isUpstreamError?: boolean; statusCode?: number };
  const rawMsg = errObj && errObj.message ? errObj.message : String(err);
  utils.log(ctx, `⚠️ [Anthropic] Raw inference failed: ${rawMsg}`);
  const isRateLimit =
    rawMsg.includes('capacity') ||
    rawMsg.includes('429') ||
    rawMsg.includes('RESOURCE_EXHAUSTED') ||
    rawMsg.toLowerCase().includes('sse read timed out') ||
    rawMsg.includes('H2 connect') ||
    rawMsg.includes('H2 timeout') ||
    rawMsg.includes('Sidecar not discovered') ||
    rawMsg.includes('No reachable LS port') ||
    rawMsg.includes('empty content') ||
    rawMsg.includes('HTTP 500') ||
    rawMsg.includes('INTERNAL') ||
    rawMsg.includes('ECONNRESET') ||
    rawMsg.includes('socket hang up');
  let status = isRateLimit ? 429 : 502;
  let errType = isRateLimit ? 'rate_limit_error' : 'api_error';
  let message = `Upstream error: ${utils.extractProviderError(rawMsg)}`;

  if (errObj && errObj.isUpstreamError && typeof errObj.statusCode === 'number') {
    status = errObj.statusCode;
    message = rawMsg;
    if (status === 401) errType = 'authentication_error';
    else if (status === 403) errType = 'permission_error';
    else if (status === 429) errType = 'rate_limit_error';
    else if (status === 400) errType = 'invalid_request_error';
  }

  const retryAfterSecs = utils.parseRetryAfter(rawMsg);
  utils.log(
    ctx,
    `🛑 [Anthropic][${errObj && errObj.isUpstreamError ? 'upstream' : isRateLimit ? 'rate_limit' : 'server_error'}→${status}] returning ${status} (Retry-After: ${retryAfterSecs}s): ${rawMsg.substring(0, 120)}`
  );
  const errBody = { type: 'error', error: { type: errType, message } };
  if (!res.headersSent) {
    res.setHeader('Retry-After', String(retryAfterSecs));
    utils.sendJson(res, status, errBody);
  } else if (!res.writableEnded) {
    writeAnthropicEvent(res, 'error', errBody);
    res.end();
  }
}

interface AnthropicIncomingPayload {
  stream?: boolean;
  model?: string;
  system?: unknown;
  messages?: unknown[];
  tools?: unknown;
}

async function handleAnthropicMessages(
  ctx: AnthropicHandlerContext,
  req: AnthropicMessagesRequest,
  res: GatewayAdapterResponse
): Promise<unknown> {
  const body = await utils.readBody(req);
  let payload: AnthropicIncomingPayload;
  try {
    payload = JSON.parse(body) as AnthropicIncomingPayload;
  } catch {
    return utils.sendJson(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: 'Invalid JSON' } });
  }

  const isStream = payload.stream === true;
  const msgId = crypto.randomUUID().replace(/-/g, '').substring(0, 24);
  const resolved = models.resolveModel(payload.model);
  ctx.requestedModel = payload.model;

  if (ctx.bridgeConfig?.provider === 'openai') {
    return handleAnthropicToOpenAi(ctx, req, res, isStream, payload, msgId);
  }

  utils.log(ctx, `📡 [Anthropic] Model: ${resolved.key} (enum=${resolved.value})`);
  const modelEnum = typeof resolved.value === 'number' ? VALUE_TO_MODEL_ENUM[resolved.value] : undefined;
  if (!modelEnum) {
    const msg = `No raw model enum mapping for value ${resolved.value}.`;
    return utils.sendJson(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: msg } });
  }

  const now = Date.now();
  if (now - ctx.lastResponseTimestamp < ctx.MIN_REQUEST_INTERVAL_MS) {
    return utils.sendJson(res, 429, { type: 'error', error: { type: 'rate_limit_error', message: 'Rate limited — please wait.' } });
  }

  let openAiMessages = anthropicFormat.anthropicMessagesToOpenAi(payload.system, payload.messages || []) as RawChatMessage[];
  let openAiTools = anthropicFormat.anthropicToolsToOpenAi(payload.tools) as RawToolDefinition[] | null;
  const sanitized = sanitize.sanitizeRequest({ messages: openAiMessages, tools: openAiTools }) as {
    messages: RawChatMessage[];
    tools: RawToolDefinition[] | null;
  };
  openAiMessages = sanitized.messages;
  openAiTools = sanitized.tools;

  if (ctx.chatRequestsInFlight >= ctx.MAX_CONCURRENT_REQUESTS) {
    return utils.sendJson(res, 429, { type: 'error', error: { type: 'rate_limit_error', message: 'Too many concurrent requests.' } });
  }

  ctx.chatRequestsInFlight++;
  utils.log(ctx, `📡 [Anthropic] Requests in flight: ${ctx.chatRequestsInFlight}`);

  let keepAliveTimer: NodeJS.Timeout | null = null;
  let preStreamTimer: NodeJS.Timeout | null = null;
  let headersSentForStream = false;

  const initiateStream = (): void => {
    if (isStream && !headersSentForStream) {
      ensureAnthropicStreamHeaders(res);
      headersSentForStream = true;
    }
  };

  if (isStream) {
    preStreamTimer = setTimeout(() => initiateStream(), 2000);
    keepAliveTimer = setInterval(() => {
      initiateStream();
      writeAnthropicEvent(res, 'ping', { type: 'ping' });
    }, 4500);
  }

  let imgs: images.SidecarImagePayload[] = [];
  try {
    imgs = await images.extractAllImages(ctx, openAiMessages);
    if (imgs.length > 0) utils.log(ctx, `🖼️ Extracted ${imgs.length} image(s) from Anthropic messages`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    utils.log(ctx, `⚠️ Image extraction failed: ${msg}`);
  }

  try {
    utils.log(ctx, `🧠 [Anthropic] Trying raw inference (${modelEnum})...`);
    const raw = await loadRawSidecar().callRawInference(ctx, openAiMessages, modelEnum, openAiTools, imgs);
    if (!raw || (!raw.content && !raw.toolCalls)) {
      throw new Error('Raw inference returned empty content');
    }
    const responseText = raw.content || '';
    utils.log(ctx, `✅ [Anthropic] Raw inference succeeded (${responseText.length} chars)`);
    recordUsage(ctx, raw, isStream);

    if (isStream) {
      initiateStream();
      streamRawAnthropicResponse(res, raw, responseText, msgId, resolved.key);
    } else {
      sendNonStreamAnthropicResponse(res, raw, responseText, msgId, resolved.key);
    }
  } catch (err) {
    handleAnthropicError(ctx, err, res);
  } finally {
    if (keepAliveTimer) clearInterval(keepAliveTimer);
    if (preStreamTimer) clearTimeout(preStreamTimer);
    ctx.chatRequestsInFlight--;
    ctx.lastResponseTimestamp = Date.now();
  }
  return undefined;
}

async function handleCountTokens(
  ctx: AnthropicHandlerContext,
  req: AnthropicMessagesRequest,
  res: GatewayAdapterResponse
): Promise<void> {
  try {
    await utils.readBody(req);
  } catch {
    // ignore
  }
  utils.log(ctx, '📡 [Anthropic] count_tokens preflight — returning mock');
  utils.sendJson(res, 200, { input_tokens: 0 });
}

function streamAnthropicToOpenAi(
  res: GatewayAdapterResponse,
  responseText: string,
  msgId: string,
  model: string,
  usage: Record<string, number> | null
): void {
  if (!usage) {
    sendUsageUnavailable(res, true);
    return;
  }
  ensureAnthropicStreamHeaders(res);

  writeAnthropicEvent(res, 'message_start', {
    type: 'message_start',
    message: anthropicFormat.buildAnthropicMessage(msgId, model, usage)
  });
  writeAnthropicEvent(res, 'content_block_start', {
    type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' }
  });
  writeAnthropicEvent(res, 'content_block_delta', {
    type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: responseText }
  });
  writeAnthropicEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 0 });
  writeAnthropicEvent(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: responseText ? 'end_turn' : 'tool_use', stop_sequence: null },
    usage
  });
  writeAnthropicEvent(res, 'message_stop', { type: 'message_stop' });
  res.end();
}

async function handleAnthropicToOpenAi(
  ctx: AnthropicHandlerContext,
  _req: AnthropicMessagesRequest,
  res: GatewayAdapterResponse,
  ...rest: [boolean, AnthropicIncomingPayload, string]
): Promise<void> {
  const [isStream, payload, msgId] = rest;
  let openAiMessages = anthropicFormat.anthropicMessagesToOpenAi(payload.system, payload.messages || []) as RawChatMessage[];
  let openAiTools = anthropicFormat.anthropicToolsToOpenAi(payload.tools) as RawToolDefinition[] | null;

  const sanitized = sanitize.sanitizeRequest({ messages: openAiMessages, tools: openAiTools }) as {
    messages: RawChatMessage[];
    tools: RawToolDefinition[] | null;
  };
  openAiMessages = sanitized.messages;
  openAiTools = sanitized.tools;

  ctx.requestedModel = payload.model;
  const modelKey = ctx.requestedModel || '';

  try {
    const raw = await loadRawSidecar().callRawInference(ctx, openAiMessages, null, openAiTools, []);
    if (!raw || (!raw.content && !raw.toolCalls)) throw new Error('Empty response');

    const responseText = raw.content || '';
    recordUsage(ctx, raw, isStream);
    if (isStream) {
      streamAnthropicToOpenAi(res, responseText, msgId, modelKey, usageWire(raw));
    } else {
      sendNonStreamAnthropicResponse(res, raw, responseText, msgId, modelKey);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const { sendAnthropicErrorResponse } = require('../gateway_adapters') as {
      sendAnthropicErrorResponse: (r: GatewayAdapterResponse, code: number, t: string, m: string, s: boolean) => void;
    };
    sendAnthropicErrorResponse(res, 500, 'api_error', msg, isStream);
  }
}

export { handleAnthropicMessages, handleCountTokens, handleAnthropicToOpenAi };
