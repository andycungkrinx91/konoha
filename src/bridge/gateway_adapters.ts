'use strict';

import http = require('http');
import gatewayRouter = require('./gateway_router');
import toolPayload = require('./tool_payload');
import tokenUsage = require('../token_usage');
import providerUsageLogger = require('../provider_usage_logger');
import requestBudget = require('./request_budget');
import streamUsage = require('./stream_usage');

const USAGE_UNAVAILABLE_MESSAGE =
  'Upstream reported no token usage; refusing to emit a schema-invalid Anthropic response';

export interface AnthropicToolLike {
  name: string;
  description?: string;
  input_schema?: Record<string, unknown>;
}
export interface AnthropicContentBlockLike {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
  source?: { media_type?: string; data?: string };
}
export interface AnthropicMessageLike {
  role?: string;
  content?: unknown;
  [key: string]: unknown;
}
export interface OpenAiToolCallLike {
  id: string;
  type: string;
  function: { name: string; arguments: string };
}
interface ConvertBlockState {
  textParts: Array<Record<string, unknown>>;
  toolCalls: OpenAiToolCallLike[];
  toolResults: Array<{ role: string; tool_call_id: string; content: unknown }>;
}
interface OpenAiRespLike {
  usage?: unknown;
  choices?: Array<{
    message?: { content?: string | null; tool_calls?: OpenAiToolCallLike[] };
    finish_reason?: string;
  }>;
}
interface AnthropicBodyInput {
  [key: string]: unknown;
  system?: unknown;
  messages?: AnthropicMessageLike[];
  tools?: AnthropicToolLike[];
  stream?: boolean;
  temperature?: number;
  max_tokens?: number;
  top_p?: number;
  stop_sequences?: unknown;
  compactContext?: boolean;
  model?: unknown;
}
interface StreamDeltaToolCall {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

function recordUpstreamUsage(usage: unknown, meta: Record<string, unknown>): void {
  try {
    providerUsageLogger.recordProviderUsage({
      source: providerUsageLogger.PROVIDER_USAGE_SOURCES.GATEWAY,
      usage,
      ...meta
    });
  } catch (_) { /* telemetry must never break a response */ }
}

function extractAnthropicSystemText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return (content as Array<{ type?: string; text?: string }>).map((b) => (b.type === 'text' ? (b.text || '') : '')).join('');
  }
  return '';
}

function resolveClient(): string {
  try {
    const logger = require('../tools_savings_logger') as { detectActiveClient?: () => string };
    return (typeof logger.detectActiveClient === 'function' ? logger.detectActiveClient() : '') || 'unattributed';
  } catch (_) {
    return 'unattributed';
  }
}

function convertContentBlock(block: AnthropicContentBlockLike, state: ConvertBlockState): void {
  if (block.type === 'text') {
    state.textParts.push({ type: 'text', text: block.text || '' });
    return;
  }
  if (block.type === 'image' && block.source) {
    state.textParts.push({
      type: 'image_url',
      image_url: { url: `data:${block.source.media_type || 'image/png'};base64,${block.source.data}` }
    });
    return;
  }
  if (block.type === 'tool_use') {
    state.toolCalls.push({
      id: block.id || 'call_unknown',
      type: 'function',
      function: {
        name: block.name || '',
        arguments: typeof block.input === 'string' ? block.input : JSON.stringify(block.input || {})
      }
    });
    return;
  }
  if (block.type === 'tool_result') {
    const resultContent = Array.isArray(block.content)
      ? (block.content as Array<{ type?: string; text?: string }>).map((c) => (c.type === 'text' ? (c.text || '') : '')).filter(Boolean).join('\n')
      : block.content || '';
    state.toolResults.push({
      role: 'tool',
      tool_call_id: block.tool_use_id || '',
      content: resultContent
    });
  }
}

function pushConvertedBlocks(role: string | undefined, state: ConvertBlockState, result: Array<Record<string, unknown>>): void {
  if (state.toolResults.length > 0) {
    if (state.textParts.length > 0) result.push({ role: 'user', content: state.textParts });
    result.push(...state.toolResults);
    return;
  }
  if (state.toolCalls.length > 0) {
    result.push({ role: 'assistant', content: state.textParts, tool_calls: state.toolCalls });
    return;
  }
  result.push({ role, content: state.textParts });
}

