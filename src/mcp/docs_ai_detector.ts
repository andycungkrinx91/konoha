'use strict';

import docsAiDetector = require('../workflow/kage-reviewer/docs_ai_detector');
import skills = require('./skills');

function runDocsAiDetectorSync(target: unknown, agentName: string | null = null): string {
  if (!target || typeof target !== 'string' || !target.trim()) {
    return JSON.stringify({ error: 'Missing required argument: file_path (document file path)' });
  }
  const result = docsAiDetector.detectDocsAi(target.trim());
  const res = JSON.stringify(result);
  skills.logToolCall('docs_ai_detector', String(target || '').trim(), res, agentName);
  return res;
}

// Unified MCP tool interface contract (sync implementation reused for async dispatch)
const runDocsAiDetector = runDocsAiDetectorSync;

export = {
  runDocsAiDetector,
  runDocsAiDetectorSync
};
