import type { IncomingMessage } from 'node:http';
import {
  log,
  sendJson,
  readBody,
  parseRetryAfter,
  extractProviderError,
  type BridgeUiContext,
  type JsonResponseLike,
  type ReadableRequestLike
} from '../utils';
import { resolveModel } from '../models';
import { extractAllImages, type SidecarImagePayload } from '../images';
import { type SidecarInfo } from '../sidecar/discovery';
import { callRawInference, type RawToolDefinition } from '../sidecar/raw';
import { sanitizeRequest } from '../sanitize';

export interface GeminiBridgeConfig {
  provider?: string;
  targetUrl?: string;
  apiKey?: string;
}

export interface GeminiHandlerContext extends BridgeUiContext {
  requestedModel?: string;
  bridgeConfig?: GeminiBridgeConfig;
  lastResponseTimestamp: number;
  MIN_REQUEST_INTERVAL_MS: number;
  chatRequestsInFlight: number;
  MAX_CONCURRENT_REQUESTS: number;
  sidecarInfo?: SidecarInfo | null;
  sidecarInfoTimestamp?: number;
  cascadePromises?: Map<string, Promise<string>>;
  activeCascades?: Map<string, { id: string; lastUsed: number }>;
}

export interface GeminiStreamResponse extends JsonResponseLike {
  headersSent?: boolean;
  writableEnded?: boolean;
  setHeader(name: string, value: string): void;
  writeHead(statusCode: number): void;
  write(chunk: string): boolean;
  end(chunk?: string): void;
}

export interface GeminiRequest extends ReadableRequestLike {
  _geminiStream?: boolean;
  url?: string;
}

interface GeminiInlineData {
  mimeType?: string;
  data?: string;
}

interface GeminiPart {
  text?: string;
  inlineData?: GeminiInlineData;
  inline_data?: GeminiInlineData;
}

interface GeminiContentItem {
  role?: string;
  parts?: GeminiPart[];
}

interface GeminiFunctionDeclaration {
  name: string;
  description?: string;
  parameters?: unknown;
}

interface GeminiToolGroup {
  functionDeclarations?: GeminiFunctionDeclaration[];
  function_declarations?: GeminiFunctionDeclaration[];
}

interface GeminiPayload {
  model?: string;
  contents?: GeminiContentItem[];
  systemInstruction?: { parts?: GeminiPart[] };
  system_instruction?: { parts?: GeminiPart[] };
  tools?: GeminiToolGroup[];
}

interface OpenAiMessagePart {
  type: string;
  text?: string;
  image_url?: { url: string };
}

interface OpenAiMessage {
  role: string;
  content: OpenAiMessagePart[];
}

interface OpenAiToolCall {
  function: {
    name?: string;
    arguments?: string;
  };
}

interface UpstreamError extends Error {
  statusCode?: number;
  isUpstreamError?: boolean;
  rawError?: { error?: { status?: string } } | null;
}

const VALUE_TO_MODEL_ENUM: Readonly<Record<number, string>> = {
  1018: 'MODEL_PLACEHOLDER_M18',
  1037: 'MODEL_PLACEHOLDER_M16',
  1036: 'MODEL_PLACEHOLDER_M36',
  1035: 'MODEL_PLACEHOLDER_M35',
  1026: 'MODEL_PLACEHOLDER_M26',
  342: 'MODEL_OPENAI_GPT_OSS_120B_MEDIUM',
};

/**
 * Convert Gemini-format `contents` to OpenAI-format messages.
 * Gemini roles: 'user' | 'model' -> OpenAI roles: 'user' | 'assistant'
 */