function processSingleAnthropicMessage(msg: AnthropicMessageLike, result: Array<Record<string, unknown>>): void {
  const role = msg.role;
  const content = msg.content;
  if (typeof content === 'string') {
    result.push({ role, content });
    return;
  }
  if (!Array.isArray(content)) {
    result.push({ role, content: '' });
    return;
  }
  const state: ConvertBlockState = { textParts: [], toolCalls: [], toolResults: [] };
  for (const block of content as AnthropicContentBlockLike[]) convertContentBlock(block, state);
  pushConvertedBlocks(role, state, result);
}

function anthropicMessagesToOpenAi(system: unknown, messages: AnthropicMessageLike[]): Array<Record<string, unknown>> {
  const result: Array<Record<string, unknown>> = [];
  if (system) {
    result.push({ role: 'system', content: typeof system === 'string' ? system : extractAnthropicSystemText(system) });
  }
  for (const msg of messages) {
    processSingleAnthropicMessage(msg, result);
  }
  return result;
}

function anthropicToolsToOpenAi(tools: AnthropicToolLike[] | null | undefined): Array<Record<string, unknown>> | null {
  if (!tools || tools.length === 0) return null;
  return tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description || '',
      parameters: t.input_schema || { type: 'object', properties: {} }
    }
  }));
}

function buildAnthropicUsage(openAiResp: { usage?: unknown } | null | undefined): Record<string, number | null> {
  const measured = tokenUsage.normalizeUsage(openAiResp && openAiResp.usage);
  const result: Record<string, number | null> = {
    input_tokens: measured.available ? measured.input_tokens : null,
    output_tokens: measured.available ? measured.output_tokens : null
  };
  if (measured.cache_read_input_tokens !== null) result.cache_read_input_tokens = measured.cache_read_input_tokens;
  return result;
}

function anthropicUsageWire(usage: Record<string, unknown> | null | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(usage || {})) {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) out[key] = value;
  }
  return out;
}

function completeAnthropicUsage(openAiResp: { usage?: unknown } | null | undefined): Record<string, number> | null {
  const wire = anthropicUsageWire(buildAnthropicUsage(openAiResp));
  if (typeof wire.input_tokens !== 'number' || typeof wire.output_tokens !== 'number') return null;
  return wire;
}

function sendAnthropicErrorResponse(
  res: http.ServerResponse,
  statusCode: number,
  errType: string,
  message: string,
  isStream: boolean
): void {
  const body = { type: 'error', error: { type: errType, message } };
  if (isStream) {
    if (!res.headersSent) res.writeHead(statusCode, { 'Content-Type': 'text/event-stream' });
    if (!res.writableEnded) {
      res.write(`event: error\ndata: ${JSON.stringify(body)}\n\n`);
      res.end();
    }
    return;
  }
  if (res.headersSent) {
    if (!res.writableEnded) res.end();
    return;
  }
  gatewayRouter.sendJson(res, statusCode, body);
}

function writeAnthropicToolCallBlocks(res: http.ServerResponse, toolCalls: OpenAiToolCallLike[], hasText: boolean): void {
  for (let i = 0; i < toolCalls.length; i++) {
    const tc = toolCalls[i];
    const idx = i + (hasText ? 1 : 0);
    res.write(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: idx, content_block: { type: 'tool_use', id: tc.id, name: tc.function.name, input: {} } })}\n\n`);
    res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: idx, delta: { type: 'input_json_delta', partial_json: tc.function.arguments || '{}' } })}\n\n`);
    res.write(`event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: idx })}\n\n`);
  }
}

function streamEmptyAnthropicMessage(res: http.ServerResponse, model: string, msgId: string, openAiResp: OpenAiRespLike): void {
  const usage = completeAnthropicUsage(openAiResp);
  if (!usage) {
    sendAnthropicErrorResponse(res, 502, 'api_error', USAGE_UNAVAILABLE_MESSAGE, true);
    return;
  }
  const startMessage = { id: `msg_${msgId}`, type: 'message', role: 'assistant', model: model || 'unknown', content: [], stop_reason: null, usage };
  res.write(`event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: startMessage })}\n\n`);
  res.write(`event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop', delta: { stop_reason: 'stop' } })}\n\n`);
  res.end();
}

