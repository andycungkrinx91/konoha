/**
 * Strict ISO 8601 timestamp parsing and validation (with explicit timezone).
 *
 * Layer: primitives (ADR-0001) — zero dependencies.
 */

const STRICT_ISO_8601_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|([+-])(\d{2}):?(\d{2}))$/i;

/**
 * Parse a strict ISO 8601 timestamp with explicit timezone (`Z` or `±HH:MM`) into epoch ms.
 * Rejects non-ISO human strings, missing timezones, and calendar rollovers (e.g. Feb 30).
 */
export function parseStrictIso8601Ms(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = STRICT_ISO_8601_RE.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] !== undefined ? Number(match[6]) : 0;
  const ms = match[7] !== undefined ? Number((match[7] + '000').slice(0, 3)) : 0;

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }

  const wallMs = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const check = new Date(wallMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }

  if (match[8].toUpperCase() === 'Z') {
    return wallMs;
  }

  const offSign = match[9] === '-' ? -1 : 1;
  const offHour = Number(match[10]);
  const offMin = Number(match[11]);
  if (offHour > 23 || offMin > 59) return null;
  const offsetMs = offSign * (offHour * 60 + offMin) * 60_000;
  return wallMs - offsetMs;
}