function geminiContentsToOpenAi(
  contents: readonly GeminiContentItem[] | undefined,
  systemInstruction?: { parts?: GeminiPart[] }
): Array<{ role: string; content: string | OpenAiMessagePart[] }> {
  const messages: Array<{ role: string; content: string | OpenAiMessagePart[] }> = [];

  if (systemInstruction) {
    const sysParts = systemInstruction.parts || [];
    const sysText = sysParts.map((p) => p.text || '').join('');
    if (sysText) messages.push({ role: 'system', content: sysText });
  }

  for (const item of contents || []) {
    const role = item.role === 'model' ? 'assistant' : 'user';
    const parts = item.parts || [];
    const content: OpenAiMessagePart[] = [];
    for (const p of parts) {
      if (p.text) content.push({ type: 'text', text: p.text });
      const inlineData = p.inlineData || p.inline_data;
      if (inlineData) {
        content.push({
          type: 'image_url',
          image_url: { url: `data:${inlineData.mimeType || 'image/png'};base64,${inlineData.data || ''}` },
        });
      }
    }
    messages.push({ role, content } satisfies OpenAiMessage);
  }

  return messages;
}

/**
 * Convert Gemini tool declarations to OpenAI tool format.
 */
function geminiToolsToOpenAi(tools: readonly GeminiToolGroup[] | undefined): Array<{
  type: 'function';
  function: { name: string; description: string; parameters: unknown };
}> | null {
  if (!tools || tools.length === 0) return null;

  const openAiTools: Array<{
    type: 'function';
    function: { name: string; description: string; parameters: unknown };
  }> = [];
  for (const toolGroup of tools) {
    const declarations = toolGroup.functionDeclarations || toolGroup.function_declarations || [];
    for (const decl of declarations) {
      openAiTools.push({
        type: 'function',
        function: {
          name: decl.name,
          description: decl.description || '',
          parameters: decl.parameters || { type: 'object', properties: {} },
        },
      });
    }
  }
  return openAiTools.length > 0 ? openAiTools : null;
}

function buildGeminiDelta(text: string, modelKey: string) {
  return {
    candidates: [
      {
        content: { role: 'model', parts: text ? [{ text }] : [] },
        finishReason: 'STOP',
        index: 0,
      },
    ],
    modelVersion: modelKey,
  };
}

function buildGeminiResponse(
  text: string,
  toolCalls: readonly OpenAiToolCall[] | null | undefined,
  modelKey: string
) {
  const parts: Array<{ text?: string; functionCall?: { name?: string; args: Record<string, unknown> } }> = [];

  if (toolCalls && toolCalls.length > 0) {
    for (const tc of toolCalls) {
      let args: Record<string, unknown>;
      try {
        args = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
      } catch {
        args = {};
      }
      parts.push({ functionCall: { name: tc.function.name, args } });
    }
  } else if (text) {
    parts.push({ text });
  }

  return {
    candidates: [
      {
        content: { role: 'model', parts },
        finishReason: toolCalls && toolCalls.length > 0 ? 'FUNCTION_CALL' : 'STOP',
        index: 0,
        safetyRatings: [],
      },
    ],
    usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 },
    modelVersion: modelKey,
  };
}

async function streamGeminiResponse(res: GeminiStreamResponse, text: string, modelKey: string): Promise<void> {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Transfer-Encoding', 'chunked');
  res.writeHead(200);
  res.write('[\n');
  if (text) {
    const tokens = text.match(/\S+\s*|\s+/g) || [text];
    let acc = '';
    for (const tok of tokens) {
      if (res.writableEnded) return;
      acc += tok;
      const chunk = buildGeminiDelta(acc, modelKey);
      res.write(JSON.stringify(chunk) + ',\n');
      acc = '';
      await new Promise<void>((r) => setImmediate(r));
    }
  }
  const final = {
    candidates: [{ content: { role: 'model', parts: [] }, finishReason: 'STOP', index: 0 }],
    usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 },
    modelVersion: modelKey,
  };
  res.write(JSON.stringify(final) + '\n]\n');
  res.end();
}

function _writeSingleChunkStream(res: GeminiStreamResponse, responseBody: unknown): void {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Transfer-Encoding', 'chunked');
  res.writeHead(200);
  res.write('[\n' + JSON.stringify(responseBody) + '\n]\n');
  res.end();
}

function _isGeminiRateLimitError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    message.includes('capacity') ||
    message.includes('429') ||
    message.includes('RESOURCE_EXHAUSTED') ||
    lower.includes('sse read timed out') ||
    message.includes('H2 connect') ||
    message.includes('H2 timeout') ||
    message.includes('Sidecar not discovered') ||
    message.includes('No reachable LS port') ||
    message.includes('empty content') ||
    message.includes('HTTP 500') ||
    message.includes('INTERNAL') ||
    message.includes('ECONNRESET') ||
    message.includes('socket hang up')
  );
}

