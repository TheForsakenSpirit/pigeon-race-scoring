import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Knowledge, diffResults, expectedResults, rankResults } from '../src/expected.ts';
import type { RaceTruth, TruthArrival } from '../src/season.ts';

const at = (time: string) => Date.parse(`2026-06-01T${time}Z`);
const RELEASE = at('06:00:00');

describe('rankResults (hand-computed)', () => {
  // L1 60 km, L2 90 km, L3 100 km.
  const distances = { L1: 60_000, L2: 90_000, L3: 100_000 };
  const entries = [
    { ring: 'A', loft_id: 'L1' },
    { ring: 'B', loft_id: 'L2' },
    { ring: 'C0', loft_id: 'L1' }, // entered under its old ring; wears C1, link reported
    { ring: 'D', loft_id: 'L3' },
    { ring: 'E0', loft_id: 'L1' }, // wears E1, replacement never reported
    { ring: 'F', loft_id: 'L2' }, // lost
    { ring: 'G', loft_id: 'L9' }, // no distance for its loft
    { ring: 'H', loft_id: 'L1' },
    { ring: 'UA-26-0010', loft_id: 'L2' },
    { ring: 'UA-26-0009', loft_id: 'L2' },
    { ring: 'A', loft_id: 'L3' }, // entered twice: the first entry (L1) counts
  ];
  const arrivals = [
    { ring: 'A', timeMs: at('05:50:00') }, // before release: ignored
    { ring: 'A', timeMs: at('07:10:00') }, // repeat, listed before the finish on purpose
    { ring: 'A', timeMs: at('06:50:00') }, // 60000 m / 50 min = 1200
    { ring: 'B', timeMs: at('07:15:00') }, // 90000 / 75 = 1200: same speed as A, later finish
    { ring: 'C1', timeMs: at('06:40:00') }, // 60000 / 40 = 1500, credited to C0
    { ring: 'D', timeMs: at('07:01:00') }, // 100000 / 61 = 1639.3442... -> 1639.34
    { ring: 'E1', timeMs: at('06:30:00') }, // unmatched
    { ring: 'G', timeMs: at('06:30:00') }, // no distance
    { ring: 'X', timeMs: at('06:20:00') }, // not entered
    { ring: 'H', timeMs: at('06:00:00') }, // exactly at release: not strictly after
    { ring: 'H', timeMs: at('07:00:00') }, // 60000 / 60 = 1000
    { ring: 'UA-26-0010', timeMs: at('07:30:00') }, // 90000 / 90 = 1000, same finish as 0009
    { ring: 'UA-26-0009', timeMs: at('07:30:00') },
  ];

  it('applies finish, ring links, speed, rounding and tie-breaks', () => {
    assert.deepEqual(rankResults(RELEASE, entries, distances, arrivals, [['C0', 'C1']]), [
      { ring: 'D', speed_m_per_min: 1639.34 },
      { ring: 'C0', speed_m_per_min: 1500 },
      { ring: 'A', speed_m_per_min: 1200 },
      { ring: 'B', speed_m_per_min: 1200 },
      { ring: 'H', speed_m_per_min: 1000 },
      { ring: 'UA-26-0009', speed_m_per_min: 1000 },
      { ring: 'UA-26-0010', speed_m_per_min: 1000 },
    ]);
  });

  it('follows chains of links in either direction', () => {
    const rows = rankResults(
      RELEASE,
      [{ ring: 'R1', loft_id: 'L1' }],
      distances,
      [{ ring: 'R3', timeMs: at('06:48:00') }], // 60000 / 48 = 1250
      [
        ['R2', 'R3'],
        ['R1', 'R2'],
      ],
    );
    assert.deepEqual(rows, [{ ring: 'R1', speed_m_per_min: 1250 }]);
  });

  it('credits a ring linked to two entries to neither (A-RING-5)', () => {
    const rows = rankResults(
      RELEASE,
      [
        { ring: 'P', loft_id: 'L1' },
        { ring: 'Q', loft_id: 'L1' },
      ],
      distances,
      [
        { ring: 'X', timeMs: at('06:30:00') },
        { ring: 'Q', timeMs: at('07:00:00') },
      ],
      [
        ['P', 'X'],
        ['Q', 'X'],
      ],
    );
    assert.deepEqual(rows, [{ ring: 'Q', speed_m_per_min: 1000 }]);
  });

  it('ties speeds that are equal as fractions, so the earlier finish wins (A-RES-5)', () => {
    // 60000 m in 3600 s and 64100 m in 3846 s: both exactly 1000 m/min, although
    // 64100 / (3846000 / 60000) is 1000.0000000000001 as a float. Earlier finish first:
    // B (07:00:00) before A (07:04:06), although A sorts first by ring.
    const rows = rankResults(
      RELEASE,
      [
        { ring: 'A', loft_id: 'far' },
        { ring: 'B', loft_id: 'near' },
      ],
      { near: 60_000, far: 64_100 },
      [
        { ring: 'A', timeMs: at('07:04:06') },
        { ring: 'B', timeMs: at('07:00:00') },
      ],
      [],
    );
    assert.deepEqual(rows, [
      { ring: 'B', speed_m_per_min: 1000 },
      { ring: 'A', speed_m_per_min: 1000 },
    ]);
  });

  it('rounds with Math.round(speed * 100) / 100', () => {
    // 100000 m in 7 min = 14285.714285... -> 14285.71; 1000 m in 3 min = 333.333 -> 333.33
    const rows = rankResults(
      RELEASE,
      [
        { ring: 'S', loft_id: 'L3' },
        { ring: 'T', loft_id: 'T' },
      ],
      { L3: 100_000, T: 1_000 },
      [
        { ring: 'S', timeMs: at('06:07:00') },
        { ring: 'T', timeMs: at('06:03:00') },
      ],
      [],
    );
    assert.deepEqual(rows, [
      { ring: 'S', speed_m_per_min: 14285.71 },
      { ring: 'T', speed_m_per_min: 333.33 },
    ]);
  });
});

