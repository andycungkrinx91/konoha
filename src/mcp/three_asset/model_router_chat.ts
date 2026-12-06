'use strict';

/**
 * OpenAI Chat/Responses, Anthropic Messages, and local ACP/Client-Agent transport
 * for the Yamanaka 3D & 2D model router.
 */

import { executeClientAgentChat, type ClientAgentChatResult, type ClientAgentTarget } from './client_agent_chat';

export type ChatProtocolKind = 'chat_completions' | 'responses' | 'messages';

export type ClientAgentRunner = (
  target: ChatTargetLike,
  chatArgs: SendChatMessageArgs,
  requestedModel: string
) => Promise<ClientAgentChatResult>;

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
  protocol?: ChatProtocolKind;
  transport?: 'http' | 'acp' | 'cli';
  client?: string;
  harnessBin?: string;
  acpSupported?: boolean;
  homeDir?: string;
  pathEnv?: string;
  clientAgentRunner?: ClientAgentRunner;
}

export interface ChatProgressPayload {
  model: string;
  contentLength: number;
  reasoningLength: number;
  usage: unknown;
  /** Assistant text appended since the previous report; concatenating these equals the final response text. */
  contentDelta?: string;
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
  protocolUnsupported?: boolean;
  authRequired?: boolean;
  rateLimited?: boolean;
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

function _extractResponsesOutputText(data: Record<string, any> | undefined): { text: string; reasoning: string } {
  if (!data || typeof data !== 'object') return { text: '', reasoning: '' };
  if (typeof data.output_text === 'string' && data.output_text) {
    return { text: data.output_text, reasoning: '' };
  }
  const textParts: string[] = [];
  const reasonParts: string[] = [];
  const outputs = Array.isArray(data.output) ? data.output : [];
  for (const item of outputs) {
    if (!item || typeof item !== 'object') continue;
    const itemType = String(item.type || '');
    if (itemType === 'reasoning') {
      for (const s of [...(Array.isArray(item.summary) ? item.summary : []), ...(Array.isArray(item.content) ? item.content : [])]) {
        if (s && typeof s.text === 'string') reasonParts.push(s.text);
      }
      continue;
    }
    const content = Array.isArray(item.content) ? item.content : [];
    for (const part of content) {
      if (part && typeof part.text === 'string') textParts.push(part.text);
    }
  }
  return { text: textParts.join(''), reasoning: reasonParts.join('') };
}

function _extractAnthropicBlocks(content: unknown): { text: string; reasoning: string } {
  if (!Array.isArray(content)) return { text: '', reasoning: '' };
  const textParts: string[] = [];
  const reasonParts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const rec = block as Record<string, unknown>;
    if (rec.type === 'text' && typeof rec.text === 'string') textParts.push(rec.text);
    else if (rec.type === 'thinking' && typeof rec.thinking === 'string') reasonParts.push(rec.thinking);
  }
  return { text: textParts.join(''), reasoning: reasonParts.join('') };
}

