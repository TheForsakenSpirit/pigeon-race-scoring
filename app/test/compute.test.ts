// The pure results calculation (src/results/compute.ts), one rule at a time.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { compareCodePoints, computeResults } from '../src/results/compute.ts';
import type { ComputeInput, Diagnostic, RingLinkInput, TimerEventInput } from '../src/results/compute.ts';

const R = 'R1';
/** '07:27:30' -> 2026-06-01T07:27:30Z; another date for reset clocks. */
const at = (time: string, date = '2026-06-01') => new Date(`${date}T${time}Z`);

const arrival = (timerId: string, seq: number, ring: string, clock: Date, raceId = R): TimerEventInput => ({
  timerId,
  seq,
  type: 'arrival',
  raceId,
  ring,
  clock,
  trueTime: null,
});
const powerOn = (timerId: string, seq: number, clock: Date): TimerEventInput => ({
  timerId,
  seq,
  type: 'power_on',
  raceId: null,
  ring: null,
  clock,
  trueTime: null,
});
const clockCheck = (timerId: string, seq: number, clock: Date, trueTime: Date): TimerEventInput => ({
  timerId,
  seq,
  type: 'clock_check',
  raceId: null,
  ring: null,
  clock,
  trueTime,
});
const link = (oldRing: string, newRing: string): RingLinkInput => ({ oldRing, newRing });

/** Release 06:00 unless given; every ring in loft L1 at `distance` unless entries are given. */
function input(opts: {
  rings?: string[];
  entries?: { ring: string; loft_id: string }[];
  distances?: Record<string, number>;
  release?: Date;
  events?: TimerEventInput[];
  links?: RingLinkInput[];
}): ComputeInput {
  return {
    race: {
      raceId: R,
      releaseAt: opts.release ?? at('06:00:00'),
      entries: opts.entries ?? (opts.rings ?? []).map((ring) => ({ ring, loft_id: 'L1' })),
      distancesM: opts.distances ?? { L1: 60000 },
    },
    timerEvents: opts.events ?? [],
    ringLinks: opts.links ?? [],
  };
}

const kinds = (diagnostics: Diagnostic[]) => diagnostics.map((d) => d.kind);

describe('computeResults: worked example', () => {
  test('release 07:00, A at 35000 m, A->B, power cut and a check -> A 1272.73', () => {
    const { results, diagnostics } = computeResults(
      input({
        release: at('07:00:00'),
        rings: ['A'],
        distances: { L1: 35000 },
        links: [link('A', 'B')],
        events: [
          arrival('L1', 9, 'B', at('06:10:00')), // segment 0, before release
          arrival('L1', 10, 'X', at('07:20:00')), // not entered
          powerOn('L1', 11, at('00:00:05')), // clock reset (true time after 07:20)
          arrival('L1', 12, 'B', at('01:27:30')), // + 6:00 = 07:27:30 -> the finish
          arrival('L1', 13, 'B', at('01:40:00')), // repeat
          clockCheck('L1', 14, at('02:00:00'), at('08:00:00')), // offset +6:00
        ],
      }),
    );
    // 07:00 -> 07:27:30 = 27.5 min; 35000 / 27.5 = 1272.7272...
    assert.deepEqual(results, [{ ring: 'A', speed_m_per_min: 1272.73 }]);
    assert.deepEqual(diagnostics, [{ kind: 'unmatched_ring', ring: 'X', arrivals: 1 }]);
  });
});

