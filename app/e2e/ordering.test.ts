// Sort order, rounding and number format of results (A-RES-2, A-RES-4, A-RES-5).
// Release is 06:00:00; flight minutes are counted from it.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { RELEASE, arrival, at, expectResults, getResults, race, send, uid } from './helpers.ts';

describe('ordering and rounding', () => {
  test('A-RES-5: results are sorted fastest first regardless of delivery order', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(
      race(
        r,
        RELEASE,
        [
          { ring: `${p}-A`, loft_id: `${p}-L1` },
          { ring: `${p}-B`, loft_id: `${p}-L1` },
          { ring: `${p}-C`, loft_id: `${p}-L1` },
        ],
        { [`${p}-L1`]: 105000 },
      ),
      arrival(`${p}-T1`, 1, r, `${p}-A`, at('08:20:00')),
      arrival(`${p}-T2`, 1, r, `${p}-B`, at('07:27:30')),
      arrival(`${p}-T3`, 1, r, `${p}-C`, at('07:20:00')),
    );

    await expectResults(r, [
      { ring: `${p}-C`, speed_m_per_min: 1312.5 }, // 105000 m / 80 min
      { ring: `${p}-B`, speed_m_per_min: 1200 }, // 105000 m / 87.5 min
      { ring: `${p}-A`, speed_m_per_min: 750 }, // 105000 m / 140 min
    ]);
  });

  test('A-RES-5: equal speed -> earlier finish first (even if its ring sorts later)', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(
      race(
        r,
        RELEASE,
        [
          { ring: `${p}-Z`, loft_id: `${p}-L1` },
          { ring: `${p}-A`, loft_id: `${p}-L2` },
        ],
        { [`${p}-L1`]: 60000, [`${p}-L2`]: 90000 },
      ),
      arrival(`${p}-T2`, 1, r, `${p}-A`, at('07:30:00')),
      arrival(`${p}-T1`, 1, r, `${p}-Z`, at('07:00:00')),
    );

    await expectResults(r, [
      { ring: `${p}-Z`, speed_m_per_min: 1000 }, // 60000 m / 60 min, finished 07:00
      { ring: `${p}-A`, speed_m_per_min: 1000 }, // 90000 m / 90 min, finished 07:30
    ]);
  });

  test('A-RES-5: equal speed and equal finish -> ring ascending', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(
      race(
        r,
        RELEASE,
        [
          { ring: `${p}-B`, loft_id: `${p}-L1` },
          { ring: `${p}-A`, loft_id: `${p}-L1` },
        ],
        { [`${p}-L1`]: 60000 },
      ),
      arrival(`${p}-T1`, 1, r, `${p}-B`, at('07:00:00')),
      arrival(`${p}-T2`, 1, r, `${p}-A`, at('07:00:00')),
    );

    // both: 60000 m / 60 min = 1000, both finished 07:00
    await expectResults(r, [
      { ring: `${p}-A`, speed_m_per_min: 1000 },
      { ring: `${p}-B`, speed_m_per_min: 1000 },
    ]);
  });

  test('A-RES-5: sorting uses the unrounded speed, not the rounded one', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(
      race(
        r,
        RELEASE,
        [
          { ring: `${p}-A`, loft_id: `${p}-L1` },
          { ring: `${p}-B`, loft_id: `${p}-L2` },
        ],
        { [`${p}-L1`]: 100000, [`${p}-L2`]: 149254 },
      ),
      arrival(`${p}-T1`, 1, r, `${p}-A`, at('07:07:00')),
      arrival(`${p}-T2`, 1, r, `${p}-B`, at('07:40:00')),
    );

    // Both round to 1492.54. B is faster unrounded, so B is first even though A finished
    // earlier and its ring sorts first.
    await expectResults(r, [
      { ring: `${p}-B`, speed_m_per_min: 1492.54 }, // 149254 m / 100 min = 1492.54 exactly
      { ring: `${p}-A`, speed_m_per_min: 1492.54 }, // 100000 m / 67 min = 1492.5373...
    ]);
  });

  test('A-RES-5: speeds equal as fractions tie even when float division would differ', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(
      race(
        r,
        RELEASE,
        [
          { ring: `${p}-A`, loft_id: `${p}-L2` },
          { ring: `${p}-B`, loft_id: `${p}-L1` },
        ],
        { [`${p}-L1`]: 60000, [`${p}-L2`]: 64100 },
      ),
      arrival(`${p}-T1`, 1, r, `${p}-A`, at('07:04:06')),
      arrival(`${p}-T2`, 1, r, `${p}-B`, at('07:00:00')),
    );

    // B: 60000 m in 3600 s = 1000 m/min exactly, finished 07:00:00.
    // A: 64100 m in 3846 s = 1000 m/min exactly (64100 / (3846000 / 60000) would be
    //    1000.0000000000001 as a float), finished 07:04:06.
    // A tie on speed -> earlier finish first: B, then A, although A sorts first by ring.
    await expectResults(r, [
      { ring: `${p}-B`, speed_m_per_min: 1000 },
      { ring: `${p}-A`, speed_m_per_min: 1000 },
    ]);
  });

  test('A-RES-4: speed is rounded to two decimals', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(
      race(
        r,
        RELEASE,
        [
          { ring: `${p}-A`, loft_id: `${p}-L1` },
          { ring: `${p}-B`, loft_id: `${p}-L1` },
        ],
        { [`${p}-L1`]: 100000 },
      ),
      arrival(`${p}-T1`, 1, r, `${p}-A`, at('07:07:00')),
      arrival(`${p}-T2`, 1, r, `${p}-B`, at('07:10:00')),
    );

    await expectResults(r, [
      { ring: `${p}-A`, speed_m_per_min: 1492.54 }, // 100000 m / 67 min = 1492.5373... -> up
      { ring: `${p}-B`, speed_m_per_min: 1428.57 }, // 100000 m / 70 min = 1428.5714... -> down
    ]);
  });

  test('A-RES-4: speed is a JSON number without trailing zeros (1312.5, not "1312.50")', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(
      race(r, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], { [`${p}-L1`]: 105000 }),
      arrival(`${p}-T`, 1, r, `${p}-A`, at('07:20:00')),
    );

    const res = await getResults(r);
    assert.equal(res.status, 200, res.text);
    // 105000 m / 80 min = 1312.5
    assert.deepEqual(res.body, [{ ring: `${p}-A`, speed_m_per_min: 1312.5 }]);
    assert.match(res.text, /"speed_m_per_min"\s*:\s*1312\.5\s*[,}]/);
  });
});