function streamOpenAIResponseToAnthropic(openAiResp: OpenAiRespLike, options: { model: string; msgId: string; res: http.ServerResponse }): void {
  const { model, msgId, res } = options;
  const choices = openAiResp.choices || [];
  if (choices.length === 0) {
    streamEmptyAnthropicMessage(res, model, msgId, openAiResp);
    return;
  }
  const choice = choices[0];
  const msg = choice.message || {};
  const toolCalls = msg.tool_calls || [];
  const textContent = (msg.content || '').toString();
  const usage = completeAnthropicUsage(openAiResp);
  if (!usage) {
    sendAnthropicErrorResponse(res, 502, 'api_error', USAGE_UNAVAILABLE_MESSAGE, true);
    return;
  }
  const mainMessage = { id: `msg_${msgId}`, type: 'message', role: 'assistant', model: model || 'unknown', content: [], stop_reason: null, usage };
  res.write(`event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: mainMessage })}\n\n`);
  if (textContent) {
    res.write(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`);
    res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: textContent } })}\n\n`);
    res.write(`event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`);
  }
  writeAnthropicToolCallBlocks(res, toolCalls, Boolean(textContent));
  const stopReason = choice.finish_reason || 'stop';
  res.write(`event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: stopReason === 'tool_calls' ? 'tool_use' : 'end_turn', stop_sequence: null }, usage })}\n\n`);
  res.write('event: message_stop\ndata: {}\n\n');
  res.end();
}

function nonStreamOpenAIResponseToAnthropic(openAiResp: OpenAiRespLike, options: { model: string; msgId: string; res: http.ServerResponse }): void {
  const { model, msgId, res } = options;
  const choices = openAiResp.choices || [];
  const choice = choices[0] || {};
  const msg = choice.message || {};
  const toolCalls = msg.tool_calls || [];
  const textContent = (msg.content || '').toString();
  const contentBlocks: Array<Record<string, unknown>> = [];
  for (const tc of toolCalls) {
    let input: unknown;
    try { input = JSON.parse(tc.function.arguments || '{}'); } catch { input = {}; }
    contentBlocks.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input });
  }
  if (textContent) {
    contentBlocks.push({ type: 'text', text: textContent });
  }
  const usage = completeAnthropicUsage(openAiResp);
  if (!usage) {
    sendAnthropicErrorResponse(res, 502, 'api_error', USAGE_UNAVAILABLE_MESSAGE, false);
    return;
  }
  gatewayRouter.sendJson(res, 200, {
    id: `msg_${msgId}`,
    type: 'message',
    role: 'assistant',
    model: model || 'unknown',
    content: contentBlocks,
    stop_reason: toolCalls.length > 0 ? 'tool_use' : 'end_turn',
    stop_sequence: null,
    usage
  });
}

function openAIResponseToAnthropic(
  openAiResp: OpenAiRespLike,
  options: { model: string; msgId: string; isStream?: boolean; res: http.ServerResponse }
): void {
  if (options.isStream) {
    streamOpenAIResponseToAnthropic(openAiResp, options);
    return;
  }
  nonStreamOpenAIResponseToAnthropic(openAiResp, options);
}

function buildOpenAiPayloadFromAnthropic(
  body: AnthropicBodyInput,
  targetModel: string,
  bridgeConfig: streamUsage.BridgeStreamConfig | null | undefined
): Record<string, unknown> {
  const isStream = body.stream === true;
  const openAiPayload: Record<string, unknown> = {
    model: targetModel,
    messages: toolPayload.capToolOutputs(anthropicMessagesToOpenAi(body.system, body.messages || [])),
    stream: isStream,
    temperature: body.temperature,
    max_tokens: body.max_tokens,
    top_p: body.top_p,
    stop: body.stop_sequences
  };
  const tools = toolPayload.dedupeToolDefinitions(
    anthropicToolsToOpenAi(body.tools) as toolPayload.ToolDefinitionLike[] | null
  );
  if (Array.isArray(tools) && tools.length > 0) openAiPayload.tools = tools;
  if (body.compactContext === true) openAiPayload.compactContext = true;
  if (isStream && streamUsage.supportsStreamUsage(bridgeConfig)) openAiPayload.stream_options = { include_usage: true };
  for (const k of Object.keys(openAiPayload)) {
    if (openAiPayload[k] === undefined || openAiPayload[k] === null) delete openAiPayload[k];
  }
  return openAiPayload;
}

