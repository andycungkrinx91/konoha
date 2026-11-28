'use strict';

// Removed unused extractText

// Rough estimation: 4 characters = 1 token
const CHARS_PER_TOKEN = 3.5;

function estimateTokens(obj: unknown): number {
  if (!obj) return 0;
  const str = typeof obj === 'string' ? obj : JSON.stringify(obj);
  return Math.ceil(str.length / CHARS_PER_TOKEN);
}

// Sidecar starts dropping connections or OOMing heavily around ~600k-700k chars for high-end models.
// We target a safe limit of 500k chars (~125,000 tokens) to prevent ECONNRESET.
const SAFE_CONTEXT_TOKEN_LIMIT = 125000;
const COMPRESSION_THRESHOLD = 0.7; // Compress if we exceed 70% of the limit (87.5k tokens)

/**
 * Normalizes tool names and strips empty ones
 */
function sanitizeTools(tools: unknown): unknown {
  if (!Array.isArray(tools)) return tools;
  return tools.filter((tool) => {
    // Preserve standard empty-name tools (like web_search if they only use 'type')
    const type = tool.type || '';
    if (type && type !== 'function' && !tool.function && tool.name === undefined) {
      return true;
    }
    const fn = tool.function || {};
    const name = fn.name || tool.name;
    return name && String(name).trim().length > 0;
  });
}

/**
 * Strips empty name fields from messages
 */
function sanitizeMessagesNames(messages: unknown): unknown {
  if (!Array.isArray(messages)) return messages;
  return messages.map((msg) => {
    if (msg.name === '') {
      const { name: _name, ...rest } = msg;
      return rest;
    }
    return msg;
  });
}

function collectReceivedToolIds(messages: unknown, startIdx: number): Set<string> {
  const received = new Set<string>();
  const list = (Array.isArray(messages) ? messages : []) as Record<string, unknown>[];
  let lookAhead = startIdx;
  while (lookAhead < list.length && list[lookAhead].role === 'tool') {
    const id = list[lookAhead].tool_call_id;
    if (id) received.add(String(id));
    lookAhead++;
  }
  return received;
}

function findMissingSyntheticTools(
  messages: unknown,
  i: number,
  toolCalls: unknown
): Record<string, unknown>[] {
  const calls = (Array.isArray(toolCalls) ? toolCalls : []) as Record<string, unknown>[];
  const toolCallIds = calls.map((tc) => tc.id).filter(Boolean) as string[];
  if (toolCallIds.length === 0) return [];
  const received = collectReceivedToolIds(messages, i + 1);
  const synthetics: Record<string, unknown>[] = [];
  for (const id of toolCallIds) {
    if (!received.has(id)) {
      synthetics.push({
        role: 'tool',
        tool_call_id: id,
        content: '[No observation returned]',
      });
    }
  }
  return synthetics;
}

/**
 * Fix missing tool responses.
 * If an assistant message has tool_calls, the immediately following message MUST contain the results.
 * If it doesn't, we inject synthetic empty results.
 */
function fixMissingToolResponses(messages: unknown): unknown {
  if (!Array.isArray(messages)) return messages;
  const newMessages: unknown[] = [];

  for (let i = 0; i < messages.length; i++) {
    const msg = (messages as Record<string, unknown>[])[i];
    newMessages.push(msg);

    if (msg.role !== 'assistant' || !Array.isArray(msg.tool_calls) || msg.tool_calls.length === 0) {
      continue;
    }
    const synthetics = findMissingSyntheticTools(messages, i, msg.tool_calls);
    for (const syn of synthetics) {
      newMessages.push(syn);
    }
  }
  return newMessages;
}

/**
 * Compress context by trimming tool results and dropping older messages
 */
function compressContext(messages: unknown, tools: unknown): unknown {
  if (!Array.isArray(messages) || messages.length === 0) return messages;

  const reservedTokens = tools ? estimateTokens(tools) : 0;
  const threshold = Math.max(1, Math.floor((SAFE_CONTEXT_TOKEN_LIMIT - reservedTokens) * COMPRESSION_THRESHOLD));

  let currentTokens = estimateTokens(messages);

  // If we are under the threshold, do nothing
  if (currentTokens <= threshold) {
    return messages;
  }

  let compressed = [...messages];

  // Layer 1: Trim long tool responses
  compressed = compressed.map((msg) => {
    if (msg.role === 'tool' && typeof msg.content === 'string' && msg.content.length > 2000) {
      return {
        ...msg,
        content: msg.content.substring(0, 2000) + '\n... [truncated to prevent memory crash]',
      };
    }
    return msg;
  });

  currentTokens = estimateTokens(compressed);
  if (currentTokens <= threshold) return compressed;

  // Layer 2: Drop older messages
  // Keep system messages and the last N message pairs
  const system = compressed.filter((m) => m.role === 'system' || m.role === 'developer');
  const nonSystem = compressed.filter((m) => m.role !== 'system' && m.role !== 'developer');

  let keep = nonSystem.length;
  while (keep > 2) {
    const candidate = [...system, ...nonSystem.slice(-keep)];
    const tokens = estimateTokens(candidate);
    if (tokens <= threshold) break;
    keep = Math.max(2, Math.floor(keep * 0.7)); // Drop 30% each iteration
  }

  const finalMessages = [...system, ...nonSystem.slice(-keep)];

  // Add summary of dropped messages
  if (keep < nonSystem.length) {
    const dropped = nonSystem.length - keep;
    finalMessages.splice(system.length, 0, {
      role: 'system',
      content: `[Context compressed: ${dropped} earlier messages removed to fit within safe memory limits]`,
    });
  }

  return finalMessages;
}

/**
 * Main sanitization pipeline
 */
function sanitizeRequest(payload: unknown): unknown {
  if (!payload) return payload;

  const newPayload = { ...(payload as Record<string, unknown>) };

  // Token field normalization
  if (newPayload.max_output_tokens !== undefined && newPayload.max_tokens === undefined) {
    newPayload.max_tokens = newPayload.max_output_tokens;
  }

  // Sanitize tools
  if (newPayload.tools) {
    newPayload.tools = sanitizeTools(newPayload.tools);
  }

  // Sanitize and compress messages
  if (newPayload.messages) {
    let messages: unknown = newPayload.messages;
    messages = sanitizeMessagesNames(messages);
    messages = fixMissingToolResponses(messages);
    messages = compressContext(messages, newPayload.tools);
    newPayload.messages = messages;
  }

  return newPayload;
}

export {
  sanitizeRequest,
  sanitizeTools,
  sanitizeMessagesNames,
  fixMissingToolResponses,
  compressContext
};
