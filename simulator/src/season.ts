// The simulated season: a club, its lofts, timers and birds, and one race after another.
//
// Pure and deterministic: given the same config (seed and run id) it plans the same events in
// the same order. It knows the ground truth (true times, which ring a bird really wears, which
// clock segment an arrival is in), returns it with every race for the self-check, and plans
// when each event is POSTed. Nothing here does I/O or waits; the runner does that.
//
// Time is simulated: races are a week apart, and each race has a "window" from an hour before
// the release until shortly after the last arrival. Everything a timer records happens inside
// a window. Events that are not delivered by the end of their window (a silent timer's backlog,
// a late ring_replaced, a judge who checks the clock only before the next race) are delivered
// in a later window, or when the season closes.

import type { Probabilities, SeasonConfig } from './config.ts';
import type { RaceEvent, Send, SendMeta, SimEvent, TimerEvent } from './events.ts';
import { Rng } from './prng.ts';
import { DAY, HOUR, MINUTE, SECOND, iso, toSecond } from './time.ts';

/** Release of the first race: Sunday 2026-04-05, around 06:00 UTC. */
export const SEASON_START_MS = Date.UTC(2026, 3, 5, 6, 0, 0);
const RACE_EVERY_MS = 7 * DAY;

// ---------------------------------------------------------------------------
// Ground truth handed to the self-check
// ---------------------------------------------------------------------------

/** An arrival event as the timer recorded it, with the truth behind it. */
export interface TruthArrival {
  timerId: string;
  seq: number;
  /** Clock segment (A-CLK-2): 0 before the first power_on, +1 at each power_on. */
  segment: number;
  /** The ring the bird wears (what the timer reads). */
  ring: string;
  /** When the bird really entered the loft. */
  trueMs: number;
  /** What the timer's clock showed. */
  clockMs: number;
}

export interface RaceTruth {
  index: number;
  raceId: string;
  releaseMs: number;
  entries: { ring: string; loft_id: string }[];
  distancesM: Record<string, number>;
  /** Every arrival recorded for this race, delivered or not. */
  arrivals: TruthArrival[];
}

export interface RaceStats {
  weather: number;
  weatherLabel: string;
  lofts: number;
  entered: number;
  /** Entered birds that came home. */
  home: number;
  /** Entered birds that got lost. */
  lost: number;
  /** Arrivals not recorded because the timer was off. */
  missed: number;
  /** Distinct events planned in this window (backlog from earlier windows included). */
  events: number;
  /** POSTs planned (events plus duplicate copies). */
  posts: number;
  duplicates: number;
  delayed: number;
  /** Events held back by a silent timer past the end of this window. */
  heldBack: number;
  /** Events from earlier windows flushed in this one. */
  flushed: number;
  /** Timer ids with a power cut. */
  powerCuts: string[];
  /** Timer ids silent past the end of the window. */
  silent: string[];
  clockChecks: number;
  /** Loft id of a cheating loft whose segment-0 clock was checked in this window. */
  cheatRevealed: string | undefined;
  ringsLost: number;
  ringReports: number;
  ringReportsForgotten: number;
  raceLate: boolean;
}

export interface RacePlan {
  truth: RaceTruth;
  windowStartMs: number;
  windowEndMs: number;
  /** POSTs in the order they are made, `at` non-decreasing. */
  sends: Send[];
  stats: RaceStats;
}

export interface ClosePlan {
  atMs: number;
  sends: Send[];
  flushed: number;
  clockChecks: number;
  ringReports: number;
}

// ---------------------------------------------------------------------------
// The club
// ---------------------------------------------------------------------------

export interface Bird {
  /** Rings in the order the bird wore them; the last one is the current ring. */
  rings: string[];
  /** The ring the club has on record (the newest replacement it was told about). */
  bookRing: string;
  /** Index of `bookRing` in `rings`: a report of an older replacement never moves the book back. */
  bookGeneration: number;
  loft: Loft;
  /** Metres per minute in calm weather. */
  baseSpeed: number;
  /** Probability of coming home in calm weather. */
  reliability: number;
}

