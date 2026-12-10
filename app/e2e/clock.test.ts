// Timer clock correction (A-CLK-*). Release is 06:00:00 and every bird flies from a loft at
// 105000 m unless stated, so: finish 07:27:30 -> 87.5 min -> 1200; finish 08:20:00 -> 140 min -> 750.

import { describe, test } from 'node:test';
import {
  RELEASE,
  arrival,
  at,
  clockCheck,
  expectResults,
  powerOn,
  race,
  send,
  uid,
} from './helpers.ts';

/** A race with the given rings, all in one loft at 105000 m. */
function raceAt105km(p: string, rings: string[]) {
  return race(
    `${p}-race`,
    RELEASE,
    rings.map((ring) => ({ ring, loft_id: `${p}-L1` })),
    { [`${p}-L1`]: 105000 },
  );
}

describe('clock correction', () => {
  test('A-CLK-2: segment 0 (before any power_on) uses the clock as is, no check needed', async () => {
    // QUESTION: A-CLK-6 says "an arrival in a segment that has no clock_check yet" is pending.
    // Read literally that would include segment 0, but A-CLK-2 fixes segment 0's offset at 0 and
    // the brief says the clock is right until the first power cut. We expect segment 0 to need
    // no check; A-CLK-6 should say "a segment after a power_on".
    const p = uid();
    const r = `${p}-race`;
    await send(raceAt105km(p, [`${p}-A`]), arrival(`${p}-T`, 1, r, `${p}-A`, at('07:27:30')));

    // 105000 m / 87.5 min = 1200
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1200 }]);
  });

  test('A-CLK-3/A-CLK-4: power_on, arrival, clock_check -> the arrival is corrected by the check', async () => {
    const p = uid();
    const r = `${p}-race`;
    const t = `${p}-T`;
    await send(
      raceAt105km(p, [`${p}-A`]),
      powerOn(t, 1, at('00:30:00')),
      arrival(t, 2, r, `${p}-A`, at('01:27:30')),
      clockCheck(t, 3, at('02:00:00'), at('08:00:00')), // offset = 08:00 - 02:00 = +6:00
    );

    // 01:27:30 + 6:00 = 07:27:30 -> 87.5 min -> 105000 / 87.5 = 1200
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1200 }]);
  });

  test('A-CLK-1/A-IN-6: a clock_check delivered before the arrival it corrects (delivery order != seq order)', async () => {
    const p = uid();
    const r = `${p}-race`;
    const t = `${p}-T`;
    await send(
      clockCheck(t, 3, at('02:00:00'), at('08:00:00')), // offset +6:00, delivered first
      raceAt105km(p, [`${p}-A`]),
      arrival(t, 2, r, `${p}-A`, at('01:27:30')),
      powerOn(t, 1, at('00:30:00')), // delivered last
    );

    // 01:27:30 + 6:00 = 07:27:30 -> 105000 / 87.5 = 1200
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1200 }]);
  });

  test('A-CLK-4: with no check after the arrival, the last check before it in the segment applies', async () => {
    const p = uid();
    const r = `${p}-race`;
    const t = `${p}-T`;
    await send(
      raceAt105km(p, [`${p}-A`]),
      powerOn(t, 1, at('00:30:00')),
      clockCheck(t, 2, at('01:00:00'), at('07:00:00')), // offset +6:00
      arrival(t, 3, r, `${p}-A`, at('01:27:30')),
    );

    // 01:27:30 + 6:00 = 07:27:30 -> 105000 / 87.5 = 1200
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1200 }]);
  });

  test('A-CLK-6: an arrival in a segment with no clock_check is left out until the check arrives', async () => {
    const p = uid();
    const r = `${p}-race`;
    const t = `${p}-T`;
    await send(
      raceAt105km(p, [`${p}-A`, `${p}-B`]),
      arrival(`${p}-T0`, 1, r, `${p}-B`, at('08:20:00')), // B: other timer, segment 0, known time
      powerOn(t, 1, at('00:30:00')),
      arrival(t, 2, r, `${p}-A`, at('01:27:30')),
    );

    // A is pending; B: 105000 m / 140 min = 750
    await expectResults(r, [{ ring: `${p}-B`, speed_m_per_min: 750 }]);

    await send(clockCheck(t, 3, at('02:00:00'), at('08:00:00'))); // offset +6:00

    // A: 01:27:30 + 6:00 = 07:27:30 -> 105000 / 87.5 = 1200
    await expectResults(r, [
      { ring: `${p}-A`, speed_m_per_min: 1200 },
      { ring: `${p}-B`, speed_m_per_min: 750 },
    ]);
  });

  test('A-CLK-6: a clock_check in another segment does not resolve a pending arrival', async () => {
    const p = uid();
    const r = `${p}-race`;
    const t = `${p}-T`;
    await send(
      raceAt105km(p, [`${p}-A`]),
      powerOn(t, 1, at('00:30:00')),
      arrival(t, 2, r, `${p}-A`, at('01:27:30')), // segment 1, never checked
      powerOn(t, 3, at('00:00:00')),
      clockCheck(t, 4, at('00:40:00'), at('08:40:00')), // segment 2 only
    );

    await expectResults(r, []);
  });

  test('A-CLK-2: two power cuts make two segments, each with its own offset', async () => {
    const p = uid();
    const r = `${p}-race`;
    const t = `${p}-T`;
    await send(
      raceAt105km(p, [`${p}-A`, `${p}-B`]),
      // segment 1
      powerOn(t, 1, at('00:10:00')),
      arrival(t, 2, r, `${p}-A`, at('01:27:30')),
      clockCheck(t, 3, at('02:00:00'), at('08:00:00')), // offset +6:00
      // segment 2: this time the clock resets to a different date
      powerOn(t, 4, at('00:00:00', '2000-01-01')),
      arrival(t, 5, r, `${p}-B`, at('00:20:00', '2000-01-01')),
      clockCheck(t, 6, at('00:40:00', '2000-01-01'), at('08:40:00')), // offset = 2026-06-01T08:40 - 2000-01-01T00:40
    );

    await expectResults(r, [
      // A: 01:27:30 + 6:00 = 07:27:30 -> 105000 / 87.5 = 1200
      { ring: `${p}-A`, speed_m_per_min: 1200 },
      // B: 2000-01-01T00:20 + offset = 2026-06-01T08:20 -> 140 min -> 105000 / 140 = 750
      { ring: `${p}-B`, speed_m_per_min: 750 },
    ]);
  });

  test('A-CLK-4: judge sets the clock: two checks in one segment, each arrival uses the first check after it', async () => {
    const p = uid();
    const r = `${p}-race`;
    const t = `${p}-T`;
    await send(
      raceAt105km(p, [`${p}-A`, `${p}-B`]),
      powerOn(t, 1, at('00:00:00')),
      arrival(t, 2, r, `${p}-A`, at('01:27:30')),
      clockCheck(t, 3, at('02:00:00'), at('08:00:00')), // offset +6:00; the judge then sets the clock
      arrival(t, 4, r, `${p}-B`, at('08:20:00')),
      clockCheck(t, 5, at('08:40:00'), at('08:40:00')), // offset 0
    );

    await expectResults(r, [
      // A (before the first check): 01:27:30 + 6:00 = 07:27:30 -> 105000 / 87.5 = 1200
      { ring: `${p}-A`, speed_m_per_min: 1200 },
      // B (between the checks) uses the second check, offset 0: 08:20:00 -> 140 min -> 750
      // (using +6:00 would give 14:20 -> 500 min -> 210)
      { ring: `${p}-B`, speed_m_per_min: 750 },
    ]);
  });

  test('A-CLK-7: a clock_check in segment 0 is applied like any other', async () => {
    const p = uid();
    const r = `${p}-race`;
    const t = `${p}-T`;
    await send(
      race(r, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], { [`${p}-L1`]: 60000 }),
      arrival(t, 1, r, `${p}-A`, at('06:59:00')),
      clockCheck(t, 2, at('07:59:00'), at('08:00:00')), // offset +1:00 (suspicious, but applied)
    );

    // 06:59 + 1 min = 07:00 -> 60 min -> 60000 / 60 = 1000 (uncorrected would be 59 min -> 1016.95)
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);
  });
});

