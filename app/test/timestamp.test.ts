import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTimestamp } from '../src/events/timestamp.ts';

test('parseTimestamp: UTC, fractions truncated to ms (A-IN-5), offsets applied', () => {
  const base = Date.UTC(2026, 5, 1, 7, 12, 30);
  assert.equal(parseTimestamp('2026-06-01T07:12:30Z'), base);
  assert.equal(parseTimestamp('2026-06-01T07:12:30.5Z'), base + 500);
  assert.equal(parseTimestamp('2026-06-01T07:12:30.123999Z'), base + 123);
  assert.equal(parseTimestamp('2026-06-01T07:12:30,25Z'), base + 250);
  assert.equal(parseTimestamp('2026-06-01T07:12:30'), base);
  assert.equal(parseTimestamp('2026-06-01t07:12:30z'), base);
  assert.equal(parseTimestamp('2026-06-01T10:12:30+03:00'), base);
  assert.equal(parseTimestamp('2026-06-01T10:12:30+0300'), base);
  assert.equal(parseTimestamp('2026-06-01T04:12:30-03'), base);
  assert.equal(parseTimestamp('2026-06-01T00:30:00+01:00'), Date.UTC(2026, 4, 31, 23, 30));
});

test('parseTimestamp: rejects out-of-range and non-ISO values', () => {
  for (const v of [
    '',
    '2026-02-29T00:00:00Z',
    '2026-04-31T00:00:00Z',
    '2026-00-10T00:00:00Z',
    '2026-06-01T07:60:00Z',
    '2026-06-01T07:00:00+24:00',
    'Mon, 01 Jun 2026 07:00:00 GMT',
    ' 2026-06-01T07:00:00Z',
  ]) {
    assert.equal(parseTimestamp(v), undefined, v);
  }
  assert.equal(parseTimestamp('2024-02-29T00:00:00Z'), Date.UTC(2024, 1, 29));
});
