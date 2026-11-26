import { randomUUID } from 'node:crypto';
import { getConfigValue } from '../../config_access';
import {
  log,
  verboseLog,
  sendJson,
  setupStreamResponse,
  readBody,
  type BridgeUiContext,
  type JsonResponseLike,
  type ReadableRequestLike,
  type StreamResponseLike
} from '../utils';
import { extractText, extractAllImages } from '../images';
import { sanitizeRequest } from '../sanitize';
import { forwardWithRetry, type FlushableResponse } from '../request_retry';
import { supportsStreamUsage, type BridgeStreamConfig } from '../stream_usage';

export interface OpenAiBridgeConfig extends BridgeStreamConfig {
  targetUrl?: string;
  apiKey?: string;
}

export interface OpenAiHandlerContext extends BridgeUiContext {
  requestedModel?: string;
  bridgeConfig?: OpenAiBridgeConfig;
}

export interface OpenAiResponse extends JsonResponseLike, StreamResponseLike, FlushableResponse {
  write(chunk: string): boolean;
  end(): void;
  on?(event: 'close', listener: () => void): unknown;
}

interface OpenAiMessage {
  role?: string;
  content?: unknown;
  [key: string]: unknown;
}

interface OpenAiRequestPayload {
  model?: string;
  stream?: boolean;
  messages?: OpenAiMessage[];
  tools?: unknown[];
  stream_options?: unknown;
  [key: string]: unknown;
}

interface StreamReaderLike {
  read(): unknown;
}