export interface Loft {
  id: string;
  distanceM: number;
  timer: Timer;
  birds: Bird[];
}

export interface Timer {
  id: string;
  /** Last seq used. */
  seq: number;
  segment: number;
  /** clock - true time in the current segment. Non-zero in segment 0 only for a cheating loft. */
  offsetMs: number;
  /** Whether the judge has checked the clock in the current segment. */
  checked: boolean;
  /** Recorded events that a silent timer has not sent yet. */
  held: Emitted[];
}

interface Emitted {
  t: number;
  event: TimerEvent;
  meta: SendMeta;
}

interface RingReport {
  /** Index of the race window in which the owner sends it. */
  raceIndex: number;
  bird: Bird;
  oldRing: string;
  newRing: string;
  /** Index of `newRing` in the bird's `rings`: which replacement this is. */
  generation: number;
}

type Occurrence =
  | { t: number; kind: 'cut' }
  | { t: number; kind: 'restore' }
  | { t: number; kind: 'check' }
  | { t: number; kind: 'arrival'; ring: string };

const KIND_ORDER: Record<Occurrence['kind'], number> = { cut: 0, restore: 1, check: 2, arrival: 3 };

export class Season {
  readonly runId: string;
  readonly lofts: Loft[] = [];
  readonly birds: Bird[] = [];
  /** Loft whose clock is off from the start of the season, if any. */
  readonly cheatLoft: Loft | undefined;

  private readonly rng: Rng;
  private readonly p: Probabilities;
  private readonly cfg: SeasonConfig;
  /** Ring reports not sent yet, in the order the rings were lost. Never-sent ones are not kept. */
  private pendingReports: RingReport[] = [];
  /** Reports sent in the last race window; the club's book takes them in before the next race. */
  private sentReports: RingReport[] = [];
  private ringCounter = 0;
  private index = 0;
  private lastWindowEndMs = SEASON_START_MS;
  private closed = false;

  constructor(cfg: SeasonConfig) {
    this.cfg = cfg;
    this.runId = cfg.runId;
    this.p = cfg.p;
    this.rng = new Rng(cfg.seed);
    const rng = this.rng;

    for (let i = 1; i <= cfg.lofts; i++) {
      const timer: Timer = {
        id: `${this.runId}-timer${i}`,
        seq: rng.int(0, 999),
        segment: 0,
        offsetMs: 0, // brief: correct time until the first power cut
        checked: false,
        held: [],
      };
      const loft: Loft = { id: `${this.runId}-loft${i}`, distanceM: rng.int(60_000, 180_000), timer, birds: [] };
      const count = rng.int(cfg.birdsMin, cfg.birdsMax);
      for (let b = 0; b < count; b++) {
        const ring = this.newRing();
        const bird: Bird = {
          rings: [ring],
          bookRing: ring,
          bookGeneration: 0,
          loft,
          baseSpeed: rng.uniform(1050, 1350),
          reliability: rng.uniform(0.9, 0.99),
        };
        loft.birds.push(bird);
        this.birds.push(bird);
      }
      this.lofts.push(loft);
    }
    // Every club has one bird that keeps getting lost.
    rng.pick(this.birds).reliability = 0.6;

    // A "cheating" loft: its timer clock is off (behind, so its birds look faster) from the
    // start of the season. Only a judge's clock_check in segment 0 reveals it.
    if (rng.chance(this.p.cheatLoft)) {
      const loft = rng.pick(this.lofts);
      loft.timer.offsetMs = -(rng.int(2, 12) * MINUTE + rng.int(1, 59) * SECOND);
      this.cheatLoft = loft;
    }
  }

  get racesPlanned(): number {
    return this.index;
  }

  /** Ring reports the owners will still send (for tests: bounded, not the whole history). */
  get pendingRingReports(): number {
    return this.pendingReports.length;
  }

