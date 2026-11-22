'use strict';

const { randomUUID } = require('crypto');

function extractAnthropicText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  return '';
}

function anthropicMessagesToOpenAi(system, messages) {
  const result = [];

  if (system) {
    result.push({ role: 'system', content: typeof system === 'string' ? system : extractAnthropicText(system) });
  }

  for (const msg of messages) {
    const role = msg.role;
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

    for (const block of content) {
      if (block.type === 'text') {
        textParts.push({ type: 'text', text: block.text || '' });
      } else if (block.type === 'image' && block.source) {
        textParts.push({
          type: 'image_url',
          image_url: { url: `data:${block.source.media_type || 'image/png'};base64,${block.source.data}` },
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
              .map((c) => (c.type === 'text' ? c.text : ''))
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

function anthropicToolsToOpenAi(tools) {
  if (!tools || tools.length === 0) return null;
  return tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description || '',
      parameters: t.input_schema || { type: 'object', properties: {} },
    },
  }));
}

function buildAnthropicMessage(id, model, usage) {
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

module.exports = {
  extractAnthropicText,
  anthropicMessagesToOpenAi,
  anthropicToolsToOpenAi,
  buildAnthropicMessage,
};