describe('expectedResults (what the app can know)', () => {
  const arrival = (timerId: string, seq: number, segment: number, ring: string, trueT: string, offsetMin = 0): TruthArrival => ({
    timerId,
    seq,
    segment,
    ring,
    trueMs: at(trueT),
    clockMs: at(trueT) + offsetMin * 60_000,
  });
  const race: RaceTruth = {
    index: 0,
    raceId: 'race1',
    releaseMs: RELEASE,
    entries: [
      { ring: 'honest', loft_id: 'L' },
      { ring: 'cheat', loft_id: 'L' },
      { ring: 'reset', loft_id: 'L' },
      { ring: 'late', loft_id: 'L' },
    ],
    distancesM: { L: 60_000 },
    arrivals: [
      arrival('t1', 1, 0, 'honest', '07:00:00'), // 1000
      arrival('t2', 5, 0, 'cheat', '07:00:00', -10), // clock 06:50 -> 1200 until checked
      arrival('t3', 9, 1, 'reset', '06:40:00', 12345), // after a power_on: pending until checked
      arrival('t1', 2, 0, 'late', '06:30:00'), // not accepted yet
    ],
  };

  function knowing(...keys: string[]): Knowledge {
    const k = new Knowledge();
    k.track(race);
    k.accept({ kind: 'race', raceId: 'race1' });
    for (const key of keys) {
      const [timerId, seq] = key.split('#') as [string, string];
      k.accept({ kind: 'timer', type: 'arrival', timerId, seq: Number(seq), raceId: 'race1', segment: 0, recordedMs: 0 });
    }
    return k;
  }

  it('is undefined until the race event is accepted', () => {
    const k = new Knowledge();
    k.track(race);
    assert.equal(expectedResults(race, k), undefined);
  });

  it('is undefined for a race that is not tracked (or no longer)', () => {
    const k = knowing('t1#1');
    k.forget('race1');
    assert.equal(expectedResults(race, k), undefined);
    assert.equal(k.hasArrival('race1', 't1', 1), false);
  });

  it('leaves out unaccepted and pending arrivals and reads an unchecked cheating clock as is', () => {
    assert.deepEqual(expectedResults(race, knowing('t1#1', 't2#5', 't3#9')), [
      { ring: 'cheat', speed_m_per_min: 1200 },
      { ring: 'honest', speed_m_per_min: 1000 },
    ]);
  });

  it('uses true times once the segments are checked', () => {
    const k = knowing('t1#1', 't2#5', 't3#9', 't1#2');
    k.accept({ kind: 'timer', type: 'clock_check', timerId: 't2', seq: 6, raceId: null, segment: 0, recordedMs: 0 });
    k.accept({ kind: 'timer', type: 'clock_check', timerId: 't3', seq: 10, raceId: null, segment: 1, recordedMs: 0 });
    assert.ok(k.isChecked('t3', 1));
    assert.deepEqual(expectedResults(race, k), [
      { ring: 'late', speed_m_per_min: 2000 },
      { ring: 'reset', speed_m_per_min: 1500 },
      { ring: 'cheat', speed_m_per_min: 1000 },
      { ring: 'honest', speed_m_per_min: 1000 },
    ]);
  });
});

describe('diffResults', () => {
  it('is empty for equal results and explains differences', () => {
    const a = [
      { ring: 'A', speed_m_per_min: 2 },
      { ring: 'B', speed_m_per_min: 1 },
    ];
    assert.deepEqual(diffResults(a, a), []);
    assert.equal(diffResults(a, [a[1] as (typeof a)[0], a[0] as (typeof a)[0]]).length, 2); // order
    assert.match(diffResults(a, [{ ring: 'A', speed_m_per_min: 3 }]).join('\n'), /speed {4}A.*\n.*missing.*B/s);
  });
});
