// Strict ISO 8601 date-time parsing (A-IN-4, A-IN-5).
//
// `Date.parse` is not used: it silently rolls invalid dates over (Feb 30 -> Mar 2) and reads a
// time without an offset as *local* time.

const ISO_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:[.,](\d+))?(Z|[+-]\d{2}(?::?\d{2})?)?$/i;

/**
 * Parses an ISO 8601 date-time such as `2026-06-01T07:12:30Z` into epoch milliseconds, or
 * returns `undefined` if it is not a valid one.
 *
 * - Fractional seconds are allowed; they are truncated to milliseconds (A-IN-5).
 * - An offset (`+03:00`, `+0300`, `+03`) is applied, so the result is always UTC.
 * - No offset at all is read as UTC, because the protocol states that all times are UTC.
 * - Out-of-range fields (month 13, Feb 30, 24:00, leap second 60) are rejected.
 */
export function parseTimestamp(value: string): number | undefined {
  const m = ISO_DATE_TIME.exec(value);
  if (!m) return undefined;
  const [, y, mo, d, h, mi, s, frac, zone] = m;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(s);
  if (month < 1 || month > 12) return undefined;
  if (day < 1 || day > daysInMonth(year, month)) return undefined;
  if (hour > 23 || minute > 59 || second > 59) return undefined;

  const ms = frac === undefined ? 0 : Number(frac.slice(0, 3).padEnd(3, '0'));
  const offsetMin = parseOffsetMinutes(zone);
  if (offsetMin === undefined) return undefined;

  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day); // setUTCFullYear keeps years 0-99 as-is
  date.setUTCHours(hour, minute, second, ms);
  return date.getTime() - offsetMin * 60_000;
}

/** True if `value` is a valid ISO 8601 date-time per {@link parseTimestamp}. */
export function isTimestamp(value: string): boolean {
  return parseTimestamp(value) !== undefined;
}

/** Like {@link parseTimestamp}, for values that were already validated. */
export function toDate(value: string): Date {
  const ms = parseTimestamp(value);
  if (ms === undefined) throw new Error(`Invalid timestamp: ${value}`);
  return new Date(ms);
}

function daysInMonth(year: number, month: number): number {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
}

function parseOffsetMinutes(zone: string | undefined): number | undefined {
  if (zone === undefined || zone.toUpperCase() === 'Z') return 0;
  const sign = zone.startsWith('-') ? -1 : 1;
  const digits = zone.slice(1).replace(':', '');
  const hours = Number(digits.slice(0, 2));
  const minutes = digits.length > 2 ? Number(digits.slice(2)) : 0;
  if (hours > 23 || minutes > 59) return undefined;
  return sign * (hours * 60 + minutes);
}
