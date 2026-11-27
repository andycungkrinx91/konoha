import { log, verboseLog, type BridgeUiContext } from '../utils';
import { extractText } from '../images';
import { discoverSidecar, type SidecarDiscoveryContext, type SidecarInfo } from './discovery';
import { makeH2JsonCall } from './rpc';
import { callSidecarChat, type CascadeContext, type SidecarImageInput } from './cascade';
import { getConfigValue } from '../../config_access';

export interface RawToolDefinition {
  type?: string;
  function?: {
    name?: string;
    description?: string;
    parameters?: unknown;
  };
}

export interface RawToolCall {
  index?: number;
  id?: string;
  type?: string;
  function?: {
    name?: string;
    arguments?: string;
  };
}

export interface RawChatMessage {
  role?: string;
  content?: unknown;
  name?: string;
  tool_call_id?: string;
  tool_calls?: RawToolCall[];
}

export interface RawBridgeConfig {
  provider?: string;
  targetUrl?: string;
  apiKey?: string;
}

export interface RawInferenceContext extends BridgeUiContext, SidecarDiscoveryContext {
  bridgeConfig?: RawBridgeConfig;
  requestedModel?: string;
  sidecarInfo?: SidecarInfo | null;
  sidecarInfoTimestamp?: number;
  cascadePromises?: CascadeContext['cascadePromises'];
  activeCascades?: CascadeContext['activeCascades'];
}

interface ParsedToolCallResult {
  content: string | null;
  toolCalls: RawToolCall[] | null;
  usage?: Record<string, unknown> | null;
}

interface UpstreamHttpError extends Error {
  statusCode?: number;
  isUpstreamError?: boolean;
  rawError?: unknown;
}

// Map raw-inference string enum → sidecar numeric model value
const MODEL_ENUM_TO_VALUE: Record<string, number> = {
  MODEL_PLACEHOLDER_M18: 1018,
  MODEL_PLACEHOLDER_M16: 1037,
  MODEL_PLACEHOLDER_M36: 1036,
  MODEL_PLACEHOLDER_M35: 1035,
  MODEL_PLACEHOLDER_M26: 1026,
  MODEL_OPENAI_GPT_OSS_120B_MEDIUM: 342,
};

// Raw Inference via GetModelResponse
// Bypasses Cascade entirely — pure LLM inference.
//
// Schema (decoded from sidecar protobuf):
//   Request:  { prompt: string, model: string }
//   Response: { response: string }

function _formatSingleTool(tool: RawToolDefinition): string[] {
  if (tool.type !== 'function' || !tool.function) return [];
  const fn = tool.function;
  const lines = [`## ${fn.name}`];
  if (fn.description) lines.push(fn.description);
  if (fn.parameters) lines.push('Parameters: ' + JSON.stringify(fn.parameters, null, 2));
  lines.push('');
  return lines;
}

function _formatToolsBlock(tools: RawToolDefinition[] | null | undefined): string[] {
  if (!tools || tools.length === 0) return [];
  const parts = [
    '# Available Tools\n',
    'When you need to use a tool, respond with EXACTLY this format (one per line):',
    '<tool_call>{"name": "tool_name", "arguments": {"arg1": "value1"}}</tool_call>\n',
    'You may include multiple tool calls. After all tool calls, you may include additional text.',
    'The human will execute the tools and return the results enclosed in <observation> tags.',
    'CRITICAL: Do NOT simulate tool execution. Do NOT generate <observation> tags yourself. Stop and wait for the human to return the results.\n',
  ];
  for (const tool of tools) {
    parts.push(..._formatSingleTool(tool));
  }
  parts.push('---\n');
  return parts;
}

function _formatAssistantMessage(msg: RawChatMessage, content: string): string {
  if (!msg.tool_calls || msg.tool_calls.length === 0) {
    return `[Assistant]\n${content}\n`;
  }
  const toolCallTexts = msg.tool_calls.map((tc) => {
    const fn = tc.function || {};
    return `<tool_call>{"name": "${fn.name}", "arguments": ${fn.arguments || '{}'}}</tool_call>`;
  });
  return `[Assistant]\n${content || ''}${toolCallTexts.join('\n')}\n`;
}