async function handleGeminiGenerateContent(
  ctx: GeminiHandlerContext,
  req: GeminiRequest | IncomingMessage,
  res: GeminiStreamResponse,
  modelFromPath?: string
): Promise<void> {
  const body = await readBody(req as ReadableRequestLike);
  let payload: GeminiPayload;
  try {
    payload = JSON.parse(body) as GeminiPayload;
  } catch {
    return sendJson(res, 400, { error: { code: 400, message: 'Invalid JSON', status: 'INVALID_ARGUMENT' } });
  }

  const isStream = (req as GeminiRequest)._geminiStream === true;
  const resolved = resolveModel(modelFromPath || payload.model);
  ctx.requestedModel = modelFromPath || payload.model;

  if (ctx.bridgeConfig && ctx.bridgeConfig.provider === 'openai') {
    return handleGeminiToOpenAi(ctx, req, res, isStream, payload, modelFromPath);
  }

  log(ctx, `📡 [Gemini] Model: ${resolved.key} (enum=${resolved.value})`);

  const modelEnum = resolved.value !== undefined ? VALUE_TO_MODEL_ENUM[resolved.value] : undefined;
  if (!modelEnum) {
    const msg = `No raw model enum mapping for value ${resolved.value}.`;
    return sendJson(res, 400, { error: { code: 400, message: msg, status: 'INVALID_ARGUMENT' } });
  }

  const now = Date.now();
  if (now - ctx.lastResponseTimestamp < ctx.MIN_REQUEST_INTERVAL_MS) {
    return sendJson(res, 429, {
      error: { code: 429, message: 'Rate limited — please wait.', status: 'RESOURCE_EXHAUSTED' },
    });
  }

  const convertedMessages = geminiContentsToOpenAi(
    payload.contents,
    payload.systemInstruction || payload.system_instruction,
  );
  const convertedTools = geminiToolsToOpenAi(payload.tools);
  const sanitized = sanitizeRequest({
    messages: convertedMessages,
    tools: convertedTools,
  }) as { messages: Array<{ role: string; content: unknown }>; tools: RawToolDefinition[] | null };
  const openAiMessages = sanitized.messages;
  const openAiTools = sanitized.tools;

  if (ctx.chatRequestsInFlight >= ctx.MAX_CONCURRENT_REQUESTS) {
    return sendJson(res, 429, {
      error: { code: 429, message: 'Too many concurrent requests.', status: 'RESOURCE_EXHAUSTED' },
    });
  }

  ctx.chatRequestsInFlight++;
  log(ctx, `📡 [Gemini] Requests in flight: ${ctx.chatRequestsInFlight}`);

  let images: SidecarImagePayload[] = [];
  try {
    images = await extractAllImages(ctx, openAiMessages);
    if (images.length > 0) log(ctx, `🖼️ Extracted ${images.length} image(s) from Gemini contents`);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    log(ctx, `⚠️ Image extraction failed: ${msg}`);
  }

  try {
    log(ctx, `🧠 [Gemini] Trying raw inference (${modelEnum})...`);
    const raw = await callRawInference(
      ctx,
      openAiMessages,
      modelEnum,
      openAiTools,
      images
    );

    if (!raw || (!raw.content && !raw.toolCalls)) {
      throw new Error('Raw inference returned empty content');
    }

    const modelKey = resolved.key || ctx.requestedModel || 'gemini';
    log(ctx, `✅ [Gemini] Raw inference succeeded (${(raw.content || '').length} chars)`);
    const responseBody = buildGeminiResponse(raw.content || '', raw.toolCalls as OpenAiToolCall[] | null, modelKey);

    if (isStream) {
      if (raw.toolCalls && raw.toolCalls.length > 0) {
        _writeSingleChunkStream(res, responseBody);
      } else {
        await streamGeminiResponse(res, raw.content || '', modelKey);
      }
    } else {
      sendJson(res, 200, responseBody);
    }
  } catch (err: unknown) {
    const upErr = err as UpstreamError;
    const rawMessage = upErr instanceof Error ? upErr.message : String(err);
    log(ctx, `⚠️ [Gemini] Raw inference failed: ${rawMessage}`);
    const isRateLimit = _isGeminiRateLimitError(rawMessage);
    let status = isRateLimit ? 429 : 502;
    let geminiStatus = isRateLimit ? 'RESOURCE_EXHAUSTED' : 'INTERNAL';
    let message = `Upstream error: ${extractProviderError(rawMessage)}`;

    if (upErr.isUpstreamError && upErr.statusCode) {
      status = upErr.statusCode;
      message = rawMessage;
      if (status === 401 || status === 403) {
        geminiStatus = 'UNAUTHENTICATED';
      } else if (status === 429) {
        geminiStatus = 'RESOURCE_EXHAUSTED';
      } else {
        geminiStatus = upErr.rawError?.error?.status || 'INTERNAL';
      }
    }

    const retryAfterSecs = parseRetryAfter(rawMessage);
    log(
      ctx,
      `🛑 [Gemini][${upErr.isUpstreamError ? 'upstream' : isRateLimit ? 'rate_limit' : 'server_error'}→${status}] returning ${status} (Retry-After: ${retryAfterSecs}s): ${rawMessage.substring(0, 120)}`,
    );
    if (!res.headersSent) {
      res.setHeader('Retry-After', String(retryAfterSecs));
      sendJson(res, status, { error: { code: status, message, status: geminiStatus } });
    }
  } finally {
    ctx.chatRequestsInFlight--;
    ctx.lastResponseTimestamp = Date.now();
  }
}

