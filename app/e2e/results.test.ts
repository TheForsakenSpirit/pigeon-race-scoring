// GET /races/{race_id}/results: basics and which arrivals count (A-RES-*, A-RACE-*).
// Release is 06:00:00 unless stated; flight minutes are counted from it.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RELEASE,
  arrival,
  at,
  clockCheck,
  expectResults,
  getResults,
  numericUid,
  postEvent,
  powerOn,
  race,
  ringReplaced,
  send,
  uid,
} from './helpers.ts';

describe('GET /races/{race_id}/results: basics', () => {
  test('A-RES-1: an unknown race returns 404 {"error":"race_not_found","details":[]}', async () => {
    const res = await getResults(`${uid()}-race`);
    assert.equal(res.status, 404, res.text);
    assert.match(res.contentType, /^application\/json/);
    assert.deepEqual(res.body, { error: 'race_not_found', details: [] });
  });

  test('A-RES-1: a known race with no arrivals returns 200 []', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(race(r, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], { [`${p}-L1`]: 60000 }));

    await expectResults(r, []);
  });

  test('A-RES-1/A-IN-6: arrivals without a race event give 404; once the race arrives, results appear', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(arrival(`${p}-T`, 1, r, `${p}-A`, at('07:00:00')));

    const before = await getResults(r);
    assert.equal(before.status, 404, before.text);
    assert.deepEqual(before.body, { error: 'race_not_found', details: [] });

    await send(race(r, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], { [`${p}-L1`]: 60000 }));

    // 60000 m / 60 min = 1000
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);
  });

  test('A-RES-2/A-RES-3: a single bird gets distance / flight minutes, as a top-level JSON array', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(
      race(r, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], { [`${p}-L1`]: 105000 }),
      arrival(`${p}-T`, 1, r, `${p}-A`, at('07:27:30')),
    );

    const res = await getResults(r);
    assert.equal(res.status, 200, res.text);
    assert.match(res.contentType, /^application\/json/);
    assert.ok(Array.isArray(res.body), 'body must be a top-level JSON array');
    // 06:00:00 -> 07:27:30 = 87.5 min; 105000 / 87.5 = 1200
    // deepEqual also pins the exact keys: only ring and speed_m_per_min.
    assert.deepEqual(res.body, [{ ring: `${p}-A`, speed_m_per_min: 1200 }]);
  });

  test('A-RACE-3: lofts at different distances; the earliest arriver is not the fastest', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(
      race(
        r,
        RELEASE,
        [
          { ring: `${p}-A`, loft_id: `${p}-L1` },
          { ring: `${p}-B`, loft_id: `${p}-L2` },
          { ring: `${p}-C`, loft_id: `${p}-L3` },
        ],
        { [`${p}-L1`]: 60000, [`${p}-L2`]: 105000, [`${p}-L3`]: 150000 },
      ),
      arrival(`${p}-T1`, 1, r, `${p}-A`, at('07:00:00')),
      arrival(`${p}-T2`, 1, r, `${p}-B`, at('07:27:30')),
      arrival(`${p}-T3`, 1, r, `${p}-C`, at('08:00:00')),
    );

    await expectResults(r, [
      { ring: `${p}-C`, speed_m_per_min: 1250 }, // 150000 m / 120 min, arrived last
      { ring: `${p}-B`, speed_m_per_min: 1200 }, // 105000 m / 87.5 min
      { ring: `${p}-A`, speed_m_per_min: 1000 }, // 60000 m / 60 min, arrived first
    ]);
  });

  test('A-RACE-6: an entered bird with no arrival is not listed', async () => {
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
        { [`${p}-L1`]: 60000 },
      ),
      arrival(`${p}-T`, 1, r, `${p}-A`, at('07:00:00')),
    );

    // 60000 m / 60 min = 1000; B never arrived
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);
  });
});