describe('computeResults: clock (A-CLK-*)', () => {
  test('A-CLK-2/A-CLK-6: segment 0 needs no check, offset 0', () => {
    const { results, diagnostics } = computeResults(
      input({ rings: ['A'], events: [arrival('T', 1, 'A', at('07:00:00'))] }),
    );
    assert.deepEqual(results, [{ ring: 'A', speed_m_per_min: 1000 }]);
    assert.deepEqual(diagnostics, []);
  });

  test('A-CLK-3: offset = true_time - clock, across dates', () => {
    const { results } = computeResults(
      input({
        rings: ['A'],
        events: [
          powerOn('T', 1, at('00:00:00', '2000-01-01')),
          arrival('T', 2, 'A', at('00:20:00', '2000-01-01')),
          clockCheck('T', 3, at('00:40:00', '2000-01-01'), at('07:20:00')),
        ],
      }),
    );
    // 2000-01-01T00:20 + (2026-06-01T07:20 - 2000-01-01T00:40) = 07:00 -> 60 min
    assert.deepEqual(results, [{ ring: 'A', speed_m_per_min: 1000 }]);
  });

  test('A-CLK-1: events are ordered by seq, not by input order or clock', () => {
    const { results } = computeResults(
      input({
        rings: ['A'],
        events: [
          clockCheck('T', 3, at('02:00:00'), at('07:30:00')), // +5:30
          arrival('T', 2, 'A', at('01:30:00')),
          powerOn('T', 1, at('23:00:00', '2026-05-31')), // clock "later" than the arrival's
        ],
      }),
    );
    // 01:30 + 5:30 = 07:00 -> 60 min
    assert.deepEqual(results, [{ ring: 'A', speed_m_per_min: 1000 }]);
  });

  test('A-CLK-4: the first check after the arrival wins over earlier and later ones', () => {
    const { results } = computeResults(
      input({
        rings: ['A', 'B', 'C'],
        events: [
          powerOn('T', 1, at('00:00:00')),
          clockCheck('T', 2, at('00:10:00'), at('03:10:00')), // +3:00 (A has a later check)
          arrival('T', 3, 'A', at('01:00:00')), // uses seq 4: 01:00 + 6:00 = 07:00
          clockCheck('T', 4, at('02:00:00'), at('08:00:00')), // +6:00; judge sets the clock
          arrival('T', 5, 'B', at('08:20:00')), // uses seq 6: offset 0 -> 08:20
          clockCheck('T', 6, at('08:40:00'), at('08:40:00')), // 0
          arrival('T', 7, 'C', at('09:00:00')), // no check after: last before (seq 6), 0 -> 09:00
        ],
      }),
    );
    assert.deepEqual(results, [
      { ring: 'A', speed_m_per_min: 1000 }, // 60 min
      { ring: 'B', speed_m_per_min: 428.57 }, // 140 min
      { ring: 'C', speed_m_per_min: 333.33 }, // 180 min
    ]);
  });

  test('A-CLK-6: an arrival after a power_on with no check is pending and left out', () => {
    const { results, diagnostics } = computeResults(
      input({
        rings: ['A', 'B'],
        events: [
          arrival('T0', 1, 'B', at('07:00:00')),
          powerOn('T', 1, at('00:30:00')),
          arrival('T', 2, 'A', at('01:00:00')),
          powerOn('T', 3, at('00:00:00')),
          clockCheck('T', 4, at('00:40:00'), at('08:40:00')), // other segment: does not help
        ],
      }),
    );
    assert.deepEqual(results, [{ ring: 'B', speed_m_per_min: 1000 }]);
    assert.deepEqual(diagnostics, [{ kind: 'pending_arrival', timerId: 'T', seq: 2, ring: 'A', segment: 1 }]);
  });

  test('A-CLK-6: a pending arrival does not block a valid later one of the same bird', () => {
    const { results } = computeResults(
      input({
        rings: ['A'],
        events: [
          powerOn('T1', 1, at('00:30:00')),
          arrival('T1', 2, 'A', at('00:31:00')), // pending
          arrival('T2', 1, 'A', at('07:30:00')), // segment 0
        ],
      }),
    );
    assert.deepEqual(results, [{ ring: 'A', speed_m_per_min: 666.67 }]);
  });

  test('A-CLK-7: a check in segment 0 is applied and a non-zero offset is reported', () => {
    const { results, diagnostics } = computeResults(
      input({
        rings: ['A'],
        events: [arrival('T', 1, 'A', at('06:59:00')), clockCheck('T', 2, at('07:59:00'), at('08:00:00'))],
      }),
    );
    assert.deepEqual(results, [{ ring: 'A', speed_m_per_min: 1000 }]);
    assert.deepEqual(diagnostics, [{ kind: 'segment0_offset', timerId: 'T', seq: 2, offsetMs: 60_000 }]);
  });

  test('A-CLK-7: a zero-offset check in segment 0 is not reported', () => {
    const { diagnostics } = computeResults(
      input({
        rings: ['A'],
        events: [arrival('T', 1, 'A', at('07:00:00')), clockCheck('T', 2, at('08:00:00'), at('08:00:00'))],
      }),
    );
    assert.deepEqual(diagnostics, []);
  });
});