/**
 * Parse the model name from a Gemini-style URL path.
 */
function parseGeminiPath(pathname: string): { model: string | null; isStream: boolean } {
  const match = pathname.match(/\/v1beta\/models\/([^/:]+)(?::(\w+))?/);
  if (!match) return { model: null, isStream: false };
  const model = match[1];
  const operation = match[2] || '';
  return { model, isStream: operation === 'streamGenerateContent' };
}

async function handleGeminiToOpenAi(
  ctx: GeminiHandlerContext,
  _req: GeminiRequest | IncomingMessage,
  res: GeminiStreamResponse,
  ...rest: [boolean, GeminiPayload, string | undefined]
): Promise<void> {
  const [isStream, payload, modelFromPath] = rest;
  const convertedMessages = geminiContentsToOpenAi(
    payload.contents,
    payload.systemInstruction || payload.system_instruction,
  );
  const convertedTools = geminiToolsToOpenAi(payload.tools);
  const sanitized = sanitizeRequest({ messages: convertedMessages, tools: convertedTools }) as {
    messages: Array<{ role: string; content: unknown }>;
    tools: RawToolDefinition[] | null;
  };

  ctx.requestedModel = modelFromPath || payload.model;
  const modelKey = ctx.requestedModel || 'gemini';

  try {
    const raw = await callRawInference(
      ctx,
      sanitized.messages,
      null,
      sanitized.tools,
      []
    );
    if (!raw || (!raw.content && !raw.toolCalls)) throw new Error('Empty response');

    const responseBody = buildGeminiResponse(raw.content || '', raw.toolCalls as OpenAiToolCall[] | null, modelKey);

    if (isStream) {
      if (raw.toolCalls && raw.toolCalls.length > 0) {
        _writeSingleChunkStream(res, responseBody);
      } else {
        await streamGeminiResponse(res, raw.content || '', modelKey);
      }
    } else {
      sendJson(res, 200, responseBody);
    }
  } catch (err: unknown) {
    const upErr = err as UpstreamError;
    const statusCode = upErr.statusCode || 502;
    const msg = upErr instanceof Error ? upErr.message : String(err);
    if (!res.headersSent) {
      sendJson(res, statusCode, {
        error: {
          code: statusCode,
          message: msg || 'OpenAI provider error',
          status: statusCode === 401 || statusCode === 403 ? 'UNAUTHENTICATED' : 'INTERNAL',
        },
      });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}

export { handleGeminiGenerateContent, parseGeminiPath, handleGeminiToOpenAi };