describe('GET /races/{race_id}/results: which arrivals count', () => {
  test('A-RACE-4: arrivals before or exactly at release are ignored; the first one after it counts', async () => {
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
        { [`${p}-L1`]: 60000 },
      ),
      arrival(`${p}-T`, 1, r, `${p}-A`, at('05:50:00')), // before release
      arrival(`${p}-T`, 2, r, `${p}-B`, at('05:59:00')), // before release, B's only arrival
      arrival(`${p}-T`, 3, r, `${p}-A`, at('06:00:00')), // exactly at release: not strictly after
      arrival(`${p}-T`, 4, r, `${p}-A`, at('07:00:00')),
    );

    // A: 60000 m / 60 min (06:00 -> 07:00) = 1000; B has no arrival after release
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);
  });

  test('A-RACE-4: with repeat arrivals, the first one after release counts', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(
      race(r, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], { [`${p}-L1`]: 60000 }),
      // delivered latest-first on purpose
      arrival(`${p}-T`, 3, r, `${p}-A`, at('08:00:00')),
      arrival(`${p}-T`, 2, r, `${p}-A`, at('07:30:00')),
      arrival(`${p}-T`, 1, r, `${p}-A`, at('07:00:00')),
    );

    // 60000 m / 60 min (06:00 -> 07:00) = 1000
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);
  });

  test('A-RACE-4: a ring that is not entered is ignored', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(
      race(r, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], { [`${p}-L1`]: 60000 }),
      arrival(`${p}-T`, 1, r, `${p}-X`, at('06:30:00')), // not entered
      arrival(`${p}-T`, 2, r, `${p}-A`, at('07:00:00')),
    );

    // A: 60000 m / 60 min = 1000; X is not listed
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);
  });

  test('A-RACE-1: an arrival with a different race_id is ignored', async () => {
    const p = uid();
    const r = `${p}-race`;
    const other = `${p}-other`;
    await send(
      race(
        r,
        RELEASE,
        [
          { ring: `${p}-A`, loft_id: `${p}-L1` },
          { ring: `${p}-B`, loft_id: `${p}-L1` },
        ],
        { [`${p}-L1`]: 60000 },
      ),
      arrival(`${p}-T`, 1, other, `${p}-A`, at('06:30:00')), // other race, earlier
      arrival(`${p}-T`, 2, r, `${p}-A`, at('07:00:00')),
      arrival(`${p}-T`, 3, other, `${p}-B`, at('07:10:00')), // B only arrives in the other race
    );

    // A: 60000 m / 60 min (06:00 -> 07:00) = 1000; B is not listed
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);
  });

  test('A-RACE-5: an entry whose loft is missing from distances_m is left out, the rest are returned', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(
      race(
        r,
        RELEASE,
        [
          { ring: `${p}-A`, loft_id: `${p}-L1` },
          { ring: `${p}-B`, loft_id: `${p}-L2` }, // L2 has no distance
        ],
        { [`${p}-L1`]: 60000 },
      ),
      arrival(`${p}-T1`, 1, r, `${p}-A`, at('07:00:00')),
      arrival(`${p}-T2`, 1, r, `${p}-B`, at('06:45:00')),
    );

    // A: 60000 m / 60 min = 1000
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);
  });

  test('A-RACE-2: an arrival at the timer of a different loft still counts', async () => {
    const p = uid();
    const r = `${p}-race`;
    const loft2Timer = `${p}-T-L2`; // the timer at loft L2
    await send(
      race(
        r,
        RELEASE,
        [
          { ring: `${p}-A`, loft_id: `${p}-L1` },
          { ring: `${p}-B`, loft_id: `${p}-L2` },
        ],
        { [`${p}-L1`]: 60000, [`${p}-L2`]: 105000 },
      ),
      // A belongs to loft L1 but lands at loft L2 and is recorded by L2's timer.
      arrival(loft2Timer, 1, r, `${p}-A`, at('07:00:00')),
      arrival(loft2Timer, 2, r, `${p}-B`, at('07:27:30')),
    );

    await expectResults(r, [
      { ring: `${p}-B`, speed_m_per_min: 1200 }, // 105000 m / 87.5 min
      { ring: `${p}-A`, speed_m_per_min: 1000 }, // 60000 m / 60 min
    ]);
  });
});

