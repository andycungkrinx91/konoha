/**
 * src/mcp/subagent_output.ts — bounded child-output capture and JSONL parsing.
 *
 * A harness that streams events writes JSON lines; a harness that fails writes prose.
 * Both have to be readable without letting either exhaust memory, so the byte bound
 * and the parser live together here.
 */

const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

export interface BoundedByteState {
  bytes: number;
}

export interface ParsedJsonlResult {
  events: Record<string, unknown>[];
  last: Record<string, unknown>;
}

function appendBounded(chunks: Buffer[], chunk: Buffer, state: BoundedByteState): void {
  if (state.bytes >= MAX_OUTPUT_BYTES) return;
  const remaining = MAX_OUTPUT_BYTES - state.bytes;
  const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
  chunks.push(slice);
  state.bytes += slice.length;
}

function parseJsonlOutput(raw: unknown): ParsedJsonlResult {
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
  if (events.length === 0) {
    try {
      const whole = JSON.parse(text) as unknown;
      if (whole && typeof whole === 'object') {
        const record = whole as Record<string, unknown>;
        return { events: [record], last: record };
      }
    } catch { /* non-JSON output */ }
    return { events: [], last: {} };
  }
  const merged = Object.assign({}, ...events.filter((e) => !Array.isArray(e))) as Record<string, unknown>;
  return { events, last: merged };
}

export { MAX_OUTPUT_BYTES, appendBounded, parseJsonlOutput };
