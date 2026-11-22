const { detectDocsAi } = require('../workflow/kage-reviewer/docs_ai_detector') as {
  detectDocsAi: (target: string) => unknown;
};
const { logToolCall } = require('./skills') as {
  logToolCall: (tool: string, input: string, output: string, agent: string | null) => void;
};

export function runDocsAiDetectorSync(target: unknown, agentName: string | null = null): string {
  if (!target || typeof target !== 'string' || !target.trim()) {
    return JSON.stringify({ error: 'Missing required argument: file_path (document file path)' });
  }
  const result = detectDocsAi(target.trim());
  const res = JSON.stringify(result);
  logToolCall('docs_ai_detector', String(target || '').trim(), res, agentName);
  return res;
}

/** Unified MCP tool interface contract (sync implementation reused for async dispatch). */
export const runDocsAiDetector = runDocsAiDetectorSync;
