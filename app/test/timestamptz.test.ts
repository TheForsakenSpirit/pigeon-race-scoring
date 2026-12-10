// The timestamptz column mapping (src/db/timestamptz.ts, A-IN-5): every year a valid timestamp
// can have, including ISO year 0000 (1 BC), survives Postgres's text form.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromPgTimestamptz, toPgTimestamptz } from '../src/db/timestamptz.ts';
import { toDate } from '../src/events/timestamp.ts';

test('A-IN-5: writes ISO years <= 0 with an explicit era, as Postgres expects', () => {
  assert.equal(toPgTimestamptz(toDate('0000-01-01T00:00:00Z')), '0001-01-01 00:00:00.000+00 BC');
  // An offset can push a valid input into ISO year -1 (2 BC) or 10000.
  assert.equal(toPgTimestamptz(toDate('0000-01-01T00:30:00+01:00')), '0002-12-31 23:30:00.000+00 BC');
  assert.equal(toPgTimestamptz(toDate('9999-12-31T23:30:00.5-01:00')), '10000-01-01 00:30:00.500+00');
  assert.equal(toPgTimestamptz(toDate('0001-01-01T00:00:00Z')), '0001-01-01 00:00:00.000+00');
  assert.equal(toPgTimestamptz(toDate('2026-06-01T07:27:30.123Z')), '2026-06-01 07:27:30.123+00');
});

test('A-IN-5: reads Postgres output back, eras and odd session offsets included', () => {
  const ms = (iso: string) => toDate(iso).getTime();
  assert.equal(fromPgTimestamptz('0001-01-01 00:00:00+00 BC').getTime(), ms('0000-01-01T00:00:00Z'));
  assert.equal(fromPgTimestamptz('2026-06-01 10:00:00.5+03').getTime(), ms('2026-06-01T07:00:00.500Z'));
  assert.equal(fromPgTimestamptz('2026-06-01 01:30:00-05:30').getTime(), ms('2026-06-01T07:00:00Z'));
  // Local mean time before standard zones: an offset with seconds (TimeZone=Europe/Kyiv).
  assert.equal(fromPgTimestamptz('0001-01-01 02:02:04+02:02:04 BC').getTime(), ms('0000-01-01T00:00:00Z'));
  assert.equal(fromPgTimestamptz('10000-01-01 00:59:00+00').getTime(), ms('9999-12-31T23:59:00-01:00'));
  assert.throws(() => fromPgTimestamptz('yesterday'));
});

test('A-IN-5: round trip is exact from year 0000 to 9999, offsets included', () => {
  for (const iso of [
    '0000-01-01T00:00:00Z',
    '0000-01-01T00:00:00+23:59',
    '0000-02-29T12:00:00.001Z', // year 0 is a leap year
    '0001-01-01T00:00:00Z',
    '0099-12-31T23:59:59.999Z',
    '1970-01-01T00:00:00Z',
    '2000-01-01T00:00:05Z',
    '2026-06-01T07:27:30.5Z',
    '9999-12-31T23:59:59.999-23:59',
  ]) {
    const date = toDate(iso);
    assert.equal(fromPgTimestamptz(toPgTimestamptz(date)).getTime(), date.getTime(), iso);
  }
});
