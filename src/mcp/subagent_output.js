'use strict';

/**
 * src/mcp/subagent_output.js — bounded child-output capture and JSONL parsing.
 *
 * A harness that streams events writes JSON lines; a harness that fails writes prose.
 * Both have to be readable without letting either exhaust memory, so the byte bound
 * and the parser live together here.
 */

const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

function appendBounded(chunks, chunk, state) {
  if (state.bytes >= MAX_OUTPUT_BYTES) return;
  const remaining = MAX_OUTPUT_BYTES - state.bytes;
  const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
  chunks.push(slice);
  state.bytes += slice.length;
}

function parseJsonlOutput(raw) {
  const text = String(raw || '').trim();
  if (!text) return { events: [], last: {} };
  const events = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === 'object') events.push(obj);
    } catch (_) { /* skip non-JSON diagnostic lines */ }
  }
  if (events.length === 0) {
    try {
      const whole = JSON.parse(text);
      if (whole && typeof whole === 'object') return { events: [whole], last: whole };
    } catch (_) { /* non-JSON output */ }
    return { events: [], last: {} };
  }
  const merged = Object.assign({}, ...events.filter((e) => !Array.isArray(e)));
  return { events, last: merged };
}


module.exports = { MAX_OUTPUT_BYTES, appendBounded, parseJsonlOutput };
