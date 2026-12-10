import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadConfig } from '../src/config.ts';
import type { SeasonConfig } from '../src/config.ts';
import type { Send, SimEvent } from '../src/events.ts';
import { timerKey } from '../src/events.ts';
import { Season } from '../src/season.ts';
import type { ClosePlan, RacePlan } from '../src/season.ts';

const RACES = 40;

function seasonConfig(env: Record<string, string>): SeasonConfig {
  return loadConfig({ SIM_SEED: 'test', SIM_RUN_ID: 'run1', ...env }).season;
}

function play(cfg: SeasonConfig, races = RACES): { season: Season; plans: RacePlan[]; close: ClosePlan } {
  const season = new Season(cfg);
  const plans = Array.from({ length: races }, () => season.nextRace());
  return { season, plans, close: season.close() };
}

function allSends(plans: RacePlan[], close: ClosePlan): Send[] {
  return [...plans.flatMap((p) => p.sends), ...close.sends];
}

// The rules the app validates with (ASSUMPTIONS.md A-IN-4, A-IN-4a, A-IN-5), restated here,
// not imported: the simulator never imports app code.
const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/;
function isTimestamp(v: unknown): boolean {
  if (typeof v !== 'string') return false;
  const m = ISO.exec(v);
  if (!m) return false;
  const [, y, mo, d, h, mi, s] = m.map(Number) as number[];
  const date = new Date(Date.UTC(y as number, (mo as number) - 1, d, h, mi, s));
  return date.getUTCMonth() === (mo as number) - 1 && date.getUTCDate() === d && (h as number) < 24 && (s as number) < 60;
}
const isId = (v: unknown) => (typeof v === 'string' && v.length > 0) || Number.isSafeInteger(v);
const isSeq = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;

function problems(e: SimEvent): string[] {
  const out: string[] = [];
  const need = (ok: boolean, what: string) => ok || out.push(what);
  const r = e as unknown as Record<string, unknown>;
  switch (e.type) {
    case 'race': {
      need(isId(r.race_id), 'race_id');
      need(isTimestamp(r.release_at), 'release_at');
      need(Array.isArray(r.entries), 'entries');
      for (const en of e.entries) need(isId(en.ring) && isId(en.loft_id), 'entry');
      need(typeof r.distances_m === 'object' && r.distances_m !== null, 'distances_m');
      for (const d of Object.values(e.distances_m)) need(typeof d === 'number' && d > 0, 'distance');
      break;
    }
    case 'arrival':
      need(isId(r.timer_id) && isSeq(r.seq) && isId(r.race_id) && isId(r.ring) && isTimestamp(r.clock), 'arrival');
      break;
    case 'power_on':
      need(isId(r.timer_id) && isSeq(r.seq) && isTimestamp(r.clock), 'power_on');
      break;
    case 'clock_check':
      need(isId(r.timer_id) && isSeq(r.seq) && isTimestamp(r.clock) && isTimestamp(r.true_time), 'clock_check');
      break;
    case 'ring_replaced':
      need(isId(r.old_ring) && isId(r.new_ring), 'ring_replaced');
      break;
    default:
      out.push(`unknown type ${(e as { type: unknown }).type}`);
  }
  return out;
}

// Default settings and a stressed one, so every failure path is exercised.
const PROFILES = {
  default: seasonConfig({}),
  chaos: seasonConfig({ SIM_SEED: 'stress', SIM_CHAOS: '4' }),
};