function applySseChunk(chunk: string, acc: SseAccumulator): void {
  const line = chunk.trim();
  if (!line.startsWith('data:')) return;
  const payload = line.slice(5).trim();
  if (!payload || payload === '[DONE]') return;
  let parsed: Record<string, any>;
  try {
    parsed = JSON.parse(payload) as Record<string, any>;
  } catch (_) {
    return;
  }
  if (parsed.usage) acc.usage = parsed.usage;

  if (typeof parsed.type === 'string') {
    if (parsed.type === 'response.output_text.delta' && typeof parsed.delta === 'string') {
      acc.content += parsed.delta;
    } else if (/^response\.reasoning.*delta$/.test(parsed.type) && typeof parsed.delta === 'string') {
      acc.reasoning += parsed.delta;
    } else if (parsed.type === 'response.completed' || parsed.type === 'response.done') {
      if (parsed.response?.usage) acc.usage = parsed.response.usage;
      if (!acc.content) acc.content += _extractResponsesOutputText(parsed.response).text;
    } else if (parsed.type === 'message_start' && parsed.message?.usage) {
      acc.usage = Object.assign({}, acc.usage || {}, parsed.message.usage);
    } else if (parsed.type === 'content_block_delta' && parsed.delta) {
      if (parsed.delta.type === 'text_delta' && typeof parsed.delta.text === 'string') acc.content += parsed.delta.text;
      else if (parsed.delta.type === 'thinking_delta' && typeof parsed.delta.thinking === 'string') acc.reasoning += parsed.delta.thinking;
    } else if (parsed.type === 'message_delta' && parsed.usage) {
      acc.usage = Object.assign({}, acc.usage || {}, parsed.usage);
    }
    acc.rawChunks.push(parsed);
    return;
  }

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
    const data = (await res.json()) as Record<string, any>;
    const choice = data.choices && data.choices[0];
    if (choice) {
      const text = (choice.message && choice.message.content) || choice.text || '';
      const reasoning = (choice.message && choice.message.reasoning_content) || '';
      return { text, reasoning, usage: data.usage || null, raw: data };
    }
    if (typeof data.output_text === 'string' || Array.isArray(data.output)) {
      const out = _extractResponsesOutputText(data);
      return { text: out.text, reasoning: out.reasoning, usage: data.usage || null, raw: data };
    }
    const anth = _extractAnthropicBlocks(data.content);
    return { text: anth.text, reasoning: anth.reasoning, usage: data.usage || null, raw: data };
  }

  const acc: SseAccumulator = { content: '', reasoning: '', usage: null, rawChunks: [] };
  const decoder = new TextDecoder();
  let buffer = '';
  let lastReport = 0;
  let reportedContentLength = 0;
  const flush = (chunk: string): void => {
    buffer += chunk;
    const parts = buffer.split('\n');
    buffer = parts.pop() || '';
    for (const part of parts) applySseChunk(part, acc);
  };
  const report = (): void => {
    if (!chatArgs.onProgress) return;
    const contentDelta = acc.content.slice(reportedContentLength);
    reportedContentLength = acc.content.length;
    chatArgs.onProgress({
      model: requestedModel,
      contentLength: acc.content.length,
      reasoningLength: acc.reasoning.length,
      usage: acc.usage,
      contentDelta
    });
  };

  const reader = res.body && res.body.getReader ? res.body.getReader() : null;
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      flush(decoder.decode(value, { stream: true }));
      if (acc.content.length > reportedContentLength || Date.now() - lastReport > 400) {
        lastReport = Date.now();
        report();
      }
    }
  } else {
    flush(await res.text());
  }
  if (buffer.trim()) applySseChunk(buffer, acc);
  if (acc.rawChunks.length > 0 || acc.content.length > 0 || acc.reasoning.length > 0) {
    report();
  }

  return { text: acc.content, reasoning: acc.reasoning, usage: acc.usage, raw: { chunks: acc.rawChunks.length } };
}

function shouldTargetUseStream(target: ChatTargetLike, chatArgs: SendChatMessageArgs): boolean {
  void target;
  if (chatArgs.stream !== undefined) return Boolean(chatArgs.stream);
  return true;
}

function isProtocolUnsupportedError(status: number, errorText: string): boolean {
  const text = String(errorText || '');
  if (/ModelProtocolUnsupported|does not support this protocol|unsupported protocol|protocol.*not supported/i.test(text)) {
    return true;
  }
  if (status === 400 || status === 404 || status === 422 || status === 501) {
    return /use \/v1\/(?:responses|messages)|only supports? (?:the )?(?:responses|messages)|Responses API|Messages API|Unknown endpoint \/v1\/chat\/completions/i.test(text);
  }
  return false;
}

function _stripProtocolSuffix(baseUrl: string): string {
  return baseUrl.replace(/\/(?:chat\/completions|responses|messages)$/i, '');
}

function _initialProtocolForTarget(baseUrl: string, target: ChatTargetLike): ChatProtocolKind {
  if (/\/responses$/i.test(baseUrl)) return 'responses';
  if (/\/messages$/i.test(baseUrl)) return 'messages';
  if (target.protocol === 'responses' || target.protocol === 'messages' || target.protocol === 'chat_completions') {
    return target.protocol;
  }
  return 'chat_completions';
}

function _fallbackProtocolsFor(attempted: ChatProtocolKind, requestedModel: string, errorText: string): ChatProtocolKind[] {
  const ordered: ChatProtocolKind[] = [];
  if (/\/v1\/responses|responses api/i.test(errorText)) ordered.push('responses', 'messages', 'chat_completions');
  else if (/\/v1\/messages|messages api|anthropic/i.test(errorText)) ordered.push('messages', 'responses', 'chat_completions');
  else if (/claude|anthropic/i.test(requestedModel)) ordered.push('messages', 'responses', 'chat_completions');
  else ordered.push('responses', 'messages', 'chat_completions');
  return ordered.filter((p) => p !== attempted);
}

