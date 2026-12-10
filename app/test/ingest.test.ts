// Pure parts of the ingest service (src/events/ingest.ts); storing is covered by the e2e suite.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { sameRace } from '../src/events/ingest.ts';
import type { RaceRow } from '../src/events/ingest.ts';

const release = new Date('2026-06-01T06:00:00Z');
const row = (entries: [string, string][], distancesM: Record<string, number> = { L1: 60000, L2: 90000 }): RaceRow => ({
  releaseAt: release,
  entries: entries.map(([ring, loft_id]) => ({ ring, loft_id })),
  distancesM,
});

describe('sameRace (A-IN-3: duplicate or conflict)', () => {
  test('the order of entries and of distance keys does not matter', () => {
    assert.ok(
      sameRace(
        row([['A', 'L1'], ['B', 'L2']], { L1: 60000, L2: 90000 }),
        row([['B', 'L2'], ['A', 'L1']], { L2: 90000, L1: 60000 }),
      ),
    );
  });

  test('A-RACE-5a: swapping the lofts of a ring entered twice is a conflict (the first entry counts)', () => {
    // As a sorted set of pairs both are {(A,L1), (A,L2)}; but the first gives A 60 km, the second 90 km.
    assert.equal(sameRace(row([['A', 'L1'], ['A', 'L2']]), row([['A', 'L2'], ['A', 'L1']])), false);
  });

  test('A-RACE-5a: a later repeat of a ring changes nothing, so it is a duplicate', () => {
    assert.ok(sameRace(row([['A', 'L1'], ['B', 'L2']]), row([['A', 'L1'], ['B', 'L2'], ['A', 'L2']])));
  });

  test('a different release, loft or distance is a conflict', () => {
    const base = row([['A', 'L1']]);
    assert.equal(sameRace(base, { ...base, releaseAt: new Date(release.getTime() + 1) }), false);
    assert.equal(sameRace(base, row([['A', 'L2']])), false);
    assert.equal(sameRace(base, row([['A', 'L1']], { L1: 60001, L2: 90000 })), false);
    assert.equal(sameRace(base, row([['A', 'L1'], ['B', 'L1']])), false);
  });
});
