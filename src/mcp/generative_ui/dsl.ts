'use strict';

/**
 * Konoha Generative UI DSL (`kui-1`) incremental chunk parser & prompt builder.
 * Validates each completed NDJSON frame through Zod + XSS/URL guards before emission.
 */

import {
  KUI_COMPONENT_TYPES,
  KUI_FORMAT_VERSION,
  validateKuiFrame,
  type KuiComponentNode,
  type KuiDoneFrame,
  type KuiMetaFrame,
  type KuiValidationError
} from './schema';
import { KUI_ICON_NAMES } from './tokens';

export const KUI_STREAM_MIME = 'application/x-konoha-ui+ndjson';

export type KuiDecodeEvent =
  | { kind: 'meta'; frame: KuiMetaFrame; line: number }
  | { kind: 'component'; node: KuiComponentNode; line: number }
  | { kind: 'done'; frame: KuiDoneFrame; line: number }
  | { kind: 'rejected'; error: KuiValidationError; rawLine: string; line: number };

const FENCE_LINE_RE = /^```(?:kui|ndjson|jsonl|json)?\s*$/i;

export class KuiStreamDecoder {
  private buffer = '';
  private lineNo = 0;

  private processLine(rawLine: string): KuiDecodeEvent | null {
    this.lineNo += 1;
    const trimmed = rawLine.trim();
    if (!trimmed || FENCE_LINE_RE.test(trimmed)) return null;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        kind: 'rejected',
        rawLine: trimmed,
        line: this.lineNo,
        error: {
          ok: false,
          code: 'MALFORMED_CHUNK',
          message: `Invalid JSON line: ${msg}`,
          line: this.lineNo,
          issues: [{ path: '(line)', message: msg, code: 'invalid_json' }]
        }
      };
    }

    const result = validateKuiFrame(parsed, this.lineNo);
    if (!result.ok) {
      return { kind: 'rejected', error: result, rawLine: trimmed, line: this.lineNo };
    }
    if (result.frame.type === 'meta') {
      return { kind: 'meta', frame: result.frame, line: this.lineNo };
    }
    if (result.frame.type === 'done') {
      return { kind: 'done', frame: result.frame, line: this.lineNo };
    }
    return { kind: 'component', node: result.frame, line: this.lineNo };
  }

  pushChunk(chunk: string): KuiDecodeEvent[] {
    if (!chunk) return [];
    this.buffer += chunk.replace(/\r\n/g, '\n');
    const events: KuiDecodeEvent[] = [];
    for (;;) {
      const nl = this.buffer.indexOf('\n');
      if (nl === -1) break;
      const line = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      const ev = this.processLine(line);
      if (ev) events.push(ev);
    }
    return events;
  }

  flush(): KuiDecodeEvent[] {
    if (!this.buffer.trim()) {
      this.buffer = '';
      return [];
    }
    const tail = this.buffer;
    this.buffer = '';
    const ev = this.processLine(tail);
    return ev ? [ev] : [];
  }
}

export function decodeKuiLines(rawText: string): KuiDecodeEvent[] {
  const decoder = new KuiStreamDecoder();
  return [...decoder.pushChunk(rawText), ...decoder.flush()];
}

export function buildGenerativeUiSystemPrompt(options: { seed?: string; theme?: 'dark' | 'light' } = {}): string {
  const theme = options.theme === 'light' ? 'light' : 'dark';
  const seed = String(options.seed || 'konoha-runtime-ui').slice(0, 64);
  return [
    `Emit ONLY compact kui-${KUI_FORMAT_VERSION} NDJSON frames (one JSON object per line, zero markdown prose).`,
    `First line may be {"v":1,"type":"meta","seed":"${seed}","theme":"${theme}"}.`,
    `Component line shape: {"v":1,"id":"<alphaId>","parent":"<optionalSectionId>","type":"<type>","props":{...}}.`,
    `Allowed component types: ${KUI_COMPONENT_TYPES.join(', ')}.`,
    `Allowed Phosphor icons: ${KUI_ICON_NAMES.join(', ')}.`,
    `Security rules: plain text only (never HTML tags or event handlers); links allow only https:, http:, mailto:, /path, #anchor; images allow only https:, http:, /path (never javascript: or data:).`,
    `Finish with {"v":1,"type":"done"}.`
  ].join('\n');
}