function _buildResponsesInput(messages: Array<{ role: string; content: unknown }>): {
  instructions?: string;
  input: Array<{ role: string; content: unknown }>;
} {
  const systemParts: string[] = [];
  const input: Array<{ role: string; content: unknown }> = [];
  for (const m of messages) {
    if (m.role === 'system') {
      if (typeof m.content === 'string' && m.content) systemParts.push(m.content);
      continue;
    }
    if (!Array.isArray(m.content)) {
      const partType = m.role === 'assistant' ? 'output_text' : 'input_text';
      input.push({ role: m.role, content: [{ type: partType, text: String(m.content || '') }] });
      continue;
    }
    const mapped = m.content.map((part: any) => {
      if (part?.type === 'image_url' && part.image_url?.url) {
        return { type: 'input_image', image_url: String(part.image_url.url) };
      }
      return { type: m.role === 'assistant' ? 'output_text' : 'input_text', text: String(part?.text || '') };
    });
    input.push({ role: m.role, content: mapped });
  }
  return { ...(systemParts.length ? { instructions: systemParts.join('\n\n') } : {}), input };
}

function _buildAnthropicPayload(messages: Array<{ role: string; content: unknown }>): {
  system?: string;
  messages: Array<{ role: 'user' | 'assistant'; content: unknown }>;
} {
  const systemParts: string[] = [];
  const out: Array<{ role: 'user' | 'assistant'; content: unknown }> = [];
  for (const m of messages) {
    if (m.role === 'system') {
      if (typeof m.content === 'string' && m.content) systemParts.push(m.content);
      continue;
    }
    const role: 'user' | 'assistant' = m.role === 'assistant' ? 'assistant' : 'user';
    if (!Array.isArray(m.content)) {
      out.push({ role, content: String(m.content || '') });
      continue;
    }
    const blocks = m.content.map((part: any) => {
      if (part?.type === 'image_url' && typeof part.image_url?.url === 'string') {
        const match = /^data:([^;]+);base64,(.+)$/s.exec(part.image_url.url);
        if (match) return { type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } };
      }
      return { type: 'text', text: String(part?.text || '') };
    });
    out.push({ role, content: blocks });
  }
  return { ...(systemParts.length ? { system: systemParts.join('\n\n') } : {}), messages: out };
}

