import { randomUUID } from 'node:crypto';
import { getConfigValue } from '@konoha/kernel';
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
  removeListener?(event: 'close', listener: () => void): unknown;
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
  read?(size?: number): unknown;
  getReader?(): { read(): unknown; cancel?(reason?: unknown): unknown };
  on?(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
  destroy?(err?: Error): void;
  complete?: boolean;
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
  let body: string;
  try {
    body = await readBody(req);
  } catch (err) {
    const errObj = err as { statusCode?: number; message?: string };
    const status = errObj?.statusCode === 413 ? 413 : 400;
    return sendJson(res, status, { error: { message: errObj?.message || 'Failed to read request body', type: 'invalid_request' } });
  }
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
    return await streamOpenAiDirect(ctx, req, res, messages, completionId, tools, images, payload.stream_options);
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

async function _pipeWebReaderToResponse(
  reader: { read(): unknown; cancel?(reason?: unknown): unknown },
  res: OpenAiResponse
): Promise<void> {
  const decoder = new TextDecoder();
  let buffer = '';
  const state = { sawDone: false };
  while (true) {
    const step = (await reader.read()) as { value?: Uint8Array | Buffer | string; done?: boolean };
    if (step.done) break;
    if (typeof step.value === 'string') {
      buffer += step.value;
    } else if (step.value) {
      buffer += decoder.decode(step.value, { stream: true });
    }
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      _writeStreamLine(line, res, state);
    }
  }
  buffer += decoder.decode();
  if (buffer && buffer.trim()) {
    _writeStreamLine(buffer, res, state);
  }
  if (!state.sawDone && !res.writableEnded) {
    res.write('data: [DONE]\n\n');
  }
  if (!res.writableEnded) res.end();
}

function _detachNodeStream(
  stream: StreamReaderLike,
  res: OpenAiResponse,
  handlers: {
    onData: (c: unknown) => void;
    onEnd: () => void;
    onError: (e: unknown) => void;
    onAborted: () => void;
    onClose: () => void;
    onResClose: () => void;
  }
): void {
  if (typeof stream.removeListener === 'function') {
    stream.removeListener('data', handlers.onData);
    stream.removeListener('end', handlers.onEnd);
    stream.removeListener('error', handlers.onError);
    stream.removeListener('aborted', handlers.onAborted);
    stream.removeListener('close', handlers.onClose);
  }
  if (typeof res.removeListener === 'function') {
    res.removeListener('close', handlers.onResClose);
  }
}

function _pipeNodeStreamToResponse(stream: StreamReaderLike, res: OpenAiResponse): Promise<void> {
  return new Promise((resolve, reject) => {
    const decoder = new TextDecoder();
    let buffer = '';
    const state = { sawDone: false };
    let settled = false;
    let endedCleanly = false;
    let clientClosed = false;

    const finish = (err: Error | null = null): void => {
      if (settled) return;
      settled = true;
      _detachNodeStream(stream, res, handlers);
      if (err && !clientClosed && !res.writableEnded) {
        reject(err);
        return;
      }
      resolve();
    };

    const onData = (chunk: unknown): void => {
      if (settled || clientClosed || res.writableEnded) return;
      if (typeof chunk === 'string') buffer += chunk;
      else if (chunk instanceof Uint8Array) buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) _writeStreamLine(line, res, state);
    };

    const onEnd = (): void => {
      if (settled) return;
      endedCleanly = true;
      buffer += decoder.decode();
      if (buffer && buffer.trim()) {
        for (const line of buffer.split('\n')) _writeStreamLine(line, res, state);
      }
      buffer = '';
      if (!state.sawDone && !res.writableEnded) res.write('data: [DONE]\n\n');
      if (!res.writableEnded) res.end();
      finish(null);
    };

    const onError = (err: unknown): void => finish(err instanceof Error ? err : new Error(String(err || 'Upstream stream error')));
    const onAborted = (): void => finish(new Error('Upstream stream aborted'));
    const onClose = (): void => (endedCleanly || stream.complete === true ? onEnd() : finish(new Error('Upstream stream closed unexpectedly')));
    const onResClose = (): void => {
      if (res.writableEnded) return;
      clientClosed = true;
      if (typeof stream.destroy === 'function') stream.destroy();
      finish(null);
    };
    const handlers = { onData, onEnd, onError, onAborted, onClose, onResClose };

    if (typeof res.on === 'function') res.on('close', onResClose);
    if (typeof stream.on === 'function') {
      stream.on('data', onData);
      stream.on('end', onEnd);
      stream.on('error', onError);
      stream.on('aborted', onAborted);
      stream.on('close', onClose);
    }
  });
}