function _formatSingleMessage(msg: RawChatMessage): string {
  const role = msg.role || 'user';
  const content = extractText(msg.content);
  if (role === 'system') return `[System]\n${content}\n`;
  if (role === 'user') return `[User]\n${content}\n`;
  if (role === 'assistant') return _formatAssistantMessage(msg, content);
  if (role === 'tool') {
    const toolName = msg.name || msg.tool_call_id || 'tool';
    return `<observation>\n[Tool Result: ${toolName}]\n${content}\n</observation>\n`;
  }
  return '';
}

/**
 * Format OpenAI-style messages into a single prompt string for GetModelResponse.
 *
 * The raw endpoint only accepts a flat prompt, so we concatenate all messages
 * with role labels. Tool definitions and results are formatted inline.
 */
function formatMessagesAsPrompt(messages: RawChatMessage[], tools?: RawToolDefinition[] | null): string {
  const parts = _formatToolsBlock(tools);
  for (const msg of messages) {
    const formatted = _formatSingleMessage(msg);
    if (formatted) parts.push(formatted);
  }
  return parts.join('\n');
}

function _pushParsedToolCall(toolCalls: RawToolCall[], name: string | undefined, serializedArgs: string): void {
  toolCalls.push({
    index: toolCalls.length,
    id: `call_${Date.now()}_${toolCalls.length}`,
    type: 'function',
    function: {
      name,
      arguments: serializedArgs,
    },
  });
}

function _extractXmlTagParams(paramBlock: string, paramRegex: RegExp): Record<string, string> {
  const args: Record<string, string> = {};
  let pMatch: RegExpExecArray | null;
  while ((pMatch = paramRegex.exec(paramBlock)) !== null) {
    args[pMatch[1]] = pMatch[2].trim();
  }
  return args;
}

/**
 * Parse tool calls from the LLM's raw text response.
 * Looks for <tool_call>...</tool_call> blocks and extracts them.
 *
 * Hallucination fence: only the portion of the response *before* the first
 * <observation> tag is parsed.  When a raw-inference model runs a self-contained
 * ReAct loop in one shot it generates:
 *   <tool_call>A</tool_call>
 *   <observation>fake result</observation>   ← hallucinated
 *   <tool_call>B based on fake A</tool_call> ← unreliable!
 * Discarding everything from the first <observation> onward enforces proper
 * single-step turn-based tool calling: the client executes real tool(s),
 * sends real results back, and the model generates the next step using
 * actual data — the same as OpenAI / Anthropic tool calling.
 */
function parseToolCalls(responseText: string): ParsedToolCallResult {
  const toolCalls: RawToolCall[] = [];

  // ── Hallucination fence ─────────────────────────────────────────────────
  // Only consider text before the first <observation> tag.
  const firstObsIdx = responseText.search(/<observation>/i);
  const parseText = firstObsIdx !== -1 ? responseText.substring(0, firstObsIdx) : responseText;

  // Parse 1: Custom JSON `<tool_call>` format
  const toolCallRegex = /<tool_call>\s*(\{[\s\S]*?\})\s*<\/tool_call>/g;
  let match: RegExpExecArray | null;
  while ((match = toolCallRegex.exec(parseText)) !== null) {
    try {
      const parsed = JSON.parse(match[1]) as { name?: string; arguments?: unknown };
      const serialized = typeof parsed.arguments === 'string'
        ? parsed.arguments
        : JSON.stringify(parsed.arguments || {});
      _pushParsedToolCall(toolCalls, parsed.name, serialized);
    } catch {
      // If JSON parsing fails, skip this tool call
    }
  }

  // Parse 2: Native XML format used by Claude/Minimax (`<invoke>` blocks)
  // Supports `<minimax:tool_call><invoke>...</invoke></minimax:tool_call>` or direct `<invoke>`
  const invokeRegex = /<invoke>\s*<tool_name>([\s\S]*?)<\/tool_name>([\s\S]*?)<\/invoke>/g;
  while ((match = invokeRegex.exec(parseText)) !== null) {
    const args = _extractXmlTagParams(match[2], /<parameter\s+name="([^"]+)">([\s\S]*?)<\/parameter>/g);
    _pushParsedToolCall(toolCalls, match[1].trim(), JSON.stringify(args));
  }

  // Parse 3: Native Claude 3 format (`<tool_use>` blocks)
  // `<tool_use>\n<name>tool_name</name>\n<input>\n<param_name>value</param_name>\n</input>\n</tool_use>`
  const toolUseRegex = /<tool_use>\s*<name>([\s\S]*?)<\/name>\s*<input>([\s\S]*?)<\/input>\s*<\/tool_use>/g;
  while ((match = toolUseRegex.exec(parseText)) !== null) {
    const args = _extractXmlTagParams(match[2], /<([a-zA-Z0-9_-]+)>([\s\S]*?)<\/\1>/g);
    _pushParsedToolCall(toolCalls, match[1].trim(), JSON.stringify(args));
  }

  // Remove tool blocks from the pre-fence text to get the pure conversational text.
  // Anything after firstObsIdx is hallucinated ReAct continuation — already excluded.
  let content = parseText.replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '');
  content = content.replace(/<minimax:tool_call>[\s\S]*?<\/minimax:tool_call>/g, '');
  content = content.replace(/<function_calls>[\s\S]*?<\/function_calls>/g, ''); // Common wrapper
  content = content.replace(/<invoke>[\s\S]*?<\/invoke>/g, '');
  content = content.replace(/<tool_use>[\s\S]*?<\/tool_use>/g, '');
  content = content.trim();

  return {
    content: content || null,
    toolCalls: toolCalls.length > 0 ? toolCalls : null,
  };
}