for (const [name, cfg] of Object.entries(PROFILES)) {
  describe(`season (${name})`, () => {
    const { season, plans, close } = play(cfg);
    const sends = allSends(plans, close);
    const originals = sends.filter((s) => !s.copy);

    it('produces only events the app accepts', () => {
      for (const s of sends) assert.deepEqual(problems(s.event), [], JSON.stringify(s.event));
    });

    it('gives each timer strictly increasing seq in recording order, (timer_id, seq) unique', () => {
      // Sorted by seq, every timer's events must be in the order the timer recorded them.
      const byTimer = new Map<string, { seq: number; recordedMs: number; type: string }[]>();
      for (const s of originals) {
        if (s.meta.kind !== 'timer') continue;
        const list = byTimer.get(s.meta.timerId) ?? [];
        list.push(s.meta);
        byTimer.set(s.meta.timerId, list);
      }
      assert.equal(byTimer.size, cfg.lofts);
      for (const [timer, events] of byTimer) {
        events.sort((a, b) => a.seq - b.seq);
        for (let i = 1; i < events.length; i++) {
          const [prev, cur] = [events[i - 1], events[i]] as [(typeof events)[0], (typeof events)[0]];
          assert.ok(cur.seq > prev.seq, `${timer}: seq ${cur.seq} repeats`);
          assert.ok(cur.recordedMs >= prev.recordedMs, `${timer}: seq ${cur.seq} recorded before seq ${prev.seq}`);
        }
        assert.ok(events.some((e) => e.type === 'arrival'));
      }
      const seen = new Map<string, string>();
      for (const s of originals) {
        if (s.meta.kind !== 'timer') continue;
        const key = timerKey(s.meta.timerId, s.meta.seq);
        const body = JSON.stringify(s.event);
        assert.ok(!seen.has(key), `(timer_id, seq) reused: ${key}`);
        seen.set(key, body);
      }
      // Copies are byte-identical to their original (a retry, not a new event).
      for (const s of sends.filter((x) => x.copy && x.meta.kind === 'timer')) {
        if (s.meta.kind !== 'timer') continue;
        assert.equal(JSON.stringify(s.event), seen.get(timerKey(s.meta.timerId, s.meta.seq)));
      }
    });

    it('records timer clocks consistently with the truth', () => {
      for (const plan of plans) {
        for (const a of plan.truth.arrivals) {
          const send = originals.find(
            (s) => s.meta.kind === 'timer' && s.meta.timerId === a.timerId && s.meta.seq === a.seq,
          );
          assert.ok(send, `arrival ${a.timerId}#${a.seq} is sent`);
          assert.equal(Date.parse((send.event as { clock: string }).clock), a.clockMs);
        }
      }
    });

    it('uses unique race ids and rings, all prefixed by the run id', () => {
      const raceIds = plans.map((p) => p.truth.raceId);
      assert.equal(new Set(raceIds).size, raceIds.length);
      const ringOwner = new Map<string, number>();
      season.birds.forEach((b, i) => {
        for (const r of b.rings) {
          assert.ok(!ringOwner.has(r), `ring ${r} on two birds`);
          ringOwner.set(r, i);
          assert.ok(r.includes('RUN1'), r);
        }
      });
      for (const id of [...raceIds, ...season.lofts.map((l) => l.id), ...season.lofts.map((l) => l.timer.id)]) {
        assert.ok(id.startsWith('run1-'), id);
      }
    });

    it('keeps what was delivered of each timer a seq prefix at the end of every window', () => {
      // Every timer event (arrival, power_on, clock_check) is sent at some point, the close
      // included, and its meta says when the timer recorded it. So what a timer had recorded by
      // the end of a window is known from recording times, also for events held back then.
      const recorded = new Map<string, { timerId: string; seq: number; recordedMs: number; type: string }>();
      let heldNonArrivals = 0;
      for (const s of sends) {
        if (s.meta.kind === 'timer') recorded.set(timerKey(s.meta.timerId, s.meta.seq), s.meta);
      }
      const delivered = new Set<string>();
      for (const plan of plans) {
        for (const s of plan.sends) if (s.meta.kind === 'timer') delivered.add(timerKey(s.meta.timerId, s.meta.seq));
        const byTimer = new Map<string, number[]>();
        for (const e of recorded.values()) {
          if (e.recordedMs > plan.windowEndMs) continue;
          const list = byTimer.get(e.timerId) ?? [];
          list.push(e.seq);
          byTimer.set(e.timerId, list);
        }
        for (const e of recorded.values()) {
          const key = timerKey(e.timerId, e.seq);
          if (e.recordedMs <= plan.windowEndMs && !delivered.has(key) && e.type !== 'arrival') heldNonArrivals++;
        }
        for (const [timer, seqs] of byTimer) {
          const sorted = seqs.sort((a, b) => a - b);
          const firstMissing = sorted.findIndex((q) => !delivered.has(timerKey(timer, q)));
          if (firstMissing === -1) continue;
          const later = sorted.slice(firstMissing).filter((q) => delivered.has(timerKey(timer, q)));
          assert.deepEqual(
            later,
            [],
            `${plan.truth.raceId} ${timer}: delivered after an undelivered seq ${sorted[firstMissing]}`,
          );
        }
      }
      // After close, everything is delivered.
      for (const s of close.sends) if (s.meta.kind === 'timer') delivered.add(timerKey(s.meta.timerId, s.meta.seq));
      for (const key of recorded.keys()) assert.ok(delivered.has(key), key);
      // Under chaos the check covers what the old one missed: power_on/clock_check held past a window.
      if (name === 'chaos') assert.ok(heldNonArrivals > 0, 'a power_on or clock_check was held past its window');
    });

    it('sends each race event and plans sends in time order', () => {
      for (const plan of plans) {
        assert.ok(plan.sends.some((s) => s.meta.kind === 'race' && s.meta.raceId === plan.truth.raceId));
        for (let i = 1; i < plan.sends.length; i++) {
          assert.ok((plan.sends[i] as Send).at >= (plan.sends[i - 1] as Send).at);
        }
        assert.ok(plan.sends.every((s) => s.at <= plan.windowEndMs));
      }
    });
  });
}

