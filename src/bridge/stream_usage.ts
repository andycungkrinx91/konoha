/**
 * Gate for sending `stream_options.include_usage` to upstream bridges.
 *
 * `stream_options` belongs to the OpenAI Chat Completions contract; strict
 * servers reject unknown fields, so only explicitly allowlisted providers
 * (or bridges with `supportsStreamUsage` overridden) receive it.
 */

import { getConfigValue } from '../config_access';

export interface BridgeStreamConfig {
  provider?: unknown;
  supportsStreamUsage?: unknown;
}

export const DEFAULT_STREAM_USAGE_PROVIDERS: readonly string[] = ['openai', 'openai-compatible', '9router'];

function parseAllowlist(raw: unknown): Set<string> {
  const source: unknown[] = Array.isArray(raw)
    ? raw
    : String(raw === undefined || raw === null ? '' : raw).split(',');
  return new Set(
    source
      .map((value) => String(value ?? '').trim().toLowerCase())
      .filter(Boolean)
  );
}

export function providerAllowlist(rawConfig?: string | string[] | null): Set<string> {
  const configured = rawConfig === undefined ? getConfigValue('bridge_stream_usage_providers') : rawConfig;
  const parsed = parseAllowlist(configured);
  return parsed.size > 0 ? parsed : parseAllowlist(DEFAULT_STREAM_USAGE_PROVIDERS);
}

export function supportsStreamUsage(
  bridgeConfig: BridgeStreamConfig | null | undefined,
  rawConfig?: string | string[] | null
): boolean {
  if (!bridgeConfig) return false;
  if (typeof bridgeConfig.supportsStreamUsage === 'boolean') return bridgeConfig.supportsStreamUsage;
  const provider = typeof bridgeConfig.provider === 'string' ? bridgeConfig.provider.trim().toLowerCase() : '';
  if (!provider) return false;
  return providerAllowlist(rawConfig).has(provider);
}