let inferenceQueue: Promise<void> = Promise.resolve();

/**
 * Serialize GetModelResponse calls: only ONE runs at a time, with a 2-second
 * cooldown between consecutive calls. This prevents the sidecar from returning
 * RESOURCE_EXHAUSTED when multiple clients fire parallel requests.
 */
function enqueueInference<T>(fn: () => Promise<T>): Promise<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const resultPromise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  inferenceQueue = inferenceQueue.then(async () => {
    try {
      resolve(await fn());
    } catch (err) {
      reject(err);
    }
    await new Promise((r) => setTimeout(r, 2000));
  });
  return resultPromise;
}

async function _resolveWorkingLsPort(info: SidecarInfo, mainCsrf: string): Promise<number | null> {
  const lsPorts = [
    ...info.actualPorts.filter((p) => p !== info.extensionServerPort),
    info.extensionServerPort,
  ];
  for (const port of lsPorts) {
    try {
      await makeH2JsonCall(port, mainCsrf, info.certPath, 'GetStatus', {});
      return port;
    } catch {
      // try next port
    }
  }
  return null;
}

/**
 * Call the sidecar's GetModelResponse for raw LLM inference.
 *
 * `usage` is present only when the upstream reported counts (the `openai`
 * provider path). Text/cascade/fallback branches return no `usage` because no
 * provider payload carries one; callers must treat absence as unknown rather
 * than as zero.
 */