function sendAnthropicUpstreamError(raw: string, statusCode: number, isStream: boolean, res: http.ServerResponse): void {
  if (res.writableEnded) return;
  if (!res.headersSent && isStream) {
    res.writeHead(statusCode, { 'Content-Type': 'text/event-stream' });
  }
  const emitStreamError = (errType: string, msg: string): void => {
    if (res.writableEnded) return;
    res.write(`event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: errType, message: msg } })}\n\n`);
    res.end();
  };
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } };
    const errType = statusCode === 429 ? 'rate_limit_error' : 'api_error';
    const msg = parsed.error?.message || `Bridge returned ${statusCode}`;
    if (isStream || res.headersSent) {
      emitStreamError(errType, msg);
      return;
    }
    gatewayRouter.sendJson(res, statusCode, { type: 'error', error: { type: errType, message: msg } });
  } catch {
    const fallbackMsg = raw.slice(0, 500) || `Bridge returned ${statusCode}`;
    if (isStream || res.headersSent) {
      emitStreamError('api_error', fallbackMsg);
      return;
    }
    gatewayRouter.sendJson(res, statusCode, { type: 'error', error: { type: 'api_error', message: fallbackMsg } });
  }
}

function handleAnthropicUpstreamError(forwardRes: http.IncomingMessage, isStream: boolean, res: http.ServerResponse): void {
  let raw = '';
  forwardRes.on('data', (c: Buffer) => { raw += c.toString('utf8'); });
  forwardRes.on('end', () => sendAnthropicUpstreamError(raw, forwardRes.statusCode || 502, isStream, res));
  forwardRes.on('error', (err: Error) => {
    sendAnthropicUpstreamError(`Upstream error: ${err.message}`, forwardRes.statusCode || 502, isStream, res);
  });
}

function accumulateToolCallDeltas(delta: { tool_calls?: StreamDeltaToolCall[] }, toolCalls: OpenAiToolCallLike[]): void {
  if (!delta.tool_calls) return;
  for (const tcd of delta.tool_calls) {
    const idx = tcd.index !== undefined ? tcd.index : toolCalls.length;
    if (!toolCalls[idx]) toolCalls[idx] = { id: '', type: 'function', function: { name: '', arguments: '' } };
    if (tcd.id) toolCalls[idx].id = tcd.id;
    if (tcd.function?.name) toolCalls[idx].function.name += tcd.function.name;
    if (tcd.function?.arguments) toolCalls[idx].function.arguments += tcd.function.arguments;
  }
}

function coalesceOpenAiStreamToAnthropic(buffer: string, targetModel: string, msgId: string, res: http.ServerResponse, usageMeta: Record<string, unknown>): void {
  const lines = buffer.split('\n').filter((l) => l.startsWith('data:'));
  let content = '';
  const toolCalls: OpenAiToolCallLike[] = [];
  let streamUsageObj: unknown = null;
  for (const ln of lines) {
    const json = ln.replace(/^data:\s*/, '').trim();
    if (!json || json === '[DONE]') continue;
    try {
      const chunk = JSON.parse(json) as { usage?: unknown; choices?: Array<{ delta?: { content?: string; tool_calls?: StreamDeltaToolCall[] } }> };
      if (chunk.usage && typeof chunk.usage === 'object') streamUsageObj = chunk.usage;
      const delta = chunk.choices?.[0]?.delta;
      if (!delta) continue;
      if (delta.content) content += delta.content;
      accumulateToolCallDeltas(delta, toolCalls);
    } catch { /* ignore malformed SSE chunks */ }
  }
  const openAiResp: OpenAiRespLike = {
    choices: [{ message: { content, tool_calls: toolCalls }, finish_reason: toolCalls.length > 0 ? 'tool_calls' : 'stop' }]
  };
  if (streamUsageObj) openAiResp.usage = streamUsageObj;
  recordUpstreamUsage(streamUsageObj, { ...usageMeta, model: targetModel, stream: true });
  openAIResponseToAnthropic(openAiResp, { model: targetModel, msgId, isStream: true, res });
}