describe('computeResults: rings (A-RING-*)', () => {
  test('A-RING-1/A-RING-3: a chain A->B->C, in either direction, gives the entry ring', () => {
    for (const links of [
      [link('A', 'B'), link('B', 'C')],
      [link('C', 'B'), link('B', 'A')],
      [link('B', 'C'), link('A', 'B')],
    ]) {
      const { results } = computeResults(
        input({ rings: ['A'], links, events: [arrival('T', 1, 'C', at('07:00:00'))] }),
      );
      assert.deepEqual(results, [{ ring: 'A', speed_m_per_min: 1000 }], JSON.stringify(links));
    }
  });

  test('A-RING-1: cycles and self-links terminate', () => {
    const { results } = computeResults(
      input({
        rings: ['A'],
        links: [link('A', 'B'), link('B', 'C'), link('C', 'A'), link('B', 'B')],
        events: [arrival('T', 1, 'C', at('07:00:00'))],
      }),
    );
    assert.deepEqual(results, [{ ring: 'A', speed_m_per_min: 1000 }]);
  });

  test('A-RING-4: an arrival under an unlinked new ring matches no entry and is reported', () => {
    const { results, diagnostics } = computeResults(
      input({ rings: ['A'], events: [arrival('T', 1, 'B', at('07:00:00')), arrival('T', 2, 'B', at('07:10:00'))] }),
    );
    assert.deepEqual(results, []);
    assert.deepEqual(diagnostics, [{ kind: 'unmatched_ring', ring: 'B', arrivals: 2 }]);
  });

  test('A-RING-2b: arrivals under two rings of one bird: earliest valid counts, anomaly reported', () => {
    const { results, diagnostics } = computeResults(
      input({
        rings: ['A'],
        links: [link('A', 'B')],
        events: [arrival('T1', 1, 'B', at('07:00:00')), arrival('T2', 1, 'A', at('07:30:00'))],
      }),
    );
    assert.deepEqual(results, [{ ring: 'A', speed_m_per_min: 1000 }]);
    assert.deepEqual(diagnostics, [{ kind: 'ring_anomaly', entryRing: 'A', rings: ['A', 'B'] }]);
  });

  test('A-RING-5: a direct link between two entries is ambiguous; each keeps its own ring', () => {
    const { results, diagnostics } = computeResults(
      input({
        rings: ['A', 'B'],
        links: [link('A', 'B')],
        events: [arrival('T', 1, 'A', at('07:00:00')), arrival('T', 2, 'B', at('07:40:00'))],
      }),
    );
    assert.deepEqual(results, [
      { ring: 'A', speed_m_per_min: 1000 },
      { ring: 'B', speed_m_per_min: 600 },
    ]);
    assert.deepEqual(diagnostics, [{ kind: 'ambiguous_link', entryRings: ['A', 'B'], rings: ['A', 'B'] }]);
  });

  test('A-RING-5: a shared ring A->X<-B is ambiguous; arrivals under X count for nobody', () => {
    const { results, diagnostics } = computeResults(
      input({
        rings: ['A', 'B'],
        links: [link('A', 'X'), link('B', 'X')],
        events: [arrival('T', 1, 'X', at('06:50:00')), arrival('T', 2, 'B', at('07:40:00'))],
      }),
    );
    assert.deepEqual(results, [{ ring: 'B', speed_m_per_min: 600 }]);
    assert.deepEqual(kinds(diagnostics), ['ambiguous_link', 'ambiguous_ring']);
    assert.deepEqual(diagnostics[1], { kind: 'ambiguous_ring', ring: 'X', entryRings: ['A', 'B'], arrivals: 1 });
  });

  test('a ring entered twice keeps its first entry and is reported', () => {
    const { results, diagnostics } = computeResults(
      input({
        entries: [
          { ring: 'A', loft_id: 'L1' },
          { ring: 'A', loft_id: 'L2' },
        ],
        distances: { L1: 60000, L2: 90000 },
        events: [arrival('T', 1, 'A', at('07:00:00'))],
      }),
    );
    assert.deepEqual(results, [{ ring: 'A', speed_m_per_min: 1000 }]);
    assert.deepEqual(diagnostics, [{ kind: 'duplicate_entry', ring: 'A', loftIds: ['L1', 'L2'] }]);
  });
});

