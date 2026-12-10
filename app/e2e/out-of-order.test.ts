// Out-of-order and late delivery (brief "Факти": retries, any order, timers silent for hours;
// A-IN-1, A-IN-2, A-IN-6, A-CLK-1). The same scenario is delivered in two different orders,
// each under its own uid prefix (the database is shared), and must give the same results.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RELEASE,
  arrival,
  at,
  clockCheck,
  expectResults,
  getResults,
  powerOn,
  race,
  ringReplaced,
  send,
  uid,
} from './helpers.ts';
import type { ResultRow } from './helpers.ts';

/**
 * Release 06:00. Lofts: L1 = 60000 m, L2 = 105000 m.
 * Entries: A (L1), B (L2), C (L1, later re-ringed as C2), D (L2, never arrives in this race).
 */
function scenario(p: string): unknown[] {
  const r = `${p}-race`;
  const t1 = `${p}-T1`; // never loses power: segment 0, clock is right
  const t2 = `${p}-T2`; // power cut before the race
  return [
    /* 0 */ race(
      r,
      RELEASE,
      [
        { ring: `${p}-A`, loft_id: `${p}-L1` },
        { ring: `${p}-B`, loft_id: `${p}-L2` },
        { ring: `${p}-C`, loft_id: `${p}-L1` },
        { ring: `${p}-D`, loft_id: `${p}-L2` },
      ],
      { [`${p}-L1`]: 60000, [`${p}-L2`]: 105000 },
    ),
    /* 1 */ ringReplaced(`${p}-C`, `${p}-C2`),
    /* 2 */ arrival(t1, 1, r, `${p}-A`, at('05:50:00')), // before release
    /* 3 */ arrival(t1, 2, r, `${p}-X`, at('06:50:00')), // not entered
    /* 4 */ arrival(t1, 3, r, `${p}-A`, at('07:00:00')), // A's finish
    /* 5 */ arrival(t1, 4, r, `${p}-A`, at('07:10:00')), // repeat
    /* 6 */ arrival(t1, 5, `${p}-other`, `${p}-D`, at('07:20:00')), // other race
    /* 7 */ powerOn(t2, 1, at('00:00:00')),
    /* 8 */ arrival(t2, 2, r, `${p}-C2`, at('01:15:00')),
    /* 9 */ arrival(t2, 3, r, `${p}-B`, at('01:27:30')),
    /* 10 */ clockCheck(t2, 4, at('02:00:00'), at('08:00:00')), // offset +6:00
  ];
}

function expected(p: string): ResultRow[] {
  return [
    { ring: `${p}-B`, speed_m_per_min: 1200 }, // 01:27:30 + 6:00 = 07:27:30 -> 105000 / 87.5
    { ring: `${p}-A`, speed_m_per_min: 1000 }, // 07:00 -> 60000 / 60
    { ring: `${p}-C`, speed_m_per_min: 800 }, // C2 at 01:15 + 6:00 = 07:15 -> 60000 / 75
  ];
}

/** Fixed (reproducible) shuffle with retries: race nearly last, clock_check first. */
const SHUFFLED_ORDER = [10, 5, 9, 1, 10, 3, 8, 4, 6, 2, 7, 5, 1, 0, 9, 0];

function withoutPrefix(p: string, body: unknown): unknown {
  return JSON.parse(JSON.stringify(body).replaceAll(`${p}-`, ''));
}

describe('out-of-order and late delivery', () => {
  test('the same events in seq order and shuffled with duplicates give identical results', async () => {
    const p1 = uid();
    const p2 = uid();

    await send(...scenario(p1));

    const shuffled = scenario(p2);
    assert.deepEqual([...new Set(SHUFFLED_ORDER)].sort((a, b) => a - b), [...shuffled.keys()]);
    await send(...SHUFFLED_ORDER.map((i) => shuffled[i]));

    await expectResults(`${p1}-race`, expected(p1));
    await expectResults(`${p2}-race`, expected(p2));

    const [first, second] = await Promise.all([getResults(`${p1}-race`), getResults(`${p2}-race`)]);
    assert.deepEqual(withoutPrefix(p2, second.body), withoutPrefix(p1, first.body));
  });

  test('results grow as late events arrive and settle at the same answer', async () => {
    const p = uid();
    const r = `${p}-race`;
    const events = scenario(p);
    const ev = (i: number) => events[i];

    // A timer's arrivals come first; the race is not known yet.
    await send(ev(4), ev(2));
    const before = await getResults(r);
    assert.equal(before.status, 404, before.text);
    assert.deepEqual(before.body, { error: 'race_not_found', details: [] });

    // The race arrives: only A (segment 0) is known.
    await send(ev(0));
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]); // 60000 / 60

    // T2 was silent for hours, then sends everything except its clock_check: B and C2 are pending.
    await send(ev(9), ev(8), ev(7));
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);

    // The clock_check resolves B; C2 still matches no entry.
    await send(ev(10));
    await expectResults(r, [
      { ring: `${p}-B`, speed_m_per_min: 1200 }, // 07:27:30 -> 105000 / 87.5
      { ring: `${p}-A`, speed_m_per_min: 1000 },
    ]);

    // The rest, with retries, settle at the full answer.
    await send(ev(1), ev(3), ev(5), ev(6), ev(10), ev(0));
    await expectResults(r, expected(p));
  });
});
