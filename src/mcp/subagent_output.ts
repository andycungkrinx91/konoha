/**
 * src/mcp/subagent_output.ts — bounded child-output capture, JSONL parsing,
 * and fail-closed credential sanitization for subagent result payloads.
 */

import {
  getLeakFingerprintKey,
  sanitizeToolResultFailClosed
} from '@konoha/kernel';

const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

export interface BoundedByteState {
  bytes: number;
}

export interface ParsedJsonlResult {
  events: Record<string, unknown>[];
  last: Record<string, unknown>;
}

export interface SubagentSanitizeOptions {
  toolName?: string;
  sessionId?: string | null;
  enabled?: boolean;
  sanitizerImpl?: import('@konoha/primitives').FailClosedSanitizeOptions['sanitizerImpl'];
}

function appendBounded(chunks: Buffer[], chunk: Buffer, state: BoundedByteState): void {
  if (state.bytes >= MAX_OUTPUT_BYTES) return;
  const remaining = MAX_OUTPUT_BYTES - state.bytes;
  const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
  chunks.push(slice);
  state.bytes += slice.length;
}

function sanitizeSubagentPayload(
  payload: Record<string, unknown>,
  opts: SubagentSanitizeOptions = {}
): Record<string, unknown> {
  const enabled = opts.enabled !== undefined
    ? opts.enabled
    : process.env.KONOHA_RESULT_SANITIZER_DISABLED !== '1';
  const res = sanitizeToolResultFailClosed(payload, {
    toolName: opts.toolName || 'subagent',
    sessionId: opts.sessionId || undefined,
    fingerprintKey: getLeakFingerprintKey(),
    enabled,
    replaceOnLeak: false,
    ...(opts.sanitizerImpl ? { sanitizerImpl: opts.sanitizerImpl } : {})
  });

  if (res.failClosed) {
    return {
      ok: false,
      status: 'error',
      spawn_state: 'failed',
      fail_closed: true,
      error_code: 'SANITIZER_FAIL_CLOSED',
      error: 'Subagent output withheld fail-closed because result sanitization failed.',
      incident: res.value,
      raw_stdout: '',
      raw_stderr: '',
      stdout: '',
      stderr: '',
      jsonl_events: []
    };
  }

  const sanitizedObj = res.value as Record<string, unknown>;
  if (res.leakDetected) {
    return {
      ...sanitizedObj,
      leak_detected: true,
      redaction_findings: res.findings
    };
  }
  return sanitizedObj;
}

function parseJsonlOutput(raw: unknown, opts: SubagentSanitizeOptions = {}): ParsedJsonlResult {
  const text = String(raw || '').trim();
  if (!text) return { events: [], last: {} };
  const events: Record<string, unknown>[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as unknown;
      if (obj && typeof obj === 'object') events.push(obj as Record<string, unknown>);
    } catch { /* skip non-JSON diagnostic lines */ }
  }

  let parsedResult: ParsedJsonlResult;
  if (events.length === 0) {
    try {
      const whole = JSON.parse(text) as unknown;
      if (whole && typeof whole === 'object') {
        const record = whole as Record<string, unknown>;
        parsedResult = { events: [record], last: record };
      } else {
        return { events: [], last: {} };
      }
    } catch {
      return { events: [], last: {} };
    }
  } else {
    const merged = Object.assign({}, ...events.filter((e) => !Array.isArray(e))) as Record<string, unknown>;
    parsedResult = { events, last: merged };
  }

  const enabled = opts.enabled !== undefined
    ? opts.enabled
    : process.env.KONOHA_RESULT_SANITIZER_DISABLED !== '1';
  const sanitized = sanitizeToolResultFailClosed(parsedResult, {
    toolName: opts.toolName || 'subagent_jsonl',
    sessionId: opts.sessionId || undefined,
    fingerprintKey: getLeakFingerprintKey(),
    enabled,
    replaceOnLeak: false,
    ...(opts.sanitizerImpl ? { sanitizerImpl: opts.sanitizerImpl } : {})
  });

  if (sanitized.failClosed) {
    return {
      events: [],
      last: {
        ok: false,
        status: 'error',
        fail_closed: true,
        error_code: 'SANITIZER_FAIL_CLOSED',
        incident: sanitized.value
      }
    };
  }
  return sanitized.value as ParsedJsonlResult;
}

export { MAX_OUTPUT_BYTES, appendBounded, parseJsonlOutput, sanitizeSubagentPayload };
