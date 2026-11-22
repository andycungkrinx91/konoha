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

export interface SwallowedRecord {
  site: string;
  message: string;
  fatal: boolean;
  at: number;
}

export interface SwallowOptions {
  fatal?: boolean;
}

export const MAX_RECORDS = 200;
const records: SwallowedRecord[] = [];
const counts = new Map<string, number>();

function describe(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  try {
    // JSON.stringify(undefined) returns the value undefined, not a string, so a thrown
    // `undefined` would otherwise record no message at all.
    const serialised = JSON.stringify(err);
    return serialised === undefined ? String(err) : serialised;
  } catch {
    return String(err);
  }
}

/**
 * Record a handled failure. Never throws: a diagnostic sink that can crash the caller
 * would replace one silent failure with a loud one at the worst moment.
 */
export function swallow<T>(err: T, site: string, options: SwallowOptions = {}): T {
  const record: SwallowedRecord = {
    site: String(site || 'unknown'),
    message: describe(err),
    fatal: options.fatal === true,
    at: Date.now()
  };
  counts.set(record.site, (counts.get(record.site) || 0) + 1);
  records.push(record);
  if (records.length > MAX_RECORDS) records.shift();

  if (process.env.KONOHA_SWALLOW_TRACE === '1') {
    try {
      process.stderr.write(`[swallowed] ${record.site}: ${record.message}\n`);
    } catch {
      /* stderr itself is unwritable; the record above still stands */
    }
  }
  return err;
}

export function getSwallowed(): SwallowedRecord[] {
  return records.slice();
}

export function getSwallowedCounts(): Record<string, number> {
  return Object.fromEntries(counts);
}

/** True when any recorded failure was marked as having lost data. */
export function hasFatalSwallowed(): boolean {
  return records.some((r) => r.fatal);
}

export function resetSwallowed(): void {
  records.length = 0;
  counts.clear();
}