async function _pipeReaderToResponse(reader: StreamReaderLike, res: OpenAiResponse): Promise<void> {
  if (reader && typeof reader.on === 'function') {
    await _pipeNodeStreamToResponse(reader, res);
    return;
  }
  if (reader && typeof reader.getReader === 'function') {
    await _pipeWebReaderToResponse(reader.getReader(), res);
    return;
  }
  if (reader && typeof reader.read === 'function') {
    await _pipeWebReaderToResponse(reader as { read(): unknown }, res);
    return;
  }
  throw new Error('Unsupported upstream stream type');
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

async function streamOpenAiDirect(
  ctx: OpenAiHandlerContext,
  _req: ReadableRequestLike,
  res: OpenAiResponse,
  messages: OpenAiMessage[],
  ...rest: [string, unknown[] | null, unknown[], unknown]
): Promise<void> {
  const [_completionId, tools, _, streamOptions] = rest;

  const bridgeConfig = ctx.bridgeConfig || {};
  const { requestUrl, headers } = _resolveUpstreamTarget(bridgeConfig);
  const reqBody = buildStreamRequestBody(ctx, messages, tools, streamOptions);

  const abortController = new AbortController();
  const onAbortClose = (): void => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  };
  if (typeof res.on === 'function') {
    res.on('close', onAbortClose);
  }
  const reqAny = _req as ReadableRequestLike & {
    on?(ev: string, fn: () => void): void;
    removeListener?(ev: string, fn: () => void): void;
  };
  if (typeof reqAny.on === 'function') {
    reqAny.on('aborted', onAbortClose);
  }

  try {
    const forwarded = await forwardWithRetry({
      url: requestUrl,
      headers,
      body: JSON.stringify(reqBody),
      res,
      signal: abortController.signal,
    });
    if (abortController.signal.aborted || res.writableEnded) return;

    if (!forwarded.delivered) {
      const errBody = forwarded.error || { error: { message: 'Upstream request failed', type: 'upstream_error', final_status: 502 } };
      const msg = errBody.error?.message || 'Upstream request failed';
      if (!res.headersSent) {
        sendJson(res, errBody.error?.final_status || 502, errBody);
        return;
      }
      _writeStreamError(res, msg, errBody);
      return;
    }

    const resp = forwarded.response;
    const respBody: StreamReaderLike | null = resp && resp.kind === 'response' ? resp.body : null;
    if (!respBody) {
      if (!res.headersSent) {
        sendJson(res, 502, { error: { message: 'Empty upstream response', type: 'upstream_error' } });
        return;
      }
      _writeStreamError(res, 'Empty upstream response');
      return;
    }

    if (!res.headersSent) setupStreamResponse(res);
    await _pipeReaderToResponse(respBody, res);
  } catch (err: unknown) {
    const errObj = err as { name?: string; message?: string; statusCode?: number };
    if ((errObj && errObj.name === 'AbortError') || abortController.signal.aborted) return;
    const msg = (errObj?.message || 'Stream error').substring(0, 4000);
    if (!res.headersSent) {
      sendJson(res, errObj?.statusCode || 502, { error: { message: msg, type: 'upstream_error' } });
      return;
    }
    _writeStreamError(res, msg);
  } finally {
    if (typeof res.removeListener === 'function') {
      res.removeListener('close', onAbortClose);
    }
    if (typeof reqAny.removeListener === 'function') {
      reqAny.removeListener('aborted', onAbortClose);
    }
  }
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
