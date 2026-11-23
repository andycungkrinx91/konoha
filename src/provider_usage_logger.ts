/**
 * src/provider_usage_logger.ts — persist provider-reported token usage.
 *
 * `tool_calls` measures how much a Konoha tool saved in bytes; it is not a
 * record of what an LLM provider billed. Gateway traffic (`/v1/messages` ->
 * bridge `/v1/chat/completions`) never produced a tool row at all, so
 * `tool_calls.input_tokens` was NULL for every real runtime write and the
 * budget report could only ever print estimates.
 *
 * This writer fills that hole without touching tool-call accounting:
 * `queryStats`/`getSavingsReport` count every `tool_calls` row as a call, so a
 * pseudo-row per gateway request would have inflated savings and per-client
 * attribution. Rows land in `provider_usage` instead, which no savings query
 * reads.
 *
 * Only a provider payload is ever written. When the provider reported nothing,
 * nothing is inserted — there is no byte-derived fallback, because a fabricated
 * count is worse than a missing one.
 */

import { normalizeUsage, TokenUsage } from './token_usage';

interface DbConnection {
  prepare: (sql: string) => { run: (...params: unknown[]) => unknown };
  close: () => void;
}

interface DbModule {
  getDb: (dbPath?: string) => DbConnection;
}

export interface ProviderUsageEvent {
  source?: string | null;
  usage?: unknown;
  provider?: string | null;
  model?: string | null;
  client?: string | null;
  bridgeName?: string | null;
  stream?: boolean;
}

export interface RecordProviderUsageResult {
  recorded: boolean;
  reason?: string;
}

function _loadDbModule(): DbModule {
  for (const candidate of ['./db', '../src/db']) {
    try {
      return require(candidate) as DbModule;
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      const msg = (err as { message?: string } | null)?.message || '';
      if (code !== 'MODULE_NOT_FOUND' || !msg.includes(candidate)) throw err;
    }
  }
  throw new Error('src/db module is unreachable');
}

const { getDb } = _loadDbModule();

/**
 * The `source` column enumerates writers, per the approved plan:
 * `gateway` — one bridged provider response. Two writers produce it:
 *   `handleAnthropicMessages` (`src/bridge/gateway_adapters.js`) and the
 *   per-bridge `/v1/messages` handler (`src/bridge/handlers/anthropic.js`).
 *   Both answer the same request shape against the same upstream population, so
 *   they share the value; `bridge_name` distinguishes the two.
 * `tool_call` — reserved for mirroring provider usage attached to a
 *   `tool_calls` row. Nothing writes it today.
 */
export const PROVIDER_USAGE_SOURCES = Object.freeze({ GATEWAY: 'gateway', TOOL_CALL: 'tool_call' });

function closeQuietly(conn: DbConnection | null): void {
  if (!conn) return;
  try {
    conn.close();
  } catch { /* ignore close error */ }
}

function _boundedOptionalText(value: unknown, maxLen: number): string | null {
  if (!value) return null;
  return typeof value === 'string' ? value.slice(0, maxLen) : String(value).slice(0, maxLen);
}

function insertRow(conn: DbConnection, event: ProviderUsageEvent, measured: TokenUsage): void {
  conn.prepare(`
    INSERT INTO provider_usage
    (source, provider, model, client, bridge_name, stream,
     input_tokens, output_tokens, cached_tokens, total_tokens)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    _boundedOptionalText(event.source, 40) || PROVIDER_USAGE_SOURCES.GATEWAY,
    _boundedOptionalText(event.provider, 100),
    _boundedOptionalText(event.model, 200),
    _boundedOptionalText(event.client, 100),
    _boundedOptionalText(event.bridgeName, 100),
    event.stream ? 1 : 0,
    measured.input_tokens,
    measured.output_tokens,
    measured.cache_read_input_tokens,
    measured.total_tokens
  );
}

export function recordProviderUsage(
  event: ProviderUsageEvent = {},
  dbPath: string | null = null
): RecordProviderUsageResult {
  const measured = normalizeUsage(event.usage);
  if (!measured.available) return { recorded: false, reason: measured.reason };

  let conn: DbConnection | null = null;
  try {
    conn = getDb(dbPath || undefined);
    insertRow(conn, event, measured);
    return { recorded: true };
  } catch {
    // Telemetry must never break a response that is already being written.
    return { recorded: false, reason: 'write_failed' };
  } finally {
    closeQuietly(conn);
  }
}