function pipeAnthropicStreamResponse(
  forwardRes: http.IncomingMessage, targetModel: string, res: http.ServerResponse, resetStreamTimeout: () => void, usageMeta: Record<string, unknown>
): void {
  let buffer = '';
  const msgId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  forwardRes.on('data', (chunk: Buffer) => { resetStreamTimeout(); buffer += chunk.toString('utf8'); });
  forwardRes.on('end', () => coalesceOpenAiStreamToAnthropic(buffer, targetModel, msgId, res, usageMeta));
  forwardRes.on('error', (err: Error) => {
    sendAnthropicUpstreamError(`Upstream stream error: ${err.message}`, 502, true, res);
  });
}

function handleAnthropicNonStreamData(raw: string, targetModel: string, res: http.ServerResponse, usageMeta: Record<string, unknown>): void {
  try {
    const parsed = JSON.parse(raw) as OpenAiRespLike;
    const msgId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    recordUpstreamUsage(parsed && parsed.usage, { ...usageMeta, model: targetModel, stream: false });
    openAIResponseToAnthropic(parsed, { model: targetModel, msgId, isStream: false, res });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!res.headersSent) gatewayRouter.sendJson(res, 502, { type: 'error', error: { type: 'api_error', message: `Malformed bridge response: ${msg}` } });
    else if (!res.writableEnded) res.end();
  }
}

function pipeAnthropicNonStreamResponse(forwardRes: http.IncomingMessage, targetModel: string, res: http.ServerResponse, usageMeta: Record<string, unknown>): void {
  let raw = '';
  forwardRes.on('data', (c: Buffer) => { raw += c.toString('utf8'); });
  forwardRes.on('end', () => handleAnthropicNonStreamData(raw, targetModel, res, usageMeta));
  forwardRes.on('error', (err: Error) => {
    if (!res.headersSent) {
      gatewayRouter.sendJson(res, 502, { type: 'error', error: { type: 'api_error', message: `Upstream error: ${err.message}` } });
    } else if (!res.writableEnded) {
      res.end();
    }
  });
}

function handleAnthropicResponse(
  forwardRes: http.IncomingMessage,
  options: { isStream: boolean; targetModel: string; res: http.ServerResponse; resetStreamTimeout: () => void; usageMeta: Record<string, unknown> }
): void {
  const { isStream, targetModel, res, resetStreamTimeout, usageMeta } = options;
  if ((forwardRes.statusCode || 200) >= 400) {
    handleAnthropicUpstreamError(forwardRes, isStream, res);
    return;
  }
  if (isStream) {
    pipeAnthropicStreamResponse(forwardRes, targetModel, res, resetStreamTimeout, usageMeta);
    return;
  }
  pipeAnthropicNonStreamResponse(forwardRes, targetModel, res, usageMeta);
}

function setupStreamEvents(forwardReq: http.ClientRequest, res: http.ServerResponse, options: { bridgeName: string; getLastActivity: () => number; isStream?: boolean }): void {
  const { bridgeName, getLastActivity, isStream = false } = options;
  forwardReq.on('error', (err: Error) => {
    sendAnthropicUpstreamError(`Gateway failed to reach bridge "${bridgeName}": ${err.message}`, 502, isStream, res);
  });
  forwardReq.on('timeout', () => {
    const inactivityMs = Date.now() - getLastActivity();
    if (inactivityMs <= gatewayRouter.STREAM_INACTIVITY_MS) {
      forwardReq.setTimeout(gatewayRouter.STREAM_TIMEOUT_MS);
      return;
    }
    forwardReq.destroy();
    sendAnthropicUpstreamError(`Bridge request timed out: no data for ${inactivityMs}ms`, 504, isStream, res);
  });
}

function rejectOversizedByHeader(req: http.IncomingMessage, res: http.ServerResponse, maxBytes: number): boolean {
  const declared = Number(req.headers['content-length']);
  if (!Number.isFinite(declared) || declared <= 0 || declared <= maxBytes) return false;
  gatewayRouter.sendJson(res, 413, {
    error: { type: 'error', error: { type: 'invalid_request_error', message: `Request rejected: declared body of ${declared} bytes exceeds the ${maxBytes} byte limit` } }
  });
  return true;
}

