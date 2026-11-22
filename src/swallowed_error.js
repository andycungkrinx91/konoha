'use strict';

/**
 * Every catch that degrades instead of throwing still has to leave a trace.
 *
 * Most of this codebase recovers deliberately — a missing optional file, an offline
 * model, a Blender binary that is not installed. Turning those into throws would
 * break working installs, so control flow stays. What must not stay is the silence:
 * a swallowed write or a swallowed parse is indistinguishable from success, and a
 * corrupt state file then looks like a fresh one.
 *
 * `swallow(err, site)` records the failure in a bounded ring buffer and counts it per
 * site, so a caller, a test, or `KONOHA_SWALLOW_TRACE=1` can see what was hidden.
 */

const MAX_RECORDS = 200;
const records = [];
const counts = new Map();

function _describe(err) {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  try {
    // JSON.stringify(undefined) returns the value undefined, not a string, so a thrown
    // `undefined` would otherwise record no message at all.
    const serialised = JSON.stringify(err);
    return serialised === undefined ? String(err) : serialised;
  } catch (_) {
    return String(err);
  }
}

/**
 * Record a handled failure. Never throws: a diagnostic sink that can crash the
 * caller would replace one silent failure with a loud one at the worst moment.
 *
 * @param {unknown} err the caught value
 * @param {string} site short identifier, conventionally `module#operation`
 * @param {{fatal?: boolean}} [options] `fatal` marks a failure that lost data
 */
function swallow(err, site, options = {}) {
  const record = {
    site: String(site || 'unknown'),
    message: _describe(err),
    fatal: options.fatal === true,
    at: Date.now()
  };
  counts.set(record.site, (counts.get(record.site) || 0) + 1);
  records.push(record);
  if (records.length > MAX_RECORDS) records.shift();

  if (process.env.KONOHA_SWALLOW_TRACE === '1') {
    try {
      process.stderr.write(`[swallowed] ${record.site}: ${record.message}\n`);
    } catch (_) { /* stderr itself is unwritable; the record above still stands */ }
  }
  return err;
}

/** @returns {Array<{site: string, message: string, fatal: boolean, at: number}>} a copy */
function getSwallowed() {
  return records.slice();
}

/** @returns {Record<string, number>} count per site */
function getSwallowedCounts() {
  return Object.fromEntries(counts);
}

/** True when any recorded failure was marked as having lost data. */
function hasFatalSwallowed() {
  return records.some((r) => r.fatal);
}

function resetSwallowed() {
  records.length = 0;
  counts.clear();
}

module.exports = {
  swallow,
  getSwallowed,
  getSwallowedCounts,
  hasFatalSwallowed,
  resetSwallowed,
  MAX_RECORDS
};