async function callRawInference(
  ctx: RawInferenceContext,
  messages: RawChatMessage[],
  modelEnum: string | null | undefined,
  tools: RawToolDefinition[] | null = null,
  images: SidecarImageInput[] = []
): Promise<ParsedToolCallResult> {
  if (ctx.bridgeConfig && ctx.bridgeConfig.provider === 'openai') {
    return callOpenAiInference(ctx, messages, modelEnum, tools, images);
  }

  const enumKey = modelEnum || '';
  if (images && images.length > 0) {
    log(ctx, `🖼️ Images detected! Raw inference does not support vision. Routing to Cascade API...`);
    const numericModelValue = MODEL_ENUM_TO_VALUE[enumKey] || 1035;
    // Cascade is the ONLY endpoint that natively supports the 'media' field for images.
    const cascadeCtx: CascadeContext = {
      ...ctx,
      cascadePromises: ctx.cascadePromises ?? new Map(),
      activeCascades: ctx.activeCascades ?? new Map(),
    };
    const text = await callSidecarChat(cascadeCtx, messages, numericModelValue, null, null, images);
    return { content: text, toolCalls: null };
  }

  // Format the prompt
  const prompt = formatMessagesAsPrompt(messages, tools);

  log(ctx, `🧠 Raw inference: ${prompt.length} chars, model=${modelEnum}, tools=${tools ? tools.length : 0}`);

  // Call GetModelResponse with an extended timeout.
  // Large prompts or slow thinking models can take several minutes.
  const rawTimeout = getConfigValue('inference_timeout_ms');
  const inferenceTimeoutMs = typeof rawTimeout === 'number' ? rawTimeout : Number(rawTimeout) || undefined;

  // The JSON GetModelResponse endpoint expects the numeric model enum value
  // (e.g. 1018), NOT the proto-style string ("MODEL_PLACEHOLDER_M18"). Sending
  // the string causes 2013 "invalid params, unknown model" rejections. The
  // cascade path already sends numeric values; raw inference must do the same.
  const numericModelValue = MODEL_ENUM_TO_VALUE[enumKey] || 1035;
  const reqBody = {
    prompt,
    model: numericModelValue,
  };

  // Retry loop for transient gRPC / connection / sidecar / resource limits.
  // enqueueInference serializes all calls: only 1 GetModelResponse at a time,
  // with a 2-second cooldown between consecutive calls.
  const MAX_RETRIES = 4;
  const RETRY_DELAY_MS = 2000;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    if (attempt > 0) {
      log(ctx, `⏳ Retry ${attempt}/${MAX_RETRIES} after ${RETRY_DELAY_MS / 1000}s backoff...`);
      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    }

    let info: SidecarInfo | null;
    let mainCsrf: string;
    let lsPort: number;
    try {
      info = await discoverSidecar(ctx);
      if (!info) throw new Error('Sidecar not discovered');

      if (!info.csrfTokens || info.csrfTokens.length === 0) {
        throw new Error('Sidecar discovered but no CSRF tokens available');
      }
      mainCsrf = info.csrfTokens[0];
      const resolvedPort = await _resolveWorkingLsPort(info, mainCsrf);
      if (!resolvedPort) {
        throw new Error('No reachable LS port');
      }
      lsPort = resolvedPort;
    } catch (discoveryErr: unknown) {
      const msg = discoveryErr instanceof Error ? discoveryErr.message : String(discoveryErr);
      const isRetryable =
        msg.includes('Sidecar not discovered') ||
        msg.includes('No reachable LS port') ||
        msg.includes('CSRF');

      if (attempt < MAX_RETRIES && isRetryable) {
        log(ctx, `⚠️ Sidecar discovery attempt ${attempt + 1} failed: ${msg}`);
        ctx.sidecarInfo = null;
        ctx.sidecarInfoTimestamp = 0;
        continue;
      }
      throw discoveryErr;
    }

    try {
      const resolvedInfo = info;
      const result = (await enqueueInference(() =>
        makeH2JsonCall(lsPort, mainCsrf, resolvedInfo.certPath, 'GetModelResponse', reqBody, 1, inferenceTimeoutMs),
      )) as { response?: string } | null;

      const responseText = (result && result.response) || '';
      verboseLog(ctx, `🧠 Raw response dump (${responseText.length} chars)`, responseText);
      log(ctx, `🧠 Raw response: ${responseText.length} chars`);

      // Check if upstream silently returned a Google API proxy error as plaintext.
      if (
        responseText.length < 1000 &&
        (responseText.includes("Method doesn't allow unregistered callers") ||
          responseText.includes('RESOURCE_EXHAUSTED'))
      ) {
        throw new Error(`Upstream API failed: ${responseText.substring(0, 200)}`);
      }

      if (responseText.trim().length === 0) {
        return {
          content:
            '⚠️ **Inference Blocked**: The model returned an empty response. This usually occurs when the prompt triggers a Google API safety filter (e.g. sensitive code, PII, or security flags) or encounters a silent internal error. Please modify your prompt and try again.',
          toolCalls: null,
        };
      }

      // Auth failure — invalidate sidecar cache so next request triggers re-discovery.
      const isAuthError =
        responseText.length < 500 &&
        (responseText.includes('PERMISSION_DENIED') ||
          responseText.includes('Verify your account') ||
          responseText.includes('403 Forbidden') ||
          /^(?:HTTP )?401\b/i.test(responseText.trim()));

      if (isAuthError) {
        log(ctx, '⚠️ Auth failure detected in raw response — invalidating sidecar cache to force re-discovery');
        ctx.sidecarInfo = null;
        ctx.sidecarInfoTimestamp = 0;
        throw new Error(`Auth failure (sidecar cache cleared): ${responseText.substring(0, 200)}`);
      }

      // Success — parse tool calls if applicable and return
      if (tools && tools.length > 0) {
        return parseToolCalls(responseText);
      }
      return { content: responseText, toolCalls: null };
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err || '');
      const isRetryable =
        errMsg.includes('RESOURCE_EXHAUSTED') ||
        errMsg.includes('model not found') ||
        errMsg.includes('unknown model key') ||
        errMsg.includes('Sidecar not discovered') ||
        errMsg.includes('No reachable LS port') ||
        errMsg.includes('H2 connect') ||
        errMsg.includes('H2 timeout') ||
        errMsg.includes('ECONNRESET') ||
        errMsg.includes('socket hang up') ||
        errMsg.includes('empty content') ||
        errMsg.includes('INTERNAL') ||
        errMsg.includes('HTTP 500');

      if (attempt < MAX_RETRIES && isRetryable) {
        log(ctx, `⚠️ Raw inference attempt ${attempt + 1} failed: ${errMsg.substring(0, 100)}`);
        ctx.sidecarInfo = null;
        ctx.sidecarInfoTimestamp = 0;
        continue;
      }
      throw err;
    }
  }
  throw new Error('Raw inference retry loop exhausted');
}