describe('season determinism and isolation', () => {
  it('replays exactly from the seed', () => {
    const a = play(seasonConfig({ SIM_SEED: 'replay' }), 15);
    const b = play(seasonConfig({ SIM_SEED: 'replay' }), 15);
    assert.deepEqual(allSends(a.plans, a.close), allSends(b.plans, b.close));
  });

  it('differs for another seed', () => {
    const a = play(seasonConfig({ SIM_SEED: 'one' }), 3);
    const b = play(seasonConfig({ SIM_SEED: 'two' }), 3);
    assert.notDeepEqual(allSends(a.plans, a.close), allSends(b.plans, b.close));
  });

  it('shares no id between two runs, even with the same seed', () => {
    const ids = (runId: string) => {
      const { plans, close } = play(seasonConfig({ SIM_SEED: 'same', SIM_RUN_ID: runId }), 10);
      const set = new Set<string>();
      for (const s of allSends(plans, close)) {
        const e = s.event as unknown as Record<string, unknown>;
        for (const key of ['race_id', 'timer_id', 'ring', 'old_ring', 'new_ring']) if (typeof e[key] === 'string') set.add(e[key]);
        if (s.event.type === 'race') for (const en of s.event.entries) set.add(en.ring);
      }
      return set;
    };
    const a = ids('first');
    const b = ids('second');
    assert.deepEqual([...a].filter((x) => b.has(x)), []);
  });

  it('exercises the failure paths under chaos', () => {
    const { plans, close } = play(PROFILES.chaos);
    const total = (f: (p: RacePlan) => number) => plans.reduce((n, p) => n + f(p), 0);
    assert.ok(total((p) => p.stats.duplicates) > 0, 'duplicates');
    assert.ok(total((p) => p.stats.delayed) > 0, 'reordering');
    assert.ok(total((p) => p.stats.powerCuts.length) > 0, 'power cuts');
    assert.ok(total((p) => p.stats.heldBack) > 0, 'backlog held past a window');
    assert.ok(total((p) => p.stats.ringsLost) > 0, 'ring losses');
    assert.ok(total((p) => p.stats.ringReportsForgotten) > 0, 'forgotten replacements');
    assert.ok(total((p) => (p.stats.raceLate ? 1 : 0)) > 0, 'late race events');
    assert.ok(total((p) => p.stats.lost) > 0, 'lost birds');
    assert.ok(close.sends.length > 0, 'something left for the close');
  });
});

describe('ring reports and the club book (A-SIM-5)', () => {
  // Every bird loses a ring before every race and every report is 1-3 races late, so reports of
  // one bird's replacements often arrive out of order.
  const cfg = seasonConfig({
    SIM_SEED: 'rings',
    SIM_P_RING_LOSS: '1',
    SIM_P_RING_REPORT_LATE: '1',
    SIM_P_RING_REPORT_FORGET: '0.3',
  });

  it('keeps only pending reports, and a late older report never moves the book back', () => {
    const season = new Season(cfg);
    const birdOf = new Map<string, (typeof season.birds)[number]>();
    /** Highest replacement generation reported so far, per bird. */
    const reported = new Map<(typeof season.birds)[number], number>();
    let outOfOrder = 0;
    for (let k = 0; k < 120; k++) {
      const plan = season.nextRace();
      // Before this race the book took in every report sent in earlier races: the newest one.
      for (const bird of season.birds) {
        const generation = reported.get(bird) ?? 0;
        assert.equal(bird.bookRing, bird.rings[generation], `race ${k}`);
        assert.equal(bird.bookGeneration, generation);
      }
      for (const bird of season.birds) for (const ring of bird.rings) birdOf.set(ring, bird);
      for (const s of plan.sends) {
        if (s.meta.kind !== 'ring' || s.copy) continue;
        const bird = birdOf.get(s.meta.newRing);
        assert.ok(bird);
        const generation = bird.rings.indexOf(s.meta.newRing);
        if (generation < (reported.get(bird) ?? 0)) outOfOrder++;
        reported.set(bird, Math.max(reported.get(bird) ?? 0, generation));
      }
      // Reports are sent at most 3 races after the loss, one loss per bird per race.
      assert.ok(season.pendingRingReports <= season.birds.length * 3, `pending ${season.pendingRingReports}`);
    }
    assert.ok(outOfOrder > 0, 'some older replacement was reported after a newer one');
  });

  it('sends every pending report at the close and none after', () => {
    const { season, close } = play(cfg, 20);
    assert.equal(season.pendingRingReports, 0);
    assert.ok(close.ringReports > 0);
  });
});
