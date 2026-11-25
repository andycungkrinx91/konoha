'use strict';

/**
 * Optional access to the aislop config resolver.
 *
 * `aislop_config` decides where a client's aislop config lives. It is useful, but it is not
 * required to serve a tool call: a deployed tree that predates it once threw MODULE_NOT_FOUND
 * at load time and took the whole MCP server down with it — every advertised tool lost to one missing
 * helper, in two places (`anti_slop.js` and `pi_manager.js`). Both now go through this module,
 * so one install gap degrades the aislop integration instead of the server.
 *
 * Only MODULE_NOT_FOUND is swallowed. A genuine fault inside the resolver still surfaces,
 * because hiding that would turn a real bug into a mystery.
 */

import type { ResolvedAislopConfig } from './aislop_config';

type AislopConfigMod = typeof import('./aislop_config');

export interface MissingAislopConfigFallback {
  client: string | null;
  source: 'missing-aislop-config-module';
  configPath: null;
  ignorePath: null;
  configDir: null;
  config?: ResolvedAislopConfig['config'];
  disabledRules?: string[];
}

export type OptionalAislopConfig = ResolvedAislopConfig | MissingAislopConfigFallback;

let loaded: AislopConfigMod | null | undefined;
let loadError: unknown = null;

function loadResolver(): AislopConfigMod | null {
  if (loaded !== undefined) return loaded;
  try {
    loaded = require('./aislop_config') as AislopConfigMod;
  } catch (err) {
    const nodeErr = err as { code?: string } | null;
    if (!nodeErr || nodeErr.code !== 'MODULE_NOT_FOUND') throw err;
    loadError = err;
    loaded = null;
    process.stderr.write('[konoha] aislop_config unavailable, using aislop defaults\n');
  }
  return loaded;
}

/** True when the real resolver is present. */
export function isAislopConfigAvailable(): boolean {
  return loadResolver() !== null;
}

/** The resolver's error when it is missing, so a caller can report the cause. */
export function getAislopConfigLoadError(): unknown {
  loadResolver();
  return loadError;
}

/**
 * Resolve a client's aislop config, or an honest stand-in describing why nothing was resolved.
 */
export function resolveClientAislopConfig(
  options: { client?: string | null; home?: string | null; konohaHome?: string | null; configPath?: string | null; ignorePath?: string | null } = {}
): OptionalAislopConfig {
  const resolver = loadResolver();
  if (!resolver) {
    return {
      client: options.client || null,
      source: 'missing-aislop-config-module',
      configPath: null,
      ignorePath: null,
      configDir: null
    };
  }
  return resolver.resolveClientAislopConfig(options);
}

/**
 * Environment for an aislop child process. Without the resolver no paths are pinned, so aislop
 * falls back to its own discovery rather than inheriting a half-configured environment.
 */
export function buildClientAislopEnv(
  client: string,
  options: Parameters<AislopConfigMod['buildClientAislopEnv']>[1] = {}
): Record<string, string> {
  const resolver = loadResolver();
  if (!resolver) return {};
  return resolver.buildClientAislopEnv(client, options) as Record<string, string>;
}

/** Write a client's aislop config. A no-op when the resolver is absent. */
export function ensureClientAislopConfig(
  client: string,
  options: Parameters<AislopConfigMod['ensureClientAislopConfig']>[1] = {}
): ReturnType<AislopConfigMod['ensureClientAislopConfig']> | { ok: false; skipped: true; reason: string } {
  const resolver = loadResolver();
  if (!resolver) return { ok: false, skipped: true, reason: 'missing-aislop-config-module' };
  return resolver.ensureClientAislopConfig(client, options);
}
