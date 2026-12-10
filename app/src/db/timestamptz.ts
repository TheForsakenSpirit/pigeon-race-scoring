// `timestamp(3) with time zone` mapped to a JS Date for every year a timestamp can have (A-IN-5).
//
// Drizzle's own `timestamp` column writes `Date.toISOString()` and reads with `new Date(text)`.
// Both break outside years 1-9999: ISO year 0000 (1 BC) is written as `0000-...`, which Postgres
// rejects (its calendar has no year 0), and an offset can push a valid input into year -1 or
// 10000 (`-000001-...`, `+010000-...`). Postgres prints such years as `0001-... BC` or with five
// digits, which `new Date` cannot read. A timer reset to 0000-01-01 would then lose its power_on
// to a 500 on every retry, and its segments would be cut wrong. So this column writes and reads
// Postgres's own text form, with an explicit era.

import { customType } from 'drizzle-orm/pg-core';

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/**
 * A Date as Postgres timestamptz input, always in UTC: `YYYY-MM-DD HH:MM:SS.mmm+00`, with ` BC`
 * for ISO years <= 0 (ISO year 0 is 1 BC, -1 is 2 BC).
 */
export function toPgTimestamptz(date: Date): string {
  const ms = date.getTime();
  if (!Number.isFinite(ms)) throw new Error('invalid Date');
  const isoYear = date.getUTCFullYear();
  const bc = isoYear <= 0;
  const year = bc ? 1 - isoYear : isoYear;
  return (
    `${pad(year, 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}.` +
    `${pad(date.getUTCMilliseconds(), 3)}+00${bc ? ' BC' : ''}`
  );
}

const PG_TIMESTAMPTZ =
  /^(\d{4,})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:([+-])(\d{2})(?::?(\d{2}))?(?::?(\d{2}))?)?( BC)?$/;

/**
 * Postgres timestamptz output (DateStyle ISO, any session TimeZone, so offsets may carry
 * minutes and seconds, e.g. `+02:02:04` for local mean time) back to a Date.
 */
export function fromPgTimestamptz(text: string): Date {
  const m = PG_TIMESTAMPTZ.exec(text);
  if (!m) throw new Error(`unexpected timestamptz from Postgres: ${text}`);
  const [, y, mo, d, h, mi, s, frac, sign, oh, om, os, bc] = m;
  const year = bc ? 1 - Number(y) : Number(y);
  const date = new Date(0);
  date.setUTCFullYear(year, Number(mo) - 1, Number(d)); // keeps years 0-99 and below 0 as they are
  date.setUTCHours(Number(h), Number(mi), Number(s), frac ? Number(frac.slice(0, 3).padEnd(3, '0')) : 0);
  const offsetS = sign ? (sign === '-' ? -1 : 1) * (Number(oh) * 3600 + Number(om ?? 0) * 60 + Number(os ?? 0)) : 0;
  return new Date(date.getTime() - offsetS * 1000);
}

/**
 * `timestamp (3) with time zone`, the same SQL type Drizzle's `timestamp(name, { withTimezone:
 * true, precision: 3 })` produces (no migration), with the conversions above.
 */
export const timestamptz3 = customType<{ data: Date; driverData: string }>({
  dataType: () => 'timestamp (3) with time zone',
  toDriver: toPgTimestamptz,
  fromDriver: (value) => fromPgTimestamptz(String(value)),
});