describe('computeResults: race (A-RACE-*)', () => {
  test('A-RACE-1: arrivals of other races are ignored', () => {
    const { results } = computeResults(
      input({
        rings: ['A', 'B'],
        events: [
          arrival('T', 1, 'A', at('06:30:00'), 'OTHER'),
          arrival('T', 2, 'A', at('07:00:00')),
          arrival('T', 3, 'B', at('07:10:00'), 'OTHER'),
        ],
      }),
    );
    assert.deepEqual(results, [{ ring: 'A', speed_m_per_min: 1000 }]);
  });

  test('A-RACE-2: an arrival at any timer counts', () => {
    const { results } = computeResults(
      input({
        entries: [
          { ring: 'A', loft_id: 'L1' },
          { ring: 'B', loft_id: 'L2' },
        ],
        distances: { L1: 60000, L2: 105000 },
        events: [arrival('T-L2', 1, 'A', at('07:00:00')), arrival('T-L2', 2, 'B', at('07:27:30'))],
      }),
    );
    assert.deepEqual(results, [
      { ring: 'B', speed_m_per_min: 1200 },
      { ring: 'A', speed_m_per_min: 1000 },
    ]);
  });

  test('A-RACE-4: before or at release is ignored; the earliest after release counts', () => {
    const { results } = computeResults(
      input({
        rings: ['A', 'B'],
        events: [
          arrival('T', 1, 'A', at('05:50:00')),
          arrival('T', 2, 'B', at('05:59:00')),
          arrival('T', 3, 'A', at('06:00:00')),
          arrival('T', 5, 'A', at('07:30:00')),
          arrival('T', 4, 'A', at('07:00:00')),
        ],
      }),
    );
    assert.deepEqual(results, [{ ring: 'A', speed_m_per_min: 1000 }]);
  });

  test('A-RACE-4: the earliest corrected time wins, not the lowest seq or clock', () => {
    const { results } = computeResults(
      input({
        rings: ['A'],
        events: [
          arrival('T1', 1, 'A', at('07:30:00')), // segment 0: 07:30
          powerOn('T2', 1, at('00:00:00')),
          arrival('T2', 2, 'A', at('01:00:00')), // + 6:00 = 07:00
          clockCheck('T2', 3, at('02:00:00'), at('08:00:00')),
        ],
      }),
    );
    assert.deepEqual(results, [{ ring: 'A', speed_m_per_min: 1000 }]);
  });

  test('A-RACE-5: an entry without a distance is left out and reported; the rest is computed', () => {
    const { results, diagnostics } = computeResults(
      input({
        entries: [
          { ring: 'A', loft_id: 'L1' },
          { ring: 'B', loft_id: 'L2' },
        ],
        distances: { L1: 60000 },
        events: [arrival('T1', 1, 'A', at('07:00:00')), arrival('T2', 1, 'B', at('06:45:00'))],
      }),
    );
    assert.deepEqual(results, [{ ring: 'A', speed_m_per_min: 1000 }]);
    assert.deepEqual(diagnostics, [{ kind: 'missing_distance', ring: 'B', loftId: 'L2' }]);
  });

  test('A-RACE-5: a loft_id that is only an inherited object key has no distance', () => {
    const { results } = computeResults(
      input({
        entries: [{ ring: 'A', loft_id: 'toString' }],
        events: [arrival('T', 1, 'A', at('07:00:00'))],
      }),
    );
    assert.deepEqual(results, []);
  });

  test('A-RACE-6/A-RES-1: no entries or no arrivals -> []', () => {
    assert.deepEqual(computeResults(input({})).results, []);
    assert.deepEqual(computeResults(input({ rings: ['A'] })).results, []);
  });
});

