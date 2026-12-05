/**
 * Outbound payload hygiene for the LLM bridge.
 *
 * Keeps caller tool order intact, deduplicates redundant tool definitions,
 * minifies HTML/JSON tool results losslessly, and caps oversized tool results
 * with an explicit truncation marker preserving head, middle anchors, and tail.
 */

import { getConfigValue, contextBudget } from '@konoha/kernel';
const { extractKeyMiddleAnchors } = contextBudget;
import { compressWebOutput } from './web_content';

export const DEFAULT_MAX_TOOL_OUTPUT_CHARS = Number(getConfigValue('bridge_max_tool_output_chars'));
const MARKER_RESERVE_CHARS = 320;
const MIN_JSON_LENGTH = 512;
const JSON_HEADS = new Set(['{', '[']);

export interface ToolPayloadCapOptions {
  maxToolOutputChars?: number;
}

export interface ToolDefinitionLike {
  function?: { name?: string };
  [key: string]: unknown;
}

export interface BridgeMessageLike {
  role?: string;
  content?: unknown;
  [key: string]: unknown;
}

export interface ToolOutputStats {
  truncated: number;
  reclaimedChars: number;
  maxChars: number;
  htmlCompressed: number;
  reclaimedHtmlChars: number;
  jsonCompacted: number;
  reclaimedJsonChars: number;
}

export function resolveMaxToolOutputChars(options: ToolPayloadCapOptions = {}): number {
  const override = options.maxToolOutputChars;
  if (typeof override === 'number' && Number.isFinite(override) && override > 0) return override;
  const fromEnv = Number(process.env.KONOHA_BRIDGE_MAX_TOOL_OUTPUT_CHARS);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv;
  return DEFAULT_MAX_TOOL_OUTPUT_CHARS;
}

export function dedupeToolDefinitions<T extends ToolDefinitionLike>(tools: T[] | null | undefined): T[] | null | undefined {
  if (!Array.isArray(tools) || tools.length === 0) return tools;
  const seen = new Set<string>();
  const kept: T[] = [];
  for (const tool of tools) {
    const name = tool?.function?.name;
    if (!name || seen.has(name)) continue;
    seen.add(name);
    kept.push(tool);
  }
  return kept;
}

export function compactJsonOutput(text: unknown): { text: unknown; changed: boolean } {
  if (typeof text !== 'string' || text.length < MIN_JSON_LENGTH) return { text, changed: false };
  const trimmed = text.trimStart();
  if (!trimmed || !JSON_HEADS.has(trimmed[0])) return { text, changed: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { text, changed: false };
  }
  if (parsed === null || typeof parsed !== 'object') return { text, changed: false };
  const minified = JSON.stringify(parsed);
  if (minified.length >= text.length) return { text, changed: false };
  return { text: minified, changed: true };
}

export function truncateWithMarker<T>(text: T, maxChars: number): T | string {
  if (typeof text !== 'string') return text;
  if (text.length <= maxChars) return text;
  const budget = Math.max(0, maxChars - MARKER_RESERVE_CHARS);
  if (budget >= 350) {
    const headLen = Math.ceil(budget * 0.40);
    const midLen = Math.floor(budget * 0.25);
    const tailLen = Math.max(0, budget - headLen - midLen);
    const midStart = Math.max(headLen, Math.floor((text.length - midLen) / 2));
    const midNote = `\n[…middle-anchor offset ${midStart}…]\n`;
    const actualMidLen = Math.max(0, midLen - midNote.length);
    const midAnchors = actualMidLen > 0
      ? extractKeyMiddleAnchors(text, actualMidLen, { start: headLen, end: Math.max(headLen, text.length - tailLen) })
      : '';
    const midBody = midAnchors || (actualMidLen > 0 ? text.slice(midStart, midStart + actualMidLen) : '');
    const dropped = Math.max(0, text.length - headLen - midBody.length - tailLen);
    const marker = `\n\n[…konoha bridge truncated ${dropped} characters (${text.length} total) to keep this tool result within ${maxChars} characters (head/middle/tail preserved); request a narrower range for the full content.]\n\n`;
    const assembled = text.slice(0, headLen)
      + (midBody ? midNote + midBody : '')
      + marker
      + (tailLen > 0 ? text.slice(text.length - tailLen) : '');
    if (assembled.length <= maxChars) return assembled;
  }
  const head = Math.ceil(budget * 0.6);
  const tail = budget - head;
  const dropped = text.length - head - tail;
  const marker = `\n\n[…konoha bridge truncated ${dropped} characters (${text.length} total) to keep this tool result within ${maxChars} characters; request a narrower range for the full content.]\n\n`;
  return text.slice(0, head) + marker + (tail > 0 ? text.slice(text.length - tail) : '');
}

function _processToolContent(
  rawContent: string,
  maxChars: number,
  stats: ToolOutputStats
): { content: string; modified: boolean } {
  let content = rawContent;
  const web = compressWebOutput(rawContent);
  if (web.changed && typeof web.text === 'string') {
    content = web.text;
    stats.htmlCompressed += 1;
    stats.reclaimedHtmlChars += rawContent.length - content.length;
  }

  const json = compactJsonOutput(content);
  if (json.changed && typeof json.text === 'string') {
    stats.reclaimedJsonChars += content.length - json.text.length;
    stats.jsonCompacted += 1;
    content = json.text;
  }

  if (content.length <= maxChars) {
    return { content, modified: content !== rawContent };
  }

  const next = String(truncateWithMarker(content, maxChars));
  stats.truncated += 1;
  stats.reclaimedChars += content.length - next.length;
  return { content: next, modified: true };
}

export function capToolOutputs<T extends BridgeMessageLike>(
  messages: T[] | null | undefined,
  options: ToolPayloadCapOptions = {}
): T[] | null | undefined {
  if (!Array.isArray(messages)) return messages;
  const maxChars = resolveMaxToolOutputChars(options);
  const stats: ToolOutputStats = {
    truncated: 0,
    reclaimedChars: 0,
    maxChars,
    htmlCompressed: 0,
    reclaimedHtmlChars: 0,
    jsonCompacted: 0,
    reclaimedJsonChars: 0
  };

  const capped = messages.map((msg) => {
    if (!msg || msg.role !== 'tool' || typeof msg.content !== 'string') return msg;
    const processed = _processToolContent(msg.content, maxChars, stats);
    return processed.modified ? { ...msg, content: processed.content } : msg;
  });

  if (stats.truncated === 0 && stats.htmlCompressed === 0 && stats.jsonCompacted === 0) return messages;
  Object.defineProperty(capped, '_toolOutputStats', { value: stats, enumerable: false });
  return capped;
}

export function measurePayload(payload: {
  tools?: unknown;
  messages?: unknown;
  system?: unknown;
} | null | undefined): { toolsBytes: number; messagesBytes: number; systemBytes: number; estimatedTokens: number } {
  if (!payload || typeof payload !== 'object') {
    return { toolsBytes: 0, messagesBytes: 0, systemBytes: 0, estimatedTokens: 0 };
  }
  const bytes = (v: unknown): number => (v === undefined || v === null ? 0 : JSON.stringify(v).length);
  const toolsBytes = bytes(payload.tools);
  const messagesBytes = bytes(payload.messages);
  const systemBytes = bytes(payload.system);
  const total = toolsBytes + messagesBytes + systemBytes;
  return { toolsBytes, messagesBytes, systemBytes, estimatedTokens: Math.ceil(total / 3.5) };
}