  /** Plans the next race: the club's race event, what the timers record, and when it is sent. */
  nextRace(): RacePlan {
    if (this.closed) throw new Error('season is closed');
    const rng = this.rng;
    const p = this.p;
    const k = this.index++;
    const raceId = `${this.runId}-race${String(k + 1).padStart(3, '0')}`;
    const releaseMs = SEASON_START_MS + k * RACE_EVERY_MS + rng.int(0, 18) * 5 * MINUTE;
    const windowStartMs = releaseMs - HOUR;

    const stats: RaceStats = {
      weather: 1,
      weatherLabel: 'calm',
      lofts: this.lofts.length,
      entered: 0,
      home: 0,
      lost: 0,
      missed: 0,
      events: 0,
      posts: 0,
      duplicates: 0,
      delayed: 0,
      heldBack: 0,
      flushed: 0,
      powerCuts: [],
      silent: [],
      clockChecks: 0,
      cheatRevealed: undefined,
      ringsLost: 0,
      ringReports: 0,
      ringReportsForgotten: 0,
      raceLate: false,
    };

    // Between races: rings get lost (brief: never during a race).
    if (k > 0) {
      for (const bird of this.birds) {
        if (rng.chance(p.ringLoss)) this.loseRing(bird, k, stats);
      }
    }
    // The club's book knows every replacement reported in an earlier race, each taken in once.
    // A late report of an older replacement does not move the book back to an older ring.
    for (const r of this.sentReports) {
      if (r.generation > r.bird.bookGeneration) {
        r.bird.bookRing = r.newRing;
        r.bird.bookGeneration = r.generation;
      }
    }
    this.sentReports = [];

    // Weather scales every bird's speed in this race; a headwind also doubles the losses.
    const weather = Math.min(1.2, Math.max(0.7, rng.normal(1, 0.1)));
    stats.weather = weather;
    stats.weatherLabel = weather < 0.88 ? 'headwind' : weather > 1.08 ? 'tailwind' : 'calm';
    const lossFactor = stats.weatherLabel === 'headwind' ? 2 : 1;

    // Entries: a subset of the birds. The club enters a bird under the ring it reads at
    // basketing, or under the ring in its book (possibly an old one whose replacement it has
    // not been told about, or that the owner never reported).
    const entered = new Set<Bird>();
    for (const bird of this.birds) if (rng.chance(this.cfg.entryRate)) entered.add(bird);
    if (entered.size === 0) entered.add(rng.pick(this.birds));
    const entries: RaceEvent['entries'] = [];
    for (const bird of this.birds) {
      if (!entered.has(bird)) continue;
      const ring = rng.chance(p.entryOldRing) ? bird.bookRing : current(bird);
      entries.push({ ring, loft_id: bird.loft.id });
    }
    stats.entered = entries.length;
    const distancesM: Record<string, number> = {};
    for (const loft of this.lofts) distancesM[loft.id] = loft.distanceM;

    // What happens at each loft: arrivals first (they define the end of the window).
    const occurrences = new Map<Loft, Occurrence[]>();
    let lastMs = releaseMs + 30 * MINUTE;
    for (const loft of this.lofts) {
      const list: Occurrence[] = [];
      const finishes: number[] = [];
      for (const bird of loft.birds) {
        if (!entered.has(bird)) continue;
        if (rng.chance(p.preRelease)) {
          // Recorded before the release; A-RACE-4 ignores it.
          list.push({ t: releaseMs - rng.int(5, 55) * MINUTE, kind: 'arrival', ring: current(bird) });
        }
        if (rng.chance((1 - bird.reliability) * lossFactor)) {
          stats.lost++;
          continue;
        }
        stats.home++;
        const speed = bird.baseSpeed * weather * Math.min(1.15, Math.max(0.85, rng.normal(1, 0.04)));
        let t = releaseMs + Math.max(MINUTE, toSecond((loft.distanceM / speed) * MINUTE));
        // Loft-mates often drop in together: same second, same distance, so a tie on speed.
        if (finishes.length > 0 && rng.chance(p.flock)) t = rng.pick(finishes);
        finishes.push(t);
        list.push({ t, kind: 'arrival', ring: current(bird) });
        if (rng.chance(p.repeatArrival)) {
          list.push({ t: t + rng.int(1, 40) * MINUTE + rng.int(0, 59) * SECOND, kind: 'arrival', ring: current(bird) });
        }
      }
      for (const o of list) lastMs = Math.max(lastMs, o.t);
      occurrences.set(loft, list);
    }
    const windowEndMs = lastMs + 15 * MINUTE;
    const inWindow = () => windowStartMs + rng.int(1, (windowEndMs - windowStartMs) / SECOND - 1) * SECOND;

    // Birds that are not entered still go in and out of their lofts; the timer records them.
    for (const loft of this.lofts) {
      const list = occurrences.get(loft) as Occurrence[];
      for (const bird of loft.birds) {
        if (entered.has(bird) || !rng.chance(p.visitor)) continue;
        for (let n = rng.int(1, 2); n > 0; n--) list.push({ t: inWindow(), kind: 'arrival', ring: current(bird) });
      }
    }

    // Clocks: judge visits and power cuts.
    for (const loft of this.lofts) {
      const timer = loft.timer;
      const list = occurrences.get(loft) as Occurrence[];
      if (needsCheck(timer)) {
        if (timer.segment > 0) {
          // A reset clock from an earlier race: the judge checks it before this race (or not).
          if (!rng.chance(p.checkSkip)) list.push({ t: windowStartMs + rng.int(1, 20) * MINUTE, kind: 'check' });
        } else if (rng.chance(p.cheatReveal)) {
          list.push({ t: inWindow(), kind: 'check' });
        }
      }
      if (rng.chance(p.routineCheck)) list.push({ t: inWindow(), kind: 'check' });

      if (rng.chance(p.powerCut)) {
        const cut = toSecond(rng.uniform(releaseMs - 30 * MINUTE, windowEndMs - 20 * MINUTE));
        const restore = cut + rng.int(1, 15) * MINUTE + rng.int(0, 59) * SECOND;
        // A check that would fall while the timer is off happens just after power returns.
        for (const o of list) if (o.kind === 'check' && o.t >= cut && o.t < restore) o.t = restore + MINUTE;
        list.push({ t: cut, kind: 'cut' }, { t: restore, kind: 'restore' });
        // The judge comes later: in this window, or before a later race (see needsCheck).
        const check = restore + rng.int(10, 300) * MINUTE;
        if (check < windowEndMs) list.push({ t: check, kind: 'check' });
        stats.powerCuts.push(timer.id);
      }
    }

    // Record: walk each timer's occurrences in true-time order, assigning seq and clock.
    const arrivals: RaceTruth['arrivals'] = [];
    const emittedByTimer = new Map<Timer, Emitted[]>();
    for (const loft of this.lofts) {
      const timer = loft.timer;
      const list = (occurrences.get(loft) as Occurrence[]).sort(
        (a, b) => a.t - b.t || KIND_ORDER[a.kind] - KIND_ORDER[b.kind],
      );
      const emitted: Emitted[] = [];
      let off = false;
      for (const o of list) {
        if (o.kind === 'cut') {
          off = true;
        } else if (o.kind === 'restore') {
          off = false;
          const reset = this.arbitraryClock();
          timer.segment++;
          timer.checked = false;
          timer.offsetMs = reset - o.t;
          emitted.push(this.emit(timer, o.t, { type: 'power_on', timer_id: timer.id, seq: 0, clock: iso(reset) }));
        } else if (off) {
          if (o.kind === 'arrival') stats.missed++;
        } else if (o.kind === 'check') {
          if (timer.segment === 0 && timer.offsetMs !== 0) stats.cheatRevealed = loft.id;
          timer.checked = true;
          stats.clockChecks++;
          emitted.push(
            this.emit(timer, o.t, {
              type: 'clock_check',
              timer_id: timer.id,
              seq: 0,
              clock: iso(o.t + timer.offsetMs),
              true_time: iso(o.t),
            }),
          );
        } else {
          const e = this.emit(timer, o.t, {
            type: 'arrival',
            timer_id: timer.id,
            seq: 0,
            race_id: raceId,
            ring: o.ring,
            clock: iso(o.t + timer.offsetMs),
          });
          emitted.push(e);
          arrivals.push({
            timerId: timer.id,
            seq: e.event.seq,
            segment: timer.segment,
            ring: o.ring,
            trueMs: o.t,
            clockMs: o.t + timer.offsetMs,
          });
        }
      }
      emittedByTimer.set(timer, emitted);
    }

    // Delivery plan.
    const sends: Send[] = [];
    const deliver = (at: number, event: SimEvent, meta: SendMeta) => {
      const first = Math.min(at, windowEndMs);
      sends.push({ at: first, event, meta, copy: false });
      stats.events++;
      if (rng.chance(p.duplicate)) {
        sends.push({ at: Math.min(first + rng.int(5, 600) * SECOND, windowEndMs), event, meta, copy: true });
        stats.duplicates++;
      }
    };

    // The race event: before the release, or (rarely) late, after some arrivals were sent.
    const raceEvent: RaceEvent = { type: 'race', race_id: raceId, release_at: iso(releaseMs), entries, distances_m: distancesM };
    stats.raceLate = rng.chance(p.raceLate);
    const raceAt = stats.raceLate
      ? releaseMs + rng.int(30, 120) * MINUTE
      : windowStartMs + rng.int(0, 10) * MINUTE;
    deliver(raceAt, raceEvent, { kind: 'race', raceId });

    for (const loft of this.lofts) {
      const timer = loft.timer;
      // A backlog from an earlier window goes out first, all together in random order.
      const flushAt = windowStartMs + rng.int(0, 300) * SECOND;
      for (const h of rng.shuffle(timer.held.splice(0))) {
        deliver(flushAt + rng.int(0, 120) * SECOND, h.event, h.meta);
        stats.flushed++;
      }
      // Silent: everything from s1 on waits until s2. If s2 is past the window, the backlog
      // stays held, so what the app has of this timer is always a seq prefix (see README).
      let s1 = Infinity;
      let s2 = Infinity;
      if (rng.chance(p.silent)) {
        s1 = toSecond(rng.uniform(windowStartMs + 10 * MINUTE, windowEndMs));
        s2 = s1 + rng.int(60, 360) * MINUTE;
        if (s2 >= windowEndMs) stats.silent.push(timer.id);
      }
      const backlog: Emitted[] = [];
      for (const e of emittedByTimer.get(timer) as Emitted[]) {
        if (e.t >= s1 && e.t < s2) {
          if (s2 < windowEndMs) backlog.push(e);
          else {
            timer.held.push(e);
            stats.heldBack++;
          }
        } else if (rng.chance(p.reorder)) {
          deliver(e.t + rng.int(60, 90 * 60) * SECOND, e.event, e.meta);
          stats.delayed++;
        } else {
          deliver(e.t + rng.int(0, 20) * SECOND, e.event, e.meta);
        }
      }
      for (const e of rng.shuffle(backlog)) deliver(s2 + rng.int(0, 120) * SECOND, e.event, e.meta);
    }

    // Ring replacements the owners send during this race.
    const stillPending: RingReport[] = [];
    for (const r of this.pendingReports) {
      if (r.raceIndex !== k) {
        stillPending.push(r);
        continue;
      }
      deliver(inWindow(), ringEvent(r), { kind: 'ring', oldRing: r.oldRing, newRing: r.newRing });
      stats.ringReports++;
      this.sentReports.push(r);
    }
    this.pendingReports = stillPending;

    stats.posts = sends.length;
    this.lastWindowEndMs = windowEndMs;
    return {
      truth: { index: k, raceId, releaseMs, entries, distancesM, arrivals },
      windowStartMs,
      windowEndMs,
      sends: sortSends(sends),
      stats,
    };
  }

