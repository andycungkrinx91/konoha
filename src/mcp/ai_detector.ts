'use strict';

import { detectWebsiteAi, detectWebsiteAiAsync } from '../workflow/jonin-builder/ai_detector';
import { logToolCall } from './skills';

// Sync variant for directory targets (MCP sync dispatch path); URL targets return null -> use the async path or a subprocess.
function runWebsiteAiDetectorSync(target: unknown, agentName: string | null = null): string | null {
  if (/^https?:\/\//i.test(String(target || '').trim())) return null;
  const result = detectWebsiteAi(target);
  const serialized = JSON.stringify(result);
  logToolCall('website_ai_detector', String(target || '').trim(), serialized, agentName);
  return serialized;
}

async function runWebsiteAiDetector(target: unknown, agentName: string | null = null): Promise<string> {
  if (!target || typeof target !== 'string' || !target.trim()) {
    return JSON.stringify({ error: 'Missing required argument: target (site directory path or http(s) URL)' });
  }
  const trimmed = target.trim();
  const result = /^https?:\/\//i.test(trimmed)
    ? await detectWebsiteAiAsync(trimmed)
    : detectWebsiteAi(trimmed);
  const serialized = JSON.stringify(result);
  logToolCall('website_ai_detector', trimmed, serialized, agentName);
  return serialized;
}

export = {
  runWebsiteAiDetector,
  runWebsiteAiDetectorSync
};
