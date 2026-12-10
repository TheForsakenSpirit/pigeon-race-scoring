import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Client } from '../src/client.ts';
import { loadConfig } from '../src/config.ts';
import { Knowledge, expectedResults } from '../src/expected.ts';
import { HISTORY_LIMIT, Runner, runPassed } from '../src/runner.ts';
import { Season } from '../src/season.ts';
import type { RaceTruth } from '../src/season.ts';

describe('runPassed (exit code of a finite run)', () => {
  const ok = { races: 10, checks: 12, mismatches: 0, rejected: 0 };

  it('passes when every check matched and nothing was rejected', () => {
    assert.equal(runPassed(ok, { verify: true }), true);
  });

  it('fails on a mismatch or a rejected event', () => {
    assert.equal(runPassed({ ...ok, mismatches: 1 }, { verify: true }), false);
    assert.equal(runPassed({ ...ok, rejected: 1 }, { verify: true }), false);
  });

  it('fails a verified run that compared no result at all', () => {
    assert.equal(runPassed({ ...ok, checks: 0 }, { verify: true }), false);
  });

  it('does not require checks when verification is off', () => {
    assert.equal(runPassed({ ...ok, checks: 0 }, { verify: false }), true);
  });
});

describe('Runner memory in an endless run (SIM_RACES=0)', () => {
  const RACES = 300;
  const env = { SIM_SEED: 'memory', SIM_RUN_ID: 'mem1', SIM_CHAOS: '4', SIM_RACES: '0', SIM_TIME_SCALE: '0' };

  function runner(extra: Record<string, string> = {}): Runner {
    const cfg = loadConfig({ ...env, ...extra });
    const client: Client = {
      post: async () => ({ ok: true, status: 202 }),
      results: async () => ({ ok: true, rows: [] }),
    };
    return new Runner(cfg, new Season(cfg.season), { client, sleep: async () => {}, now: () => 0, log: () => {} });
  }

  it('keeps oracle state only for the races it still re-checks', async () => {
    const r = runner();
    for (let k = 0; k < RACES; k++) await r.playRace();

    // The same season again (same seed and run id), to know what the last races contain.
    const cfg = loadConfig(env);
    const season = new Season(cfg.season);
    const plans = Array.from({ length: RACES }, () => season.nextRace());
    const kept = plans.slice(-HISTORY_LIMIT);
    const size = r.known.size();
    assert.equal(size.races, HISTORY_LIMIT);
    assert.ok(
      size.arrivals <= kept.reduce((n, p) => n + p.truth.arrivals.length, 0),
      `arrivals kept: ${size.arrivals}`,
    );
    // Per timer at most: the segments spanned by the kept races plus the newest one.
    const cuts = plans.slice(-HISTORY_LIMIT - 1).reduce((n, p) => n + p.stats.powerCuts.length, 0);
    assert.ok(size.checkedSegments <= cfg.season.lofts * 2 + cuts, `checked segments kept: ${size.checkedSegments}`);
  });

  it('collects no oracle state with SIM_VERIFY off', async () => {
    const r = runner({ SIM_VERIFY: '0' });
    for (let k = 0; k < 50; k++) await r.playRace();
    assert.deepEqual(r.known.size(), { races: 0, arrivals: 0, checkedSegments: 0, links: 0 });
  });
});

describe('Knowledge.forget keeps what re-checks need', () => {
  it('gives the same expected results as never forgetting, for every race still tracked', () => {
    for (const seed of ['keep1', 'keep2', 'keep3']) {
      const cfg = loadConfig({ SIM_SEED: seed, SIM_RUN_ID: 'keep', SIM_CHAOS: '4' });
      const season = new Season(cfg.season);
      const pruned = new Knowledge();
      const full = new Knowledge();
      const tracked: RaceTruth[] = [];
      const all: RaceTruth[] = [];
      for (let k = 0; k < 150; k++) {
        const plan = season.nextRace();
        pruned.track(plan.truth);
        full.track(plan.truth);
        tracked.push(plan.truth);
        all.push(plan.truth);
        for (const send of plan.sends) {
          pruned.accept(send.meta);
          full.accept(send.meta);
        }
        for (const truth of tracked) {
          assert.deepEqual(expectedResults(truth, pruned), expectedResults(truth, full), `${seed} ${truth.raceId}`);
        }
        if (tracked.length > HISTORY_LIMIT) pruned.forget((tracked.shift() as RaceTruth).raceId);
      }
      assert.ok(full.size().checkedSegments > pruned.size().checkedSegments, 'something was pruned');
    }
  });
});