  /**
   * Ends the season (used with SIM_RACES): silent timers send their backlog, the judge checks
   * every clock that still needs it, and owners send the late replacements they did not forget.
   */
  close(): ClosePlan {
    if (this.closed) throw new Error('season is closed');
    this.closed = true;
    const rng = this.rng;
    const atMs = this.lastWindowEndMs + DAY;
    const sends: Send[] = [];
    let flushed = 0;
    let clockChecks = 0;
    let ringReports = 0;
    const add = (at: number, event: SimEvent, meta: SendMeta) => sends.push({ at, event, meta, copy: false });
    for (const loft of this.lofts) {
      const timer = loft.timer;
      for (const h of rng.shuffle(timer.held.splice(0))) {
        add(atMs + rng.int(0, 120) * SECOND, h.event, h.meta);
        flushed++;
      }
      if (needsCheck(timer)) {
        const t = atMs + 10 * MINUTE;
        timer.checked = true;
        const e = this.emit(timer, t, {
          type: 'clock_check',
          timer_id: timer.id,
          seq: 0,
          clock: iso(t + timer.offsetMs),
          true_time: iso(t),
        });
        add(t, e.event, e.meta);
        clockChecks++;
      }
    }
    // Every pending report is for a race that was never played (raceIndex >= this.index).
    for (const r of this.pendingReports.splice(0)) {
      add(atMs + rng.int(0, 600) * SECOND, ringEvent(r), { kind: 'ring', oldRing: r.oldRing, newRing: r.newRing });
      ringReports++;
    }
    return { atMs, sends: sortSends(sends), flushed, clockChecks, ringReports };
  }

