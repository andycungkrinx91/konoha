'use strict';

/**
 * Login attempt rate limiting, split out of src/auth.js so that file stays inside the
 * line cap. Behaviour is unchanged: five failures lock a client out for 30 seconds.
 *
 * The map is bounded. A lockout record is useless once its window passes, and a long-lived
 * server would otherwise keep one entry per distinct caller forever.
 */

const RATE_LIMIT_IDLE_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_ENTRIES = 5000;
const LOCKOUT_MS = 30000;
const FAILURES_BEFORE_LOCKOUT = 5;

const loginRateLimit = new Map();

function _disabled() {
  return process.env.KONOHA_DISABLE_RATE_LIMIT === '1' || process.env.NODE_ENV === 'test';
}

function _prune(now) {
  for (const [ip, record] of loginRateLimit) {
    const locked = record.lockedUntil && record.lockedUntil > now;
    const lastSeen = record.lastSeen || 0;
    if (!locked && now - lastSeen > RATE_LIMIT_IDLE_MS) loginRateLimit.delete(ip);
  }
  // A flood of distinct source IPs must not grow the map without bound either.
  if (loginRateLimit.size > RATE_LIMIT_MAX_ENTRIES) {
    const excess = loginRateLimit.size - RATE_LIMIT_MAX_ENTRIES;
    let removed = 0;
    for (const [ip, record] of loginRateLimit) {
      if (removed >= excess) break;
      if (!(record.lockedUntil && record.lockedUntil > now)) {
        loginRateLimit.delete(ip);
        removed++;
      }
    }
  }
}

function checkLoginRateLimit(ip) {
  if (_disabled()) return { allowed: true };
  const now = Date.now();
  _prune(now);
  const record = loginRateLimit.get(ip);
  if (!record) return { allowed: true };
  if (record.lockedUntil && record.lockedUntil > now) {
    return { allowed: false, waitSec: Math.ceil((record.lockedUntil - now) / 1000) };
  }
  return { allowed: true };
}

function recordLoginFailure(ip) {
  if (_disabled()) return;
  const now = Date.now();
  const record = loginRateLimit.get(ip) || { failedCount: 0, lockedUntil: 0 };
  record.failedCount += 1;
  record.lastSeen = now;
  if (record.failedCount >= FAILURES_BEFORE_LOCKOUT) {
    record.lockedUntil = now + LOCKOUT_MS;
    record.failedCount = 0;
  }
  loginRateLimit.set(ip, record);
  _prune(now);
}

function resetLoginRateLimit(ip) {
  loginRateLimit.delete(ip);
}

/** Exposed so a caller can observe the map's size, which is a memory risk. */
function getLoginRateLimitSize() {
  return loginRateLimit.size;
}

module.exports = {
  checkLoginRateLimit,
  recordLoginFailure,
  resetLoginRateLimit,
  getLoginRateLimitSize,
  RATE_LIMIT_IDLE_MS,
  RATE_LIMIT_MAX_ENTRIES
};