describe('clock resets to the edges of the calendar (A-IN-5)', () => {
  test('a clock reset to 0000-01-01 (ISO year 0, offsets reaching year -1) is stored and corrected', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(
      race(r, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], { [`${p}-L1`]: 60000 }),
      powerOn(`${p}-T`, 1, '0000-01-01T00:00:00+01:00'), // = -0001-12-31T23:00:00Z
      arrival(`${p}-T`, 2, r, `${p}-A`, '0000-01-01T01:00:00Z'),
      clockCheck(`${p}-T`, 3, '0000-01-01T02:00:00Z', at('08:00:00')),
    );

    // offset = 08:00 on race day - 0000-01-01T02:00Z; arrival 0000-01-01T01:00Z + offset = 07:00
    // -> 60000 m / 60 min = 1000
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);
  });

  test('a clock at the end of 9999 whose offset reaches year 10000 is stored and corrected', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(
      race(r, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], { [`${p}-L1`]: 60000 }),
      powerOn(`${p}-T`, 1, '9999-12-31T23:00:00Z'),
      arrival(`${p}-T`, 2, r, `${p}-A`, '9999-12-31T23:30:00-01:00'), // = 10000-01-01T00:30:00Z
      clockCheck(`${p}-T`, 3, '9999-12-31T23:45:00-01:00', at('07:15:00')),
    );

    // the arrival is 15 min before the check: 07:00 -> 60000 m / 60 min = 1000
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);
  });
});
