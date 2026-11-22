import { randomUUID } from 'crypto';

export function extractAnthropicText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  return '';
}

export interface OpenAiMessage {
  role: string;
  content: unknown;
  tool_calls?: unknown[];
  /** Present on tool-result messages only. */
  tool_call_id?: unknown;
  name?: unknown;
}

export function anthropicMessagesToOpenAi(system: unknown, messages: unknown[]): OpenAiMessage[] {
  const result: OpenAiMessage[] = [];

  if (system) {
    result.push({ role: 'system', content: typeof system === 'string' ? system : extractAnthropicText(system) });
  }

  for (const raw of messages) {
    const msg = raw as Record<string, unknown>;
    const role = msg.role as string;
    const content = msg.content;

    if (typeof content === 'string') {
      result.push({ role, content });
      continue;
    }

    if (!Array.isArray(content)) {
      result.push({ role, content: '' });
      continue;
    }

    const textParts = [];
    const toolCalls = [];
    const toolResults = [];

    for (const rawBlock of content) {
      const block = rawBlock as Record<string, unknown>;
      if (block.type === 'text') {
        textParts.push({ type: 'text', text: block.text || '' });
      } else if (block.type === 'image' && block.source) {
        const source = block.source as Record<string, unknown>;
        textParts.push({
          type: 'image_url',
          image_url: { url: `data:${source.media_type || 'image/png'};base64,${source.data}` },
        });
      } else if (block.type === 'tool_use') {
        toolCalls.push({
          id: block.id || `call_${randomUUID()}`,
          type: 'function',
          function: {
            name: block.name,
            arguments: typeof block.input === 'string' ? block.input : JSON.stringify(block.input || {}),
          },
        });
      } else if (block.type === 'tool_result') {
        const resultContent = Array.isArray(block.content)
          ? block.content
              .map((c) => ((c as Record<string, unknown>).type === 'text' ? (c as Record<string, unknown>).text : ''))
              .filter(Boolean)
              .join('\n')
          : block.content || '';
        toolResults.push({
          role: 'tool',
          tool_call_id: block.tool_use_id || '',
          name: block.tool_use_id || 'tool',
          content: resultContent,
        });
      }
    }

    if (toolResults.length > 0) {
      if (textParts.length > 0) {
        result.push({ role: 'user', content: textParts });
      }
      result.push(...toolResults);
    } else if (toolCalls.length > 0) {
      result.push({ role: 'assistant', content: textParts, tool_calls: toolCalls });
    } else {
      result.push({ role, content: textParts });
    }
  }

  return result;
}

export function anthropicToolsToOpenAi(tools: unknown): unknown[] | null {
  if (!Array.isArray(tools) || tools.length === 0) return null;
  return tools.map((rawTool) => {
    const t = rawTool as Record<string, unknown>;
    return {
      type: 'function',
      function: {
        name: t.name,
        description: t.description || '',
        parameters: t.input_schema || { type: 'object', properties: {} },
      },
    };
  });
}

export function buildAnthropicMessage(id: string, model: string, usage: unknown): Record<string, unknown> {
  return {
    id: `msg_${id}`,
    type: 'message',
    role: 'assistant',
    model,
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage,
  };
}
