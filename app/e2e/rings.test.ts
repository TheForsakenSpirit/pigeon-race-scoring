// Ring replacements and bird identity (A-RING-*). Release is 06:00:00 and lofts are at
// 60000 m, so: finish 07:00 -> 60 min -> 1000; 07:40 -> 100 min -> 600.

import { describe, test } from 'node:test';
import {
  RELEASE,
  arrival,
  at,
  expectResults,
  race,
  ringReplaced,
  send,
  uid,
} from './helpers.ts';

/** A race with the given entered rings, all in one loft at 60000 m. */
function raceAt60km(p: string, rings: string[]) {
  return race(
    `${p}-race`,
    RELEASE,
    rings.map((ring) => ({ ring, loft_id: `${p}-L1` })),
    { [`${p}-L1`]: 60000 },
  );
}

describe('rings', () => {
  test('A-RING-1/A-RING-3: entry A, replaced A->B, arrival under B -> listed as A', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(
      raceAt60km(p, [`${p}-A`]),
      ringReplaced(`${p}-A`, `${p}-B`),
      arrival(`${p}-T`, 1, r, `${p}-B`, at('07:00:00')),
    );

    // 60000 m / 60 min = 1000
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);
  });

  test('A-RING-1: a chain A->B->C links the arrival under C to entry A, in any delivery order', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(
      ringReplaced(`${p}-B`, `${p}-C`), // second link delivered first
      arrival(`${p}-T`, 1, r, `${p}-C`, at('07:00:00')),
      raceAt60km(p, [`${p}-A`]),
      ringReplaced(`${p}-A`, `${p}-B`),
    );

    // 60000 m / 60 min = 1000
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);
  });

  test('A-RING-2/A-IN-6: ring_replaced posted after results were read -> the bird appears on the next GET', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(raceAt60km(p, [`${p}-A`]), arrival(`${p}-T`, 1, r, `${p}-B`, at('07:00:00')));

    await expectResults(r, []);

    await send(ringReplaced(`${p}-A`, `${p}-B`));

    // 60000 m / 60 min = 1000
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);
  });

  test('A-RING-4: ring_replaced never sent -> the arrival under the new ring matches no entry', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(
      raceAt60km(p, [`${p}-A`, `${p}-D`]),
      arrival(`${p}-T`, 1, r, `${p}-B`, at('07:00:00')), // A's new ring, never reported
      arrival(`${p}-T`, 2, r, `${p}-D`, at('07:40:00')),
    );

    // D: 60000 m / 100 min = 600; A is absent
    await expectResults(r, [{ ring: `${p}-D`, speed_m_per_min: 600 }]);
  });

  test('A-RING-2b: arrivals under two rings of one bird in one race -> the earliest valid one counts', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(
      raceAt60km(p, [`${p}-A`]),
      ringReplaced(`${p}-A`, `${p}-B`),
      arrival(`${p}-T1`, 1, r, `${p}-B`, at('07:00:00')),
      arrival(`${p}-T2`, 1, r, `${p}-A`, at('07:30:00')),
    );

    // earliest is under B at 07:00 -> 60000 m / 60 min = 1000, listed as entry ring A
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);
  });

  test('A-RING-5: a link between two entered birds is ambiguous; each keeps only its own ring', async () => {
    // QUESTION: A-RING-5 does not say what happens to arrivals under a third ring linked to
    // both entries (A->X, B->X). This test covers only the direct link A->B, where the
    // literal reading is clear: A uses arrivals under A, B uses arrivals under B.
    const p = uid();
    const r = `${p}-race`;
    await send(
      raceAt60km(p, [`${p}-A`, `${p}-B`]),
      ringReplaced(`${p}-A`, `${p}-B`),
      arrival(`${p}-T`, 1, r, `${p}-A`, at('07:00:00')),
      arrival(`${p}-T`, 2, r, `${p}-B`, at('07:40:00')),
    );

    await expectResults(r, [
      { ring: `${p}-A`, speed_m_per_min: 1000 }, // 60000 m / 60 min
      { ring: `${p}-B`, speed_m_per_min: 600 }, // 60000 m / 100 min (merged, B would get 1000)
    ]);
  });
});