async function handleAnthropicMessages(activeBridges: Map<string, gatewayRouter.ActiveBridgeEntry>, req: http.IncomingMessage, res: http.ServerResponse): Promise<unknown> {
  let lastActivityTime = Date.now();
  const resetStreamTimeout = (): void => { lastActivityTime = Date.now(); };
  try {
    const maxBodyBytes = requestBudget.LIMITS.MAX_BODY_BYTES;
    if (rejectOversizedByHeader(req, res, maxBodyBytes)) return false;
    const bodyStr = await gatewayRouter.readBody(req, maxBodyBytes);
    const body = JSON.parse(bodyStr) as AnthropicBodyInput;
    const model = body.model;
    if (!model || typeof model !== 'string') {
      return gatewayRouter.sendJson(res, 400, { error: { type: 'error', error: { type: 'invalid_request_error', message: 'Missing model parameter' } } });
    }
    const resolved = await gatewayRouter.resolveBridgeAndModel(model, activeBridges);
    if (!resolved) {
      return gatewayRouter.sendJson(res, 404, { error: { type: 'error', error: { type: 'not_found', message: `No suitable bridge found for model: "${model}"` } } });
    }
    const { active, bridgeName, targetModel } = resolved;
    const isGemini = /gemini/i.test(model) || /gemini/i.test(targetModel || '') || /gemini/i.test(bridgeName || '');
    const budget = requestBudget.validateRequestBudget(body, { is_gemini: isGemini, model: targetModel || model });
    if (!budget.ok) {
      return gatewayRouter.sendJson(res, 413, {
        error: { type: 'error', error: { type: 'invalid_request_error', message: `Request rejected: ${String(budget.detail)}` } },
        konoha_budget: budget
      });
    }
    const effectiveBody = (budget.payload as AnthropicBodyInput | undefined) || body;
    const isStream = effectiveBody.stream === true;
    const streamCfg: streamUsage.BridgeStreamConfig = {
      provider: active.bridgeConfig.provider,
      supportsStreamUsage: active.bridgeConfig.supportsStreamUsage
    };
    const openAiPayload = buildOpenAiPayloadFromAnthropic(effectiveBody, targetModel, streamCfg);
    const rewrittenBody = JSON.stringify(openAiPayload);
    const headers: http.OutgoingHttpHeaders = gatewayRouter.sanitizeForwardHeaders(req.headers);
    headers.host = `127.0.0.1:${active.bridgeConfig.port}`;
    headers['content-length'] = Buffer.byteLength(rewrittenBody);
    if (typeof active.bridgeConfig.apiKey === 'string' && active.bridgeConfig.apiKey) {
      headers['authorization'] = `Bearer ${active.bridgeConfig.apiKey}`;
    }
    if (isStream) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
    }
    const forwardReq = http.request({
      hostname: '127.0.0.1',
      port: active.bridgeConfig.port,
      path: '/v1/chat/completions',
      method: 'POST',
      headers,
      agent: gatewayRouter.httpAgent,
      timeout: gatewayRouter.STREAM_TIMEOUT_MS
    }, (forwardRes) => {
      handleAnthropicResponse(forwardRes, {
        isStream,
        targetModel,
        res,
        resetStreamTimeout,
        usageMeta: {
          provider: (active.bridgeConfig && typeof active.bridgeConfig.provider === 'string' && active.bridgeConfig.provider) || null,
          bridgeName,
          client: resolveClient()
        }
      });
    });
    setupStreamEvents(forwardReq, res, { bridgeName, getLastActivity: () => lastActivityTime, isStream });
    forwardReq.write(rewrittenBody);
    forwardReq.end();
    return undefined;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!res.headersSent) gatewayRouter.sendJson(res, msg === 'PAYLOAD_TOO_LARGE' ? 413 : 500, { error: { type: 'error', error: { type: 'api_error', message: msg } } });
    return undefined;
  }
}

