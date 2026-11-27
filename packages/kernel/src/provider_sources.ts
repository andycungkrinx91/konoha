/**
 * Credential-free discovery of OpenAI-compatible provider sources.
 *
 * These probes are unauthenticated GETs to /v1/models on loopback only. They
 * never read, send or return API keys, so a discovered source can be listed as
 * a bridge candidate without leaking anything into client-facing responses.
 */

import * as http from 'node:http';
import { getConfigValue } from './config_access.js';

export interface DiscoveredModelEntry {
  id: string;
  owned_by: string | null;
}

export interface ParsedModelsPayload {
  ok: boolean;
  statusCode?: number;
  error?: string;
  data: DiscoveredModelEntry[];
}

export interface ProbeEndpointOptions {
  timeoutMs?: number;
}

/** Probe ceiling for OpenAI-compatible endpoints; overridable from ~/.konoha/config.json. */
export const PROBE_TIMEOUT_MS = Number(getConfigValue('probe_timeout_ms'));
const LOOPBACK_HOSTS = new Set<string>(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isLoopbackHost(host: unknown): boolean {
  return LOOPBACK_HOSTS.has(String(host || '').toLowerCase());
}

export function parseModelsPayload(body: string, statusCode: number | undefined): ParsedModelsPayload {
  if (!Number.isInteger(statusCode) || (statusCode as number) < 200 || (statusCode as number) >= 300) {
    return { ok: false, statusCode, data: [] };
  }
  try {
    const parsed = JSON.parse(body) as { data?: unknown; models?: unknown } | null;
    const list = Array.isArray(parsed?.data) ? parsed.data : (Array.isArray(parsed?.models) ? parsed.models : null);
    if (!list) return { ok: false, statusCode, data: [] };
    const data = list
      .filter((item): item is { id: string; owned_by?: unknown } => Boolean(item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string' && ((item as { id: string }).id.length > 0)))
      .map((item) => ({ id: item.id, owned_by: typeof item.owned_by === 'string' && item.owned_by ? item.owned_by : null }));
    return { ok: true, statusCode, data };
  } catch {
    return { ok: false, statusCode, error: 'invalid_json', data: [] };
  }
}

/**
 * Probe a loopback OpenAI-compatible endpoint for its served models.
 * Non-loopback hosts are refused so discovery can never be pointed at an
 * arbitrary remote service.
 */
function collectModelsResponse(res: http.IncomingMessage, finish: (value: ParsedModelsPayload) => void): void {
  let body = '';
  res.setEncoding('utf8');
  res.on('data', (chunk: string) => { body += chunk; });
  res.on('end', () => finish(parseModelsPayload(body, res.statusCode)));
}

export function probeOpenAiCompatibleEndpoint(
  port: number,
  host: string = '127.0.0.1',
  options: ProbeEndpointOptions = {}
): Promise<ParsedModelsPayload> {
  if (!isLoopbackHost(host)) {
    return Promise.resolve({ ok: false, error: 'non_loopback_host', data: [] });
  }
  const timeoutMs = options.timeoutMs || PROBE_TIMEOUT_MS;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: ParsedModelsPayload): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    let req: http.ClientRequest;
    try {
      req = http.get(`http://${host}:${port}/v1/models`, { timeout: timeoutMs }, (res) => collectModelsResponse(res, finish));
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      finish({ ok: false, error: code || 'request_failed', data: [] });
      return;
    }

    req.on('error', (err) => {
      const code = (err as { code?: string } | null)?.code;
      finish({ ok: false, error: code || 'connection_failed', data: [] });
    });
    req.on('timeout', () => {
      req.destroy();
      finish({ ok: false, error: 'timeout', data: [] });
    });
  });
}

const CREDENTIAL_KEYS = /^(?:api_?key|authorization|auth_?token|access_?token|bearer|password|secret)$/i;

/**
 * Deep-scan a client-facing payload for anything credential-shaped.
 * Bridge API keys live only in the encrypted SQLite store, so any hit here is
 * a leak. Returns the offending property paths (empty when clean).
 */
export function findCredentialLeaks(payload: unknown, trail: string[] = []): string[] {
  const hits: string[] = [];
  if (payload === null || payload === undefined) return hits;
  if (Array.isArray(payload)) {
    payload.forEach((item, i) => hits.push(...findCredentialLeaks(item, [...trail, String(i)])));
    return hits;
  }
  if (typeof payload !== 'object') return hits;
  for (const [key, value] of Object.entries(payload)) {
    const propPath = [...trail, key].join('.');
    if (CREDENTIAL_KEYS.test(key)) {
      hits.push(propPath);
      continue;
    }
    hits.push(...findCredentialLeaks(value, [...trail, key]));
  }
  return hits;
}