describe('computeResults: speed and order (A-RES-*)', () => {
  test('A-RES-3/A-RES-4: distance * 60000 / flight ms, rounded with Math.round(x * 100) / 100', () => {
    const { results } = computeResults(
      input({
        rings: ['A', 'B', 'C'],
        distances: { L1: 100000 },
        events: [
          arrival('T', 1, 'A', at('07:07:00')), // 1492.537... -> 1492.54
          arrival('T', 2, 'B', at('07:10:00')), // 1428.571... -> 1428.57
          arrival('T', 3, 'C', at('07:00:00.500')), // 3600.5 s = 60.008333 min
        ],
      }),
    );
    assert.deepEqual(results, [
      { ring: 'C', speed_m_per_min: 1666.44 }, // 100000 / 60.008333 = 1666.435...
      { ring: 'A', speed_m_per_min: 1492.54 },
      { ring: 'B', speed_m_per_min: 1428.57 },
    ]);
  });

  test('A-RES-5: sorted by unrounded speed, even when the rounded values are equal', () => {
    const { results } = computeResults(
      input({
        entries: [
          { ring: 'A', loft_id: 'L1' },
          { ring: 'B', loft_id: 'L2' },
        ],
        distances: { L1: 100000, L2: 149254 },
        events: [arrival('T1', 1, 'A', at('07:07:00')), arrival('T2', 1, 'B', at('07:40:00'))],
      }),
    );
    assert.deepEqual(results, [
      { ring: 'B', speed_m_per_min: 1492.54 },
      { ring: 'A', speed_m_per_min: 1492.54 },
    ]);
  });

  test('A-RES-5: equal speed -> earlier finish first', () => {
    const { results } = computeResults(
      input({
        entries: [
          { ring: 'Z', loft_id: 'L1' },
          { ring: 'A', loft_id: 'L2' },
        ],
        distances: { L1: 60000, L2: 90000 },
        events: [arrival('T', 1, 'A', at('07:30:00')), arrival('T', 2, 'Z', at('07:00:00'))],
      }),
    );
    assert.deepEqual(
      results.map((r) => r.ring),
      ['Z', 'A'],
    );
  });

  test('A-RES-5: speeds equal as fractions are a tie even when float division differs', () => {
    // 60000 m in 3600 s and 64100 m in 3846 s are both exactly 1000 m/min, but
    // 64100 / (3846000 / 60000) = 1000.0000000000001 in floats. Exactly equal -> earlier finish
    // first: B (07:00:00) before A (07:04:06), although A sorts first by ring.
    const { results } = computeResults(
      input({
        entries: [
          { ring: 'A', loft_id: 'L2' },
          { ring: 'B', loft_id: 'L1' },
        ],
        distances: { L1: 60000, L2: 64100 },
        events: [arrival('T', 1, 'A', at('07:04:06')), arrival('T', 2, 'B', at('07:00:00'))],
      }),
    );
    assert.deepEqual(results, [
      { ring: 'B', speed_m_per_min: 1000 },
      { ring: 'A', speed_m_per_min: 1000 },
    ]);
  });

  test('A-RES-5: exact comparison also for products above 2^53 and fractional distances', () => {
    // A: 1e12 m in 1e9 ms + 1 ms; B: 1e12 m - 1 in 1e9 ms. Products ~1e21 are far above 2^53.
    // speed(A) = 1e12 / (1e9 + 1), speed(B) = (1e12 - 1) / 1e9; B - A = (1e9 - 1) / (1e9 (1e9 + 1)) > 0.
    const release = at('06:00:00');
    const { results } = computeResults(
      input({
        release,
        entries: [
          { ring: 'A', loft_id: 'L1' },
          { ring: 'B', loft_id: 'L2' },
          { ring: 'C', loft_id: 'L3' },
          { ring: 'D', loft_id: 'L4' },
        ],
        // C and D: 0.1 m in 1 ms and 0.2 m in 2 ms are the same double ratio only if 0.2 = 2 * 0.1,
        // which holds exactly for doubles, so they tie and the earlier finish (C) wins.
        distances: { L1: 1e12, L2: 1e12 - 1, L3: 0.1, L4: 0.2 },
        events: [
          arrival('T', 1, 'A', new Date(release.getTime() + 1e9 + 1)),
          arrival('T', 2, 'B', new Date(release.getTime() + 1e9)),
          arrival('T', 3, 'C', new Date(release.getTime() + 1)),
          arrival('T', 4, 'D', new Date(release.getTime() + 2)),
        ],
      }),
    );
    assert.deepEqual(
      results.map((r) => r.ring),
      ['B', 'A', 'C', 'D'],
    );
  });

  test('A-RES-3: speed is distance * 60000 / flight_ms, divided once', () => {
    // 64100 m in 3846 s: 64100 * 60000 / 3846000 = 1000 exactly.
    const { results } = computeResults(
      input({ rings: ['A'], distances: { L1: 64100 }, events: [arrival('T', 1, 'A', at('07:04:06'))] }),
    );
    assert.deepEqual(results, [{ ring: 'A', speed_m_per_min: 1000 }]);
  });

  test('A-RES-5: equal speed and finish -> ring in code-point order (not locale order)', () => {
    // Locale order would put 'a' before 'B'; code points put 'B' (0x42) before 'a' (0x61).
    const rings = ['b', 'a', 'B', '\u{1F426}', 'Ａ'];
    const { results } = computeResults(
      input({ rings, events: rings.map((ring, i) => arrival(`T${i}`, 1, ring, at('07:00:00'))) }),
    );
    assert.deepEqual(
      results.map((r) => r.ring),
      ['B', 'a', 'b', 'Ａ', '\u{1F426}'],
    );
  });

  test('compareCodePoints: U+10000 and above sort after U+FFFF', () => {
    assert.ok(compareCodePoints('\u{1F426}', '￿') > 0);
    assert.ok(compareCodePoints('￿', '\u{1F426}') < 0);
    assert.ok(compareCodePoints('a', 'ab') < 0);
    assert.equal(compareCodePoints('UA-1', 'UA-1'), 0);
  });
});
