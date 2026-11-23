'use strict';

/**
 * Optional access to the aislop config resolver.
 *
 * `aislop_config` decides where a client's aislop config lives. It is useful, but it is not
 * required to serve a tool call: a deployed tree that predates it once threw MODULE_NOT_FOUND
 * at load time and took the whole MCP server down with it — 57 tools lost to one missing
 * helper, in two places (`anti_slop.js` and `pi_manager.js`). Both now go through this module,
 * so one install gap degrades the aislop integration instead of the server.
 *
 * When the resolver is absent:
 *   - a scan runs on aislop's own defaults, and `configSource.source` says
 *     `missing-aislop-config-module` so the degradation is visible, not silent;
 *   - a client's aislop MCP entry still deploys, just without a pinned config path.
 *
 * Only MODULE_NOT_FOUND is swallowed. A genuine fault inside the resolver still surfaces,
 * because hiding that would turn a real bug into a mystery.
 */

let loaded;
let loadError = null;

function loadResolver() {
  if (loaded !== undefined) return loaded;
  try {
    loaded = require('./aislop_config');
  } catch (err) {
    if (!err || err.code !== 'MODULE_NOT_FOUND') throw err;
    loadError = err;
    loaded = null;
    process.stderr.write('[konoha] aislop_config unavailable, using aislop defaults\n');
  }
  return loaded;
}

/** True when the real resolver is present. */
function isAislopConfigAvailable() {
  return loadResolver() !== null;
}

/** The resolver's error when it is missing, so a caller can report the cause. */
function getAislopConfigLoadError() {
  loadResolver();
  return loadError;
}

/**
 * Resolve a client's aislop config, or an honest stand-in describing why nothing was resolved.
 */
function resolveClientAislopConfig(options = {}) {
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
function buildClientAislopEnv(client, options = {}) {
  const resolver = loadResolver();
  if (!resolver) return {};
  return resolver.buildClientAislopEnv(client, options);
}

/** Write a client's aislop config. A no-op when the resolver is absent. */
function ensureClientAislopConfig(client, options = {}) {
  const resolver = loadResolver();
  if (!resolver) return { ok: false, skipped: true, reason: 'missing-aislop-config-module' };
  return resolver.ensureClientAislopConfig(client, options);
}

module.exports = {
  buildClientAislopEnv,
  ensureClientAislopConfig,
  getAislopConfigLoadError,
  isAislopConfigAvailable,
  resolveClientAislopConfig
};
