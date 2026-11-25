/**
 * src/token_usage.js — provider-reported token usage, recorded or explicitly absent.
 *
 * The budget report and the savings logger both used to present byte-derived
 * estimates as if a provider had measured them. Keeping the two apart is the
 * point of this module: `normalizeUsage` returns `available: false` with a
 * reason when a provider said nothing, so no caller can print a fabricated
 * number where a measurement belongs.
 */

/**
 * Extract cached-token usage from a provider response when present.
 * Returns null when the provider reported nothing, so callers can record
 * an explicit unknown rather than a fabricated zero.
 */
export function extractCachedTokens(usage: unknown): number | null {
  if (!usage || typeof usage !== 'object') return null;
  const record = usage as Record<string, unknown>;
  const details = record.prompt_tokens_details as Record<string, unknown> | undefined;
  const candidates = [
    record.cache_read_input_tokens,
    record.cached_tokens,
    details?.cached_tokens,
    record.prompt_cache_hit_tokens,
    record.cachedContentTokenCount
  ];
  for (const value of candidates) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  }
  return null;
}

/** Provider field spellings that carry a real prompt/completion count. */
const INPUT_KEYS = ['prompt_tokens', 'input_tokens', 'promptTokenCount'];
const OUTPUT_KEYS = ['completion_tokens', 'output_tokens', 'candidatesTokenCount'];

function firstFinite(source: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  }
  return null;
}

/**
 * Normalize a provider usage object onto the fields every consumer reads.
 *
 * @param {object|null} usage raw provider usage
 * @returns {{available: boolean, reason?: string, input_tokens: number|null,
 *   output_tokens: number|null, total_tokens: number|null, cache_read_input_tokens: number|null}}
 *   `available` is false whenever no provider count was present. The token
 *   fields are then null, never 0: "not measured" is not "measured zero".
 */
export interface TokenUsage {
  available: boolean;
  reason?: string;
  method?: string;
  input_tokens: number | null;
  output_tokens: number | null;
  total_tokens: number | null;
  cache_read_input_tokens: number | null;
}

export function normalizeUsage(usage: unknown): TokenUsage {
  const absent: TokenUsage = { available: false, reason: 'no provider usage recorded', input_tokens: null, output_tokens: null, total_tokens: null, cache_read_input_tokens: null };
  if (!usage || typeof usage !== 'object') return absent;
  const record = usage as Record<string, unknown>;

  const input = firstFinite(record, INPUT_KEYS);
  const output = firstFinite(record, OUTPUT_KEYS);
  const total = firstFinite(record, ['total_tokens', 'totalTokenCount'])
    ?? (input !== null && output !== null ? input + output : null);
  const cached = extractCachedTokens(record);

  if (input === null && output === null) return absent;
  return {
    available: true,
    method: 'provider_reported',
    input_tokens: input,
    output_tokens: output,
    total_tokens: total,
    cache_read_input_tokens: cached
  };
}
