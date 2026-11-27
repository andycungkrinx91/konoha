/**
 * Login attempt rate limiting, split out of src/auth.js so that file stays inside the
 * line cap. Behaviour is unchanged: five failures lock a client out for 30 seconds.
 *
 * The map is bounded. A lockout record is useless once its window passes, and a long-lived
 * server would otherwise keep one entry per distinct caller forever.
 */

export const RATE_LIMIT_IDLE_MS = 15 * 60 * 1000;
export const RATE_LIMIT_MAX_ENTRIES = 5000;
const LOCKOUT_MS = 30000;
const FAILURES_BEFORE_LOCKOUT = 5;

interface LoginRecord {
  failedCount: number;
  lockedUntil: number;
  lastSeen?: number;
}

export interface RateLimitVerdict {
  allowed: boolean;
  waitSec?: number;
}

const loginRateLimit = new Map<string, LoginRecord>();

function disabled(): boolean {
  return process.env.KONOHA_DISABLE_RATE_LIMIT === '1' || process.env.NODE_ENV === 'test';
}

function prune(now: number): void {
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

export function checkLoginRateLimit(ip: string): RateLimitVerdict {
  if (disabled()) return { allowed: true };
  const now = Date.now();
  prune(now);
  const record = loginRateLimit.get(ip);
  if (!record) return { allowed: true };
  if (record.lockedUntil && record.lockedUntil > now) {
    return { allowed: false, waitSec: Math.ceil((record.lockedUntil - now) / 1000) };
  }
  return { allowed: true };
}

export function recordLoginFailure(ip: string): void {
  if (disabled()) return;
  const now = Date.now();
  const record = loginRateLimit.get(ip) || { failedCount: 0, lockedUntil: 0 };
  record.failedCount += 1;
  record.lastSeen = now;
  if (record.failedCount >= FAILURES_BEFORE_LOCKOUT) {
    record.lockedUntil = now + LOCKOUT_MS;
    record.failedCount = 0;
  }
  loginRateLimit.set(ip, record);
  prune(now);
}

export function resetLoginRateLimit(ip: string): void {
  loginRateLimit.delete(ip);
}

/** Exposed so a caller can observe the map's size, which is a memory risk. */
export function getLoginRateLimitSize(): number {
  return loginRateLimit.size;
}