  /** Assigns the next seq (strictly increasing; sometimes with a gap) and the meta. */
  private emit(timer: Timer, t: number, event: TimerEvent): Emitted {
    timer.seq += this.rng.chance(this.p.seqGap) ? this.rng.int(2, 5) : 1;
    event.seq = timer.seq;
    return {
      t,
      event,
      meta: {
        kind: 'timer',
        type: event.type,
        timerId: timer.id,
        seq: timer.seq,
        raceId: event.type === 'arrival' ? event.race_id : null,
        segment: timer.segment,
        recordedMs: t,
      },
    };
  }

  /** The value a clock resets to: a factory default or anything at all. Whole seconds. */
  private arbitraryClock(): number {
    const rng = this.rng;
    if (rng.chance(0.5)) return Date.UTC(2000, 0, 1) + rng.int(0, 3600) * SECOND;
    return Date.UTC(rng.int(2015, 2035), rng.int(0, 11), rng.int(1, 28), rng.int(0, 23), rng.int(0, 59), rng.int(0, 59));
  }

  private newRing(): string {
    this.ringCounter++;
    return `UA-26-${this.runId.toUpperCase()}-${String(this.ringCounter).padStart(4, '0')}`;
  }

  private loseRing(bird: Bird, k: number, stats: RaceStats): void {
    const oldRing = current(bird);
    const newRing = this.newRing();
    bird.rings.push(newRing);
    stats.ringsLost++;
    if (this.rng.chance(this.p.ringReportForget)) {
      stats.ringReportsForgotten++; // never sent, so nothing to keep
      return;
    }
    const raceIndex = this.rng.chance(this.p.ringReportLate) ? k + this.rng.int(1, 3) : k;
    this.pendingReports.push({ raceIndex, bird, oldRing, newRing, generation: bird.rings.length - 1 });
  }
}

function current(bird: Bird): string {
  return bird.rings[bird.rings.length - 1] as string;
}

/** A reset clock (any segment after a power_on) or a cheating clock without a check. */
function needsCheck(timer: Timer): boolean {
  return !timer.checked && (timer.segment > 0 || timer.offsetMs !== 0);
}

function ringEvent(r: RingReport): SimEvent {
  return { type: 'ring_replaced', old_ring: r.oldRing, new_ring: r.newRing };
}

/** Stable sort by send time. */
function sortSends(sends: Send[]): Send[] {
  return sends.map((s, i) => ({ s, i })).sort((a, b) => a.s.at - b.s.at || a.i - b.i).map(({ s }) => s);
}