function setupGeminiStreamEvents(forwardReq: http.ClientRequest, res: http.ServerResponse, options: { bridgeName: string; getLastActivity: () => number }): void {
  const { bridgeName, getLastActivity } = options;
  forwardReq.on('error', (err: Error) => {
    if (!res.headersSent) {
      gatewayRouter.sendJson(res, 502, { error: { code: 502, message: `Gateway failed to reach bridge "${bridgeName}": ${err.message}`, status: 'INTERNAL' } });
    } else if (!res.writableEnded) {
      res.end();
    }
  });
  forwardReq.on('timeout', () => {
    const inactivityMs = Date.now() - getLastActivity();
    if (inactivityMs <= gatewayRouter.STREAM_INACTIVITY_MS) {
      forwardReq.setTimeout(gatewayRouter.STREAM_TIMEOUT_MS);
      return;
    }
    forwardReq.destroy();
    if (!res.headersSent) {
      gatewayRouter.sendJson(res, 504, { error: { code: 504, message: `Bridge request timed out: no data for ${inactivityMs}ms`, status: 'DEADLINE_EXCEEDED' } });
    } else if (!res.writableEnded) {
      res.end();
    }
  });
}

async function handleGeminiRequest(activeBridges: Map<string, gatewayRouter.ActiveBridgeEntry>, req: http.IncomingMessage, res: http.ServerResponse): Promise<unknown> {
  let lastActivityTime = Date.now();
  const resetStreamTimeout = (): void => { lastActivityTime = Date.now(); };
  const pathname = req.url || '';
  const match = pathname.match(/\/v1beta\/models\/([^/:]+)(?::(\w+))?/);
  if (!match) return gatewayRouter.sendJson(res, 400, { error: { code: 400, message: 'Invalid pathname format', status: 'INVALID_ARGUMENT' } });
  const model = match[1];
  try {
    const resolved = await gatewayRouter.resolveBridgeAndModel(model, activeBridges);
    if (!resolved) return gatewayRouter.sendJson(res, 404, { error: { code: 404, message: `No suitable bridge found for model: "${model}"`, status: 'NOT_FOUND' } });
    const { active, bridgeName, targetModel } = resolved;
    const rewrittenPath = pathname.replace(/(\/v1beta\/models\/)[^/:]+/, `$1${targetModel}`);
    const rewrittenBody = await gatewayRouter.readBody(req);
    const headers: http.OutgoingHttpHeaders = gatewayRouter.sanitizeForwardHeaders(req.headers);
    headers.host = `127.0.0.1:${active.bridgeConfig.port}`;
    headers['content-length'] = Buffer.byteLength(rewrittenBody);
    if (typeof active.bridgeConfig.apiKey === 'string' && active.bridgeConfig.apiKey) {
      headers['authorization'] = `Bearer ${active.bridgeConfig.apiKey}`;
    }
    const forwardReq = http.request({
      hostname: '127.0.0.1',
      port: active.bridgeConfig.port,
      path: rewrittenPath,
      method: req.method,
      headers,
      agent: gatewayRouter.httpAgent,
      timeout: gatewayRouter.STREAM_TIMEOUT_MS
    }, (forwardRes) => {
      gatewayRouter.pipeWithModelRewrite(forwardRes, res, { baseModel: targetModel, originalModel: model, onActivity: resetStreamTimeout });
    });
    setupGeminiStreamEvents(forwardReq, res, { bridgeName, getLastActivity: () => lastActivityTime });
    forwardReq.write(rewrittenBody);
    forwardReq.end();
    return undefined;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!res.headersSent) {
      const status = msg === 'PAYLOAD_TOO_LARGE' ? 413 : 500;
      gatewayRouter.sendJson(res, status, { error: { code: status, message: msg, status: 'INTERNAL' } });
    } else if (!res.writableEnded) {
      res.end();
    }
    return undefined;
  }
}

const supportsStreamUsage = streamUsage.supportsStreamUsage;

export {
  anthropicMessagesToOpenAi,
  extractAnthropicSystemText,
  anthropicToolsToOpenAi,
  buildOpenAiPayloadFromAnthropic,
  buildAnthropicUsage,
  anthropicUsageWire,
  completeAnthropicUsage,
  supportsStreamUsage,
  sendAnthropicErrorResponse,
  USAGE_UNAVAILABLE_MESSAGE,
  openAIResponseToAnthropic,
  handleAnthropicMessages,
  handleGeminiRequest
};
