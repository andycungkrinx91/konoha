'use strict';

/**
 * OpenAI-compatible HTTP / SSE chat transport for the Yamanaka 3D model router.
 */

export interface ChatTargetLike {
  kind: string;
  target_url: string;
  baseUrl: string;
  api_key: string;
  apiKey: string;
  model: string;
  group?: string;
  source?: string;
  textOnly?: boolean;
  text_only?: boolean;
  supportsVision?: boolean;
  capabilities?: unknown;
}

export interface ChatProgressPayload {
  model: string;
  contentLength: number;
  reasoningLength: number;
  usage: unknown;
}

export interface SendChatMessageArgs {
  messages?: Array<{ role: string; content: unknown }>;
  system?: string;
  userText?: string;
  imageBuffer?: Buffer | null;
  mimeType?: string;
  extraImages?: Array<{ buffer?: Buffer; mimeType?: string }>;
  model?: string | null;
  temperature?: number;
  max_tokens?: number;
  timeoutMs?: number;
  stream?: boolean;
  cacheKey?: string;
  onProgress?: (progress: ChatProgressPayload) => void;
}

export interface HttpModelError extends Error {
  status?: number;
  model?: string;
  networkFailure?: boolean;
  causeCode?: string;
  baseUrl?: string;
}

export interface TargetFailoverState {
  deadBaseUrls: Set<string>;
  deadProviderPrefixes: Set<string>;
  deadTargetKeys: Set<string>;
}

interface SseAccumulator {
  content: string;
  reasoning: string;
  usage: unknown;
  rawChunks: unknown[];
}

const PROVIDER_PREFIX = /^(?:9router[/-])+/i;
const EFFORT_SUFFIX = /:(?:none|low|medium|high|max|auto|xhigh|thinking)$/i;

function normalizeChatModelId(rawId: unknown, targetKind?: string): string {
  if (!rawId || typeof rawId !== 'string') return '';
  let normalized = rawId.trim().replace(PROVIDER_PREFIX, '').replace(EFFORT_SUFFIX, '').trim();
  const kind = String(targetKind || '').trim();
  if (kind && kind !== '9router' && kind !== 'custom' && kind !== 'bridge') {
    const kindPrefix = new RegExp(`^${kind.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`, 'i');
    if (kindPrefix.test(normalized)) {
      normalized = normalized.replace(kindPrefix, '').trim();
    }
  }
  return normalized;
}

function formatNetworkError(err: unknown, chatUrl: string, baseUrl: string, model: string): HttpModelError {
  const baseErr = err instanceof Error ? err : new Error(String(err || 'network error'));
  const cause = (baseErr as { cause?: { code?: string; message?: string; address?: string; port?: number } }).cause;
  const code = cause?.code || '';
  const detail = cause?.message || baseErr.message || 'fetch failed';
  const wrapped = new Error(`LLM endpoint ${chatUrl} unreachable (${code ? `${code}: ` : ''}${detail})`) as HttpModelError;
  wrapped.model = model;
  wrapped.baseUrl = baseUrl;
  wrapped.causeCode = code || undefined;
  wrapped.networkFailure = true;
  return wrapped;
}

function buildChatMessages(chatArgs: SendChatMessageArgs): Array<{ role: string; content: unknown }> {
  if (Array.isArray(chatArgs.messages)) return chatArgs.messages;
  const messages: Array<{ role: string; content: unknown }> = [];
  if (chatArgs.system) messages.push({ role: 'system', content: chatArgs.system });
  if (chatArgs.imageBuffer) {
    const mime = chatArgs.mimeType || 'image/png';
    const content: unknown[] = [
      { type: 'text', text: chatArgs.userText || '' },
      { type: 'image_url', image_url: { url: `data:${mime};base64,${chatArgs.imageBuffer.toString('base64')}` } }
    ];
    for (const extra of chatArgs.extraImages || []) {
      if (!extra || !extra.buffer) continue;
      content.push({
        type: 'image_url',
        image_url: { url: `data:${extra.mimeType || 'image/png'};base64,${extra.buffer.toString('base64')}` }
      });
    }
    messages.push({ role: 'user', content });
  } else if (chatArgs.userText) {
    messages.push({ role: 'user', content: chatArgs.userText });
  }
  return messages;
}