describe('GET /races/{race_id}/results: ID length (A-IN-4)', () => {
  /** `${p}-` padded with `fill` to exactly `length` code points. */
  const padded = (p: string, fill: string, length: number) => `${p}-${fill.repeat(length - p.length - 1)}`;

  for (const [name, fill] of [
    ['ASCII', 'x'],
    ['a 4-byte UTF-8 character (12 characters per code point once URL-encoded)', '\u{1F426}'],
  ] as const) {
    test(`a race_id of 256 code points (${name}) is accepted and its results are served`, async () => {
      const p = uid();
      const r = padded(p, fill, 256);
      assert.equal([...r].length, 256);
      await send(
        race(r, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], { [`${p}-L1`]: 60000 }),
        arrival(`${p}-T`, 1, r, `${p}-A`, at('07:00:00')),
      );

      // 60000 m / 60 min = 1000
      await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);
    });
  }

  test('a race_id of 257 code points is rejected with 400 (and so never has results)', async () => {
    const p = uid();
    const r = padded(p, 'x', 257);
    const res = await postEvent(race(r, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], { [`${p}-L1`]: 60000 }));
    assert.equal(res.status, 400, res.text);
    assert.equal((res.body as { error?: unknown }).error, 'invalid_event');
    const long = await postEvent(arrival(`${p}-T`, 1, `${p}-race`, padded(p, 'y', 257), at('07:00:00')));
    assert.equal(long.status, 400, long.text);

    const results = await getResults(r);
    assert.equal(results.status, 404, results.text);
    assert.deepEqual(results.body, { error: 'race_not_found', details: [] });
  });
});

describe('GET /races/{race_id}/results: numeric IDs (A-IN-4a)', () => {
  test('a race posted with numeric ids is served at /races/{number}/results, ring as a string', async () => {
    const [r, ring, loft, timer] = [numericUid(), numericUid(), numericUid(), numericUid()];
    await send(
      race(r, RELEASE, [{ ring, loft_id: loft }], { [loft]: 60000 }),
      arrival(timer, 1, r, ring, at('07:00:00')),
    );

    const res = await getResults(r); // GET /races/<digits>/results
    assert.equal(res.status, 200, res.text);
    // 60000 m / 60 min = 1000; the ring comes back as the string form of the number
    assert.deepEqual(res.body, [{ ring: String(ring), speed_m_per_min: 1000 }]);
    assert.match(res.text, new RegExp(`"ring"\\s*:\\s*"${ring}"`));
  });

  test('7 and "7" are the same id: mixed forms across events still join up', async () => {
    const [r, ringA, ringB, loft, timer] = [numericUid(), numericUid(), numericUid(), numericUid(), numericUid()];
    await send(
      // race_id and loft_id as strings, entry ring as a number
      race(String(r), RELEASE, [{ ring: ringA, loft_id: String(loft) }], { [loft]: 60000 }),
      // link posted with the old ring as a string, the new one as a number
      ringReplaced(String(ringA), ringB),
      // one timer, referred to as a number and as a string
      powerOn(timer, 1, at('00:00:00')),
      arrival(String(timer), 2, r, String(ringB), at('01:00:00')),
      clockCheck(timer, 3, at('02:00:00'), at('08:00:00')), // offset +6:00
    );

    // 01:00 + 6:00 = 07:00 -> 60000 m / 60 min = 1000, listed under the entry ring (A-RING-3)
    await expectResults(r, [{ ring: String(ringA), speed_m_per_min: 1000 }]);
    await expectResults(String(r), [{ ring: String(ringA), speed_m_per_min: 1000 }]);
  });
});