function _buildProtocolHttpSpec(
  apiRoot: string,
  protocol: ChatProtocolKind,
  requestedModel: string,
  messages: Array<{ role: string; content: unknown }>,
  chatArgs: SendChatMessageArgs,
  useStream: boolean,
  apiKey: string
): { url: string; headers: Record<string, string>; body: string } {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  if (protocol === 'responses') {
    const { instructions, input } = _buildResponsesInput(messages);
    const omitTemp = /(?:^|\/)(?:o1|o3|o4|gpt-5|codex)/i.test(requestedModel);
    return {
      url: `${apiRoot}/responses`,
      headers,
      body: JSON.stringify({
        model: requestedModel,
        ...(instructions ? { instructions } : {}),
        input,
        ...(!omitTemp && chatArgs.temperature !== undefined ? { temperature: chatArgs.temperature } : {}),
        max_output_tokens: chatArgs.max_tokens || 12288,
        stream: useStream
      })
    };
  }

  if (protocol === 'messages') {
    headers['anthropic-version'] = '2023-06-01';
    if (apiKey) headers['x-api-key'] = apiKey;
    const anth = _buildAnthropicPayload(messages);
    return {
      url: `${apiRoot}/messages`,
      headers,
      body: JSON.stringify({
        model: requestedModel,
        ...(anth.system ? { system: anth.system } : {}),
        messages: anth.messages,
        ...(chatArgs.temperature !== undefined ? { temperature: chatArgs.temperature } : {}),
        max_tokens: chatArgs.max_tokens || 12288,
        stream: useStream
      })
    };
  }

  return {
    url: `${apiRoot}/chat/completions`,
    headers,
    body: JSON.stringify({
      model: requestedModel,
      messages,
      temperature: chatArgs.temperature !== undefined ? chatArgs.temperature : 0.2,
      max_tokens: chatArgs.max_tokens || 12288,
      stream: useStream,
      ...(chatArgs.cacheKey ? { cache_key: chatArgs.cacheKey, prompt_cache_key: chatArgs.cacheKey } : {})
    })
  };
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
  const isClientAgent = target && (target.kind === 'client_agent' || target.transport === 'acp' || target.transport === 'cli');
  if (isClientAgent) {
    const requestedModel = normalizeChatModelId(chatArgs.model || target.model || 'default', target.kind) || 'default';
    return target.clientAgentRunner
      ? target.clientAgentRunner(target, chatArgs, requestedModel)
      : executeClientAgentChat(target as ClientAgentTarget, chatArgs, requestedModel);
  }

  if (!target || (!target.target_url && !target.baseUrl)) {
    throw new Error('Valid target endpoint configuration required for sendChatMessage');
  }

  const baseUrl = (target.target_url || target.baseUrl).replace(/\/+$/, '');
  const apiRoot = _stripProtocolSuffix(baseUrl);
  const apiKey = target.api_key || target.apiKey || '';
  const timeoutMs = chatArgs.timeoutMs || 90000;
  const requestedModel = normalizeChatModelId(chatArgs.model || target.model || 'default', target.kind) || 'default';
  const messages = buildChatMessages(chatArgs);
  const useStream = shouldTargetUseStream(target, chatArgs);

  const initialProtocol = _initialProtocolForTarget(baseUrl, target);
  const queue: ChatProtocolKind[] = [initialProtocol];
  const attempted = new Set<ChatProtocolKind>();

  while (queue.length > 0) {
    const protocol = queue.shift()!;
    if (attempted.has(protocol)) continue;
    attempted.add(protocol);

    const spec = _buildProtocolHttpSpec(apiRoot, protocol, requestedModel, messages, chatArgs, useStream, apiKey);
    let res: Response;
    try {
      res = await fetch(spec.url, {
        method: 'POST',
        headers: spec.headers,
        body: spec.body,
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (err) {
      throw formatNetworkError(err, spec.url, baseUrl, requestedModel);
    }

    if (res.ok) {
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

    const errorText = await res.text().catch(() => '');
    const protoMismatch = isProtocolUnsupportedError(res.status, errorText);
    if (protoMismatch) {
      for (const candidate of _fallbackProtocolsFor(protocol, requestedModel, errorText)) {
        if (!attempted.has(candidate) && !queue.includes(candidate)) queue.push(candidate);
      }
      if (queue.length > 0) continue;
    }

    const err = new Error(`LLM endpoint ${spec.url} failed with HTTP ${res.status}: ${errorText.slice(0, 200)}`) as HttpModelError;
    err.status = res.status;
    err.model = requestedModel;
    err.baseUrl = baseUrl;
    if (protoMismatch) err.protocolUnsupported = true;
    throw err;
  }

  throw new Error(`No supported HTTP protocol succeeded for ${baseUrl}`);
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

  if (httpErr?.authRequired || ((status === 401 || status === 403) && target.kind !== '9router')) {
    state.deadBaseUrls.add(baseUrl);
    return { deadBaseUrl: true, deadPrefix: null };
  }

  if (
    httpErr?.rateLimited ||
    status === 429 ||
    /\b429\b|rate.?limit|quota|too many requests|resource.?exhausted/i.test(msg)
  ) {
    if (target.client === 'antigravity' || /^acp:\/\/antigravity/i.test(baseUrl) || /^cli:\/\/antigravity/i.test(baseUrl)) {
      state.deadBaseUrls.add(baseUrl);
      return { deadBaseUrl: true, deadPrefix: null };
    }
    const normModel = normalizeChatModelId(target.model, target.kind).toLowerCase();
    if (normModel) state.deadTargetKeys.add(`${baseUrl}::model:${normModel}`);
    return { deadBaseUrl: false, deadPrefix: null };
  }

  if (target.client === 'antigravity' || /^acp:\/\/antigravity/i.test(baseUrl) || /^cli:\/\/antigravity/i.test(baseUrl)) {
    state.deadBaseUrls.add(baseUrl);
    return { deadBaseUrl: true, deadPrefix: null };
  }

  if (httpErr?.protocolUnsupported || isProtocolUnsupportedError(status || 0, msg)) {
    const normModel = normalizeChatModelId(target.model, target.kind).toLowerCase();
    if (normModel) state.deadTargetKeys.add(`${baseUrl}::model:${normModel}`);
    return { deadBaseUrl: false, deadPrefix: null };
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
  const msg = String(httpErr.message || '');
  if (httpErr.networkFailure || httpErr.status === 404 || httpErr.authRequired || httpErr.status === 401 || httpErr.status === 403) {
    return false;
  }
  if (httpErr.protocolUnsupported || isProtocolUnsupportedError(httpErr.status || 0, msg)) {
    return false;
  }
  if (httpErr.status === 400 || httpErr.status === 413 || httpErr.status === 415 || httpErr.status === 422) {
    return true;
  }
  return /image_url|image input|does not support image|vision.*not supported|multimodal|expected a string|content must be a string|unsupported.*image|images are not supported/i.test(msg);
}

export {
  isProtocolUnsupportedError,
  sendChatMessage,
  createTargetFailoverState,
  extractModelProviderPrefix,
  shouldSkipTarget,
  recordTargetFailure,
  isMultimodalRejectionError
};