function applySseChunk(chunk: string, acc: SseAccumulator): void {
  const line = chunk.trim();
  if (!line.startsWith('data:')) return;
  const payload = line.slice(5).trim();
  if (!payload || payload === '[DONE]') return;
  let parsed: {
    usage?: unknown;
    choices?: Array<{ delta?: { content?: string; reasoning_content?: string }; message?: { content?: string; reasoning_content?: string }; text?: string }>;
  };
  try {
    parsed = JSON.parse(payload) as typeof parsed;
  } catch (_) {
    return;
  }
  if (parsed.usage) acc.usage = parsed.usage;
  const choice = parsed.choices && parsed.choices[0];
  if (!choice) return;
  const delta = choice.delta || choice.message || {};
  if (typeof delta.content === 'string') acc.content += delta.content;
  if (typeof delta.reasoning_content === 'string') acc.reasoning += delta.reasoning_content;
  if (typeof choice.text === 'string') acc.content += choice.text;
  acc.rawChunks.push(parsed);
}

async function readChatResponse(
  res: Response,
  chatArgs: SendChatMessageArgs,
  requestedModel: string
): Promise<{ text: string; reasoning: string; usage: unknown; raw: unknown }> {
  const contentType = String(res.headers.get('content-type') || '');
  const shouldStream = contentType.includes('text/event-stream') || !contentType.includes('json');

  if (!shouldStream) {
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string; reasoning_content?: string }; text?: string }>;
      usage?: unknown;
    };
    const choice = data.choices && data.choices[0];
    const text = (choice && choice.message && choice.message.content) || (choice && choice.text) || '';
    const reasoning = (choice && choice.message && choice.message.reasoning_content) || '';
    return { text, reasoning, usage: data.usage || null, raw: data };
  }

  const acc: SseAccumulator = { content: '', reasoning: '', usage: null, rawChunks: [] };
  const decoder = new TextDecoder();
  let buffer = '';
  let lastReport = 0;
  const flush = (chunk: string): void => {
    buffer += chunk;
    const parts = buffer.split('\n');
    buffer = parts.pop() || '';
    for (const part of parts) applySseChunk(part, acc);
  };

  const reader = res.body && res.body.getReader ? res.body.getReader() : null;
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      flush(decoder.decode(value, { stream: true }));
      if (chatArgs.onProgress && Date.now() - lastReport > 400) {
        lastReport = Date.now();
        chatArgs.onProgress({ model: requestedModel, contentLength: acc.content.length, reasoningLength: acc.reasoning.length, usage: acc.usage });
      }
    }
  } else {
    flush(await res.text());
  }
  if (buffer.trim()) applySseChunk(buffer, acc);
  if (chatArgs.onProgress && (acc.rawChunks.length > 0 || acc.content.length > 0 || acc.reasoning.length > 0)) {
    chatArgs.onProgress({ model: requestedModel, contentLength: acc.content.length, reasoningLength: acc.reasoning.length, usage: acc.usage });
  }

  return { text: acc.content, reasoning: acc.reasoning, usage: acc.usage, raw: { chunks: acc.rawChunks.length } };
}

function shouldTargetUseStream(target: ChatTargetLike, chatArgs: SendChatMessageArgs): boolean {
  void target;
  if (chatArgs.stream !== undefined) return Boolean(chatArgs.stream);
  return true;
}

async function sendChatMessage(
  target: ChatTargetLike,
  chatArgs: SendChatMessageArgs = {}
): Promise<{
  text: string;
  content: string;
  reasoning: string;
  model_used: string;
  usage: unknown;
  raw: unknown;
}> {
  if (!target || (!target.target_url && !target.baseUrl)) {
    throw new Error('Valid target endpoint configuration required for sendChatMessage');
  }

  const baseUrl = (target.target_url || target.baseUrl).replace(/\/+$/, '');
  const apiKey = target.api_key || target.apiKey || '';
  const timeoutMs = chatArgs.timeoutMs || 90000;
  const requestedModel = normalizeChatModelId(chatArgs.model || target.model || 'default', target.kind) || 'default';
  const messages = buildChatMessages(chatArgs);

  const chatUrl = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const useStream = shouldTargetUseStream(target, chatArgs);

  let res: Response;
  try {
    res = await fetch(chatUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: requestedModel,
        messages,
        temperature: chatArgs.temperature !== undefined ? chatArgs.temperature : 0.2,
        max_tokens: chatArgs.max_tokens || 12288,
        stream: useStream,
        ...(chatArgs.cacheKey ? { cache_key: chatArgs.cacheKey, prompt_cache_key: chatArgs.cacheKey } : {})
      }),
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (err) {
    throw formatNetworkError(err, chatUrl, baseUrl, requestedModel);
  }

  if (!res.ok) {
    const errorText = await res.text().catch(() => '');
    const err = new Error(`LLM endpoint ${chatUrl} failed with HTTP ${res.status}: ${errorText.slice(0, 200)}`) as HttpModelError;
    err.status = res.status;
    err.model = requestedModel;
    err.baseUrl = baseUrl;
    throw err;
  }

  const parsed = await readChatResponse(res, chatArgs, requestedModel);
  return {
    text: parsed.text,
    content: parsed.text,
    reasoning: parsed.reasoning,
    model_used: requestedModel,
    usage: parsed.usage,
    raw: parsed.raw
  };
}