function _resolveUpstreamTarget(bridgeConfig: OpenAiBridgeConfig): {
  requestUrl: string;
  headers: Record<string, string>;
} {
  let requestUrl = bridgeConfig.targetUrl || '';
  if (requestUrl.endsWith('/')) requestUrl = requestUrl.slice(0, -1);
  if (requestUrl.endsWith('/chat/completions')) {
    // Already complete
  } else if (requestUrl.endsWith('/v1')) {
    requestUrl = requestUrl + '/chat/completions';
  } else if (requestUrl) {
    requestUrl = requestUrl + '/v1/chat/completions';
  } else {
    requestUrl = `${String(getConfigValue('openai_base_url') || '')}/chat/completions`;
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (bridgeConfig.apiKey) headers['Authorization'] = `Bearer ${bridgeConfig.apiKey}`;
  return { requestUrl, headers };
}

// POST /v1/chat/completions
async function handleChatCompletions(
  ctx: OpenAiHandlerContext,
  req: ReadableRequestLike,
  res: OpenAiResponse
): Promise<void> {
  const body = await readBody(req);
  let payload: OpenAiRequestPayload;
  try {
    payload = JSON.parse(body) as OpenAiRequestPayload;
  } catch {
    return sendJson(res, 400, { error: { message: 'Invalid JSON', type: 'invalid_request' } });
  }

  verboseLog(ctx, `📥 Request body (${body.length} bytes): ${body.substring(0, 500)}...`, body);

  payload = sanitizeRequest(payload) as OpenAiRequestPayload;
  const isStream = payload.stream === true;
  const messages = payload.messages || [];
  const completionId = `chatcmpl-${randomUUID()}`;

  // Safeguard: detect [object Object] serialization corruption
  const userTexts = messages.filter((m) => m.role === 'user').map((m) => extractText(m.content));
  const allCorrupted = userTexts.length > 0 && userTexts.every((t) => t.startsWith('[object Object]'));
  if (allCorrupted) {
    log(ctx, `⚠️ [object Object] DETECTED — upstream caller is not serializing messages properly!`, true);
    return sendJson(res, 400, {
      error: {
        message:
          'Messages contain "[object Object]" — the caller is not serializing message objects to JSON properly.',
        type: 'invalid_request',
      },
    });
  }

  return handleOpenAiDirect(ctx, req, res, messages, isStream, completionId, payload);
}

async function handleOpenAiDirect(
  ctx: OpenAiHandlerContext,
  req: ReadableRequestLike,
  res: OpenAiResponse,
  messages: OpenAiMessage[],
  ...rest: [boolean, string, OpenAiRequestPayload]
): Promise<void> {
  const [isStream, completionId, payload] = rest;
  ctx.requestedModel = payload.model;

  const tools = payload.tools && payload.tools.length > 0 ? payload.tools : null;
  let images: unknown[] = [];
  try {
    images = await extractAllImages(ctx, messages);
  } catch { /* intentional best-effort fallback: failure here must never crash the runtime */ }

  if (isStream) {
    return streamOpenAiDirect(ctx, req, res, messages, completionId, tools, images, payload.stream_options);
  }

  try {
    const bridgeConfig = ctx.bridgeConfig || {};
    const { requestUrl, headers } = _resolveUpstreamTarget(bridgeConfig);

    const reqBody: Record<string, unknown> = {
      model: ctx.requestedModel || payload.model,
      messages,
      stream: false,
    };
    if (tools) reqBody.tools = tools;

    const forwarded = await forwardWithRetry({
      url: requestUrl,
      headers,
      body: JSON.stringify(reqBody),
      res,
    });

    if (!forwarded.delivered) {
      const errBody = forwarded.error || { error: { final_status: 502 } };
      return sendJson(res, errBody.error.final_status || 502, errBody);
    }

    const resp = forwarded.response;
    const respBody = resp && resp.kind === 'response' ? resp.body : null;
    if (!respBody) {
      return sendJson(res, 502, { error: { message: 'Empty upstream response', type: 'upstream_error' } });
    }
    const completion = await forwardJsonBody(respBody);
    sendJson(res, 200, completion);
  } catch (err) {
    const errObj = err as { statusCode?: number; message?: string };
    const status = errObj.statusCode || 502;
    sendJson(res, status, {
      error: {
        message: errObj.message || 'OpenAI provider error',
        type: 'upstream_error',
      },
    });
  }
}

function _writeStreamLine(line: string, res: OpenAiResponse, state: { sawDone: boolean }): void {
  if (line.startsWith('data:')) {
    if (line.slice(5).trim() === '[DONE]') state.sawDone = true;
    if (!res.writableEnded) res.write(line + '\n');
  } else if (line.trim() === '' && !res.writableEnded) {
    res.write('\n');
  }
}

async function _pipeReaderToResponse(reader: StreamReaderLike, res: OpenAiResponse): Promise<void> {
  const decoder = new TextDecoder();
  let buffer = '';
  const state = { sawDone: false };
  while (true) {
    const step = (await reader.read()) as { value?: Uint8Array; done?: boolean };
    if (step.done) break;
    buffer += decoder.decode(step.value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      _writeStreamLine(line, res, state);
    }
  }
  if (buffer && buffer.trim()) {
    _writeStreamLine(buffer, res, state);
  }
  if (!state.sawDone && !res.writableEnded) {
    res.write('data: [DONE]\n\n');
  }
  if (!res.writableEnded) res.end();
}

/**
 * The upstream body for a streamed request. `stream_options` is forwarded only
 * to a provider whose contract defines it: a server that validates unknown
 * parameters rejects the whole request over the field, so an unsupported
 * upstream must never see it.
 */
function buildStreamRequestBody(
  ctx: OpenAiHandlerContext,
  messages: OpenAiMessage[],
  tools: unknown[] | null | undefined,
  streamOptions: unknown
): Record<string, unknown> {
  const reqBody: Record<string, unknown> = { model: ctx.requestedModel, messages, stream: true };
  if (tools) reqBody.tools = tools;
  if (streamOptions && supportsStreamUsage(ctx.bridgeConfig)) reqBody.stream_options = streamOptions;
  return reqBody;
}

function streamOpenAiDirect(
  ctx: OpenAiHandlerContext,
  _req: ReadableRequestLike,
  res: OpenAiResponse,
  messages: OpenAiMessage[],
  ...rest: [string, unknown[] | null, unknown[], unknown]
): void {
  const [_completionId, tools, _, streamOptions] = rest;
  setupStreamResponse(res);

  const bridgeConfig = ctx.bridgeConfig || {};
  const { requestUrl, headers } = _resolveUpstreamTarget(bridgeConfig);
  const reqBody = buildStreamRequestBody(ctx, messages, tools, streamOptions);

  const abortController = new AbortController();
  if (typeof res.on === 'function') {
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });
  }

  forwardWithRetry({
    url: requestUrl,
    headers,
    body: JSON.stringify(reqBody),
    res,
    signal: abortController.signal,
  })
    .then(async (forwarded) => {
      if (!forwarded.delivered) {
        const msg = forwarded.error?.error?.message || 'Upstream request failed';
        return _writeStreamError(res, msg, forwarded.error);
      }
      const resp = forwarded.response;
      if (resp && resp.kind === 'response') {
        await _pipeReaderToResponse(resp.body, res);
      }
    })
    .catch((err: unknown) => {
      const errObj = err as { name?: string; message?: string };
      if (errObj && errObj.name === 'AbortError') return;
      _writeStreamError(res, (errObj?.message || 'Stream error').substring(0, 4000));
    });
}

function _writeStreamError(res: OpenAiResponse, message: string, detail?: unknown): void {
  if (res.writableEnded) return;
  const errorBody = detail && typeof detail === 'object'
    ? { ...(detail as Record<string, unknown>), message, type: 'upstream_error' }
    : { message, type: 'upstream_error' };
  res.write(`data: ${JSON.stringify({ error: errorBody })}\n\n`);
  res.write('data: [DONE]\n\n');
  res.end();
}

async function forwardJsonBody(response: AsyncIterable<Buffer | Uint8Array | string>): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of response) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export { handleChatCompletions, handleOpenAiDirect, buildStreamRequestBody };