async function callOpenAiInference(
  ctx: RawInferenceContext,
  messages: RawChatMessage[],
  _modelEnum: string | null | undefined,
  tools: RawToolDefinition[] | null = null,
  _images: SidecarImageInput[] = []
): Promise<ParsedToolCallResult> {
  const bridgeConfig = ctx.bridgeConfig || {};
  const targetUrl = bridgeConfig.targetUrl || '';
  if (!targetUrl) {
    throw new Error('OpenAI bridge targetUrl is not configured');
  }

  let requestUrl = targetUrl;
  if (!requestUrl.endsWith('/chat/completions')) {
    if (requestUrl.endsWith('/')) {
      requestUrl = requestUrl.slice(0, -1);
    }
    if (requestUrl.endsWith('/v1')) {
      requestUrl = requestUrl + '/chat/completions';
    } else {
      requestUrl = requestUrl + '/v1/chat/completions';
    }
  }

  const model = ctx.requestedModel || 'gpt-4o';
  log(ctx, `📡 Forwarding OpenAI request to: ${requestUrl} (model: ${model})`);

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (bridgeConfig.apiKey) {
    headers['Authorization'] = `Bearer ${bridgeConfig.apiKey}`;
  }

  const reqBody: { model: string; messages: RawChatMessage[]; tools?: RawToolDefinition[] } = {
    model,
    messages,
  };
  if (tools && tools.length > 0) {
    reqBody.tools = tools;
  }

  const response = await fetch(requestUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(reqBody),
    signal: AbortSignal.timeout(120000),
  });

  if (!response.ok) {
    const errorText = await response.text();
    let parsedJson: { error?: { message?: string }; message?: string } | null = null;
    try {
      parsedJson = JSON.parse(errorText) as { error?: { message?: string }; message?: string };
    } catch { /* intentional best-effort fallback: failure here must never crash the runtime */ }

    const err: UpstreamHttpError = new Error(
      parsedJson?.error?.message || parsedJson?.message || `OpenAI Provider HTTP ${response.status}: ${errorText}`
    );
    err.statusCode = response.status;
    err.isUpstreamError = true;
    err.rawError = parsedJson;
    throw err;
  }

  const result = (await response.json()) as {
    choices?: Array<{ message?: { content?: string | null; tool_calls?: RawToolCall[] | null } }>;
    usage?: Record<string, unknown> | null;
  };
  const choice = result.choices && result.choices[0];
  if (!choice || !choice.message) {
    throw new Error('Invalid response structure from OpenAI provider');
  }

  const content = choice.message.content || null;
  const toolCalls = choice.message.tool_calls || null;
  // The upstream may have reported counts; carry them so the Anthropic handler
  // can emit and persist them instead of hardcoding zeros.
  const usage = result.usage && typeof result.usage === 'object' ? result.usage : null;

  return { content, toolCalls, usage };
}

export { callRawInference, formatMessagesAsPrompt, parseToolCalls };