function createTargetFailoverState(): TargetFailoverState {
  return {
    deadBaseUrls: new Set<string>(),
    deadProviderPrefixes: new Set<string>(),
    deadTargetKeys: new Set<string>()
  };
}

function normalizeTargetBaseUrl(target: ChatTargetLike): string {
  return String(target?.target_url || target?.baseUrl || '').replace(/\/+$/, '');
}

function extractModelProviderPrefix(modelId: unknown): string | null {
  if (!modelId || typeof modelId !== 'string') return null;
  const cleaned = modelId.trim().replace(PROVIDER_PREFIX, '').replace(EFFORT_SUFFIX, '').trim();
  const slashIdx = cleaned.indexOf('/');
  if (slashIdx <= 0) return null;
  return cleaned.slice(0, slashIdx).trim().toLowerCase() || null;
}

function shouldSkipTarget(target: ChatTargetLike, state: TargetFailoverState): boolean {
  const baseUrl = normalizeTargetBaseUrl(target);
  if (!baseUrl || state.deadBaseUrls.has(baseUrl)) return true;
  const prefix = extractModelProviderPrefix(target.model);
  if (prefix && state.deadProviderPrefixes.has(`${baseUrl}::${prefix}`)) return true;
  const normModel = normalizeChatModelId(target.model, target.kind).toLowerCase();
  if (normModel && state.deadTargetKeys.has(`${baseUrl}::model:${normModel}`)) return true;
  return false;
}

function recordTargetFailure(
  target: ChatTargetLike,
  err: unknown,
  state: TargetFailoverState
): { deadBaseUrl: boolean; deadPrefix: string | null } {
  const baseUrl = normalizeTargetBaseUrl(target);
  if (!baseUrl) return { deadBaseUrl: false, deadPrefix: null };
  const httpErr = err as HttpModelError | undefined;
  const msg = String(httpErr?.message || err || '');
  const status = typeof httpErr?.status === 'number' ? httpErr.status : undefined;

  if (httpErr?.networkFailure || /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|unreachable/i.test(msg)) {
    state.deadBaseUrls.add(baseUrl);
    return { deadBaseUrl: true, deadPrefix: null };
  }

  if ((status === 401 || status === 403) && target.kind !== '9router') {
    state.deadBaseUrls.add(baseUrl);
    return { deadBaseUrl: true, deadPrefix: null };
  }

  const is404CredOrMissing =
    status === 404 || /HTTP 404|No active credentials for provider|model_not_found/i.test(msg);
  if (is404CredOrMissing) {
    const prefixes = new Set<string>();
    const modelPrefix = extractModelProviderPrefix(target.model);
    if (modelPrefix) prefixes.add(modelPrefix);
    const providerMatch = msg.match(/No active credentials for provider[:\s]+([a-zA-Z0-9._-]+)/i);
    if (providerMatch && providerMatch[1]) prefixes.add(providerMatch[1].trim().toLowerCase());
    for (const prefix of prefixes) {
      state.deadProviderPrefixes.add(`${baseUrl}::${prefix}`);
    }
    const normModel = normalizeChatModelId(target.model, target.kind).toLowerCase();
    if (normModel) state.deadTargetKeys.add(`${baseUrl}::model:${normModel}`);
    return { deadBaseUrl: false, deadPrefix: [...prefixes][0] || null };
  }

  return { deadBaseUrl: false, deadPrefix: null };
}

function isMultimodalRejectionError(err: unknown): boolean {
  const httpErr = err as HttpModelError | undefined;
  if (!httpErr) return false;
  if (httpErr.networkFailure || httpErr.status === 404) return false;
  if (httpErr.status === 400 || httpErr.status === 413 || httpErr.status === 415 || httpErr.status === 422) {
    return true;
  }
  const msg = String(httpErr.message || '');
  return /image_url|image input|does not support image|vision.*not supported|multimodal|expected a string|content must be a string|unsupported.*image|images are not supported/i.test(msg);
}

export {
  sendChatMessage,
  createTargetFailoverState,
  extractModelProviderPrefix,
  shouldSkipTarget,
  recordTargetFailure,
  isMultimodalRejectionError
};
