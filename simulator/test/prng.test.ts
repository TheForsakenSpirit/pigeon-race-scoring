import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Rng } from '../src/prng.ts';

function draw(rng: Rng, n = 50): number[] {
  return Array.from({ length: n }, () => rng.float());
}

describe('Rng', () => {
  it('is deterministic for a seed', () => {
    assert.deepEqual(draw(new Rng('season-42')), draw(new Rng('season-42')));
  });

  it('gives different sequences for different seeds, also for similar ones', () => {
    assert.notDeepEqual(draw(new Rng('a')), draw(new Rng('b')));
    assert.notDeepEqual(draw(new Rng('seed1')), draw(new Rng('seed2')));
  });

  it('pins the first values, so a seed replays the same season across versions', () => {
    const rng = new Rng('pinned');
    assert.deepEqual([rng.int(0, 1_000_000), rng.int(0, 1_000_000), rng.int(0, 1_000_000)], [400981, 854083, 620098]);
  });

  it('keeps values in range', () => {
    const rng = new Rng('range');
    for (let i = 0; i < 10_000; i++) {
      const f = rng.float();
      assert.ok(f >= 0 && f < 1);
      const n = rng.int(-3, 3);
      assert.ok(Number.isInteger(n) && n >= -3 && n <= 3);
      const u = rng.uniform(10, 20);
      assert.ok(u >= 10 && u < 20);
    }
  });

  it('hits both ends of an int range', () => {
    const rng = new Rng('ends');
    const seen = new Set<number>();
    for (let i = 0; i < 1000; i++) seen.add(rng.int(1, 4));
    assert.deepEqual([...seen].sort(), [1, 2, 3, 4]);
  });

  it('chance(p) is roughly p', () => {
    const rng = new Rng('chance');
    let hits = 0;
    for (let i = 0; i < 20_000; i++) if (rng.chance(0.25)) hits++;
    assert.ok(Math.abs(hits / 20_000 - 0.25) < 0.02, `got ${hits / 20_000}`);
  });

  it('shuffle is a permutation and deterministic', () => {
    const a = new Rng('shuffle').shuffle([1, 2, 3, 4, 5, 6, 7, 8]);
    const b = new Rng('shuffle').shuffle([1, 2, 3, 4, 5, 6, 7, 8]);
    assert.deepEqual(a, b);
    assert.deepEqual([...a].sort(), [1, 2, 3, 4, 5, 6, 7, 8]);
  });
});
