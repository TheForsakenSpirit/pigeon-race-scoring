// Plays the season in (compressed) real time: POSTs each race's events on schedule, then checks
// the app's results against the oracle and logs one summary line per race.

import { isDeepStrictEqual } from 'node:util';
import type { Client } from './client.ts';
import type { Config } from './config.ts';
import type { Send } from './events.ts';
import { Knowledge, diffResults, expectedResults } from './expected.ts';
import type { ResultRow } from './expected.ts';
import type { RacePlan, RaceTruth, Season } from './season.ts';
import { MINUTE, SECOND, shortTime } from './time.ts';

export interface RunnerDeps {
  client: Client;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  log: (line: string) => void;
}

export interface RunSummary {
  races: number;
  /** Results compared (a race can be compared again after late events change it). */
  checks: number;
  mismatches: number;
  /** Events the app rejected with 4xx. */
  rejected: number;
}

interface Tracked {
  truth: RaceTruth;
  /** Expected rows at the last comparison; undefined before the first one. */
  lastExpected: ResultRow[] | undefined;
}

/**
 * Whether a finished run passed: every result matched, no event was rejected, and, if results
 * were verified, at least one was actually compared (a verified run that checked nothing proves
 * nothing, so it fails rather than passing silently).
 */
export function runPassed(summary: RunSummary, cfg: Pick<Config, 'verify'>): boolean {
  return summary.mismatches === 0 && summary.rejected === 0 && (!cfg.verify || summary.checks > 0);
}

/** Races kept for re-checking when late events arrive. Unlimited when SIM_RACES is set. */
export const HISTORY_LIMIT = 30;

export class Runner {
  private readonly cfg: Config;
  private readonly season: Season;
  private readonly deps: RunnerDeps;
  /** What the app has accepted; only filled with SIM_VERIFY on. */
  readonly known = new Knowledge();
  /** Races checked again when late events arrive; only kept with SIM_VERIFY on. */
  private readonly history: Tracked[] = [];
  private readonly summary: RunSummary = { races: 0, checks: 0, mismatches: 0, rejected: 0 };

  constructor(cfg: Config, season: Season, deps: RunnerDeps) {
    this.cfg = cfg;
    this.season = season;
    this.deps = deps;
  }

  async run(): Promise<RunSummary> {
    const { now, sleep } = this.deps;
    const { races, raceIntervalMs, timeScale } = this.cfg;
    this.logStart();

    for (let k = 0; races === 0 || k < races; k++) {
      const startedAt = now();
      await this.playRace(startedAt);
      if (timeScale > 0 && (races === 0 || k + 1 < races)) {
        await sleep(Math.max(0, startedAt + raceIntervalMs - now()));
      }
    }

    if (races > 0) await this.closeSeason();
    return this.summary;
  }

  /** Plans one race, sends its events, checks it and re-checks earlier races. */
  async playRace(startedAt: number = this.deps.now()): Promise<void> {
    const { verify, races } = this.cfg;
    const plan = this.season.nextRace();
    if (verify) {
      this.known.track(plan.truth);
      this.history.push({ truth: plan.truth, lastExpected: undefined });
    }
    await this.deliver(plan.sends, plan.windowStartMs, startedAt);
    this.summary.races++;

    const verdict = verify ? await this.check(this.history.at(-1) as Tracked) : 'verify off';
    this.deps.log(`${this.describeRace(plan, races)} | ${verdict}`);
    if (!verify) return;
    await this.recheckEarlier();
    // An endless run keeps only the last HISTORY_LIMIT races, and forgets what the app accepted
    // for older ones, so memory stays bounded.
    if (races === 0 && this.history.length > HISTORY_LIMIT) {
      const expired = this.history.shift() as Tracked;
      this.known.forget(expired.truth.raceId);
    }
  }

  /** SIM_RACES: deliver everything still outstanding and compare every race one last time. */
  private async closeSeason(): Promise<void> {
    const { log } = this.deps;
    const close = this.season.close();
    await this.deliver(close.sends, close.atMs, this.deps.now(), false);
    log(
      `season closed: ${close.flushed} backlog events flushed, ${close.clockChecks} final clock checks, ` +
        `${close.ringReports} late ring reports`,
    );
    if (this.cfg.verify) {
      for (const tracked of this.history) {
        const verdict = await this.check(tracked);
        log(`  final ${tracked.truth.raceId}: ${verdict}`);
      }
    }
    const s = this.summary;
    const noChecks = this.cfg.verify && s.checks === 0 ? ' (verify on but no result was checked)' : '';
    log(
      `done: ${s.races} races, ${s.checks} result checks, ${s.mismatches} MISMATCH, ${s.rejected} events rejected` +
        ` -> ${runPassed(s, this.cfg) ? 'OK' : `FAILED${noChecks}`}`,
    );
  }

  /** POSTs in order; with a time scale, each one waits for its simulated time. */
  private async deliver(sends: readonly Send[], simStartMs: number, realStartMs: number, paced = true): Promise<void> {
    const { client, log, now, sleep } = this.deps;
    for (const send of sends) {
      if (paced && this.cfg.timeScale > 0) {
        const due = realStartMs + (send.at - simStartMs) / this.cfg.timeScale;
        const wait = due - now();
        if (wait > 0) await sleep(wait);
      }
      const outcome = await client.post(send.event);
      if (outcome.ok) {
        if (this.cfg.verify) this.known.accept(send.meta);
        if (this.cfg.logEvents) log(`  POST ${describeEvent(send)} -> ${outcome.status}`);
      } else {
        // A 4xx means the simulator produced an event the app considers unusable: a bug here.
        this.summary.rejected++;
        log(`REJECTED ${outcome.status} ${outcome.body} for ${JSON.stringify(send.event)}`);
      }
    }
  }

  /** Compares the app's results for one race with the oracle; returns the verdict for the log. */
  private async check(tracked: Tracked): Promise<string> {
    const expected = expectedResults(tracked.truth, this.known);
    if (expected === undefined) return 'race event not accepted, nothing to check';
    tracked.lastExpected = expected;
    this.summary.checks++;
    const actual = await this.deps.client.results(tracked.truth.raceId);
    if (!actual.ok) {
      this.summary.mismatches++;
      return `MISMATCH: GET results -> ${actual.status} ${actual.body}`;
    }
    if (isDeepStrictEqual(expected, actual.rows)) {
      const top = expected[0];
      return `MATCH ${expected.length} rows${top ? `, top ${top.ring} ${top.speed_m_per_min} m/min` : ''}`;
    }
    this.summary.mismatches++;
    const diff = diffResults(expected, actual.rows).map((l) => `\n    ${l}`).join('');
    return `MISMATCH (expected ${expected.length} rows, got ${actual.rows.length})${diff}`;
  }

  /** Late events (a clock_check, a ring_replaced, a backlog) can change earlier races. */
  private async recheckEarlier(): Promise<void> {
    for (const tracked of this.history.slice(0, -1)) {
      const before = tracked.lastExpected;
      const expected = expectedResults(tracked.truth, this.known);
      if (expected === undefined || isDeepStrictEqual(before, expected)) continue;
      const verdict = await this.check(tracked);
      const was = before === undefined ? 'not checked' : `${before.length} rows`;
      this.deps.log(`  re-check ${tracked.truth.raceId} after late events (was ${was}): ${verdict}`);
    }
  }

  private logStart(): void {
    const { season, cfg } = this;
    const birds = season.lofts.reduce((n, l) => n + l.birds.length, 0);
    const lofts = season.lofts.map((l) => `${l.id.split('-').pop()} ${(l.distanceM / 1000).toFixed(1)}km/${l.birds.length}`);
    const cheat = season.cheatLoft;
    this.deps.log(
      `simulator run=${season.runId} seed=${cfg.season.seed} -> ${cfg.baseUrl} | ` +
        `${cfg.races === 0 ? 'races: unlimited' : `races: ${cfg.races}`}, every ${cfg.raceIntervalMs / 1000}s, ` +
        `time x${cfg.timeScale || 'max'}, verify ${cfg.verify ? 'on' : 'off'}`,
    );
    this.deps.log(
      `club: ${season.lofts.length} lofts, ${birds} birds [${lofts.join(', ')}]` +
        (cheat ? ` | ${cheat.id} timer clock is off by ${formatOffset(cheat.timer.offsetMs)} from the start` : ''),
    );
  }

  private describeRace(plan: RacePlan, races: number): string {
    const s = plan.stats;
    const n = plan.truth.index + 1;
    const parts = [
      `race ${n}${races > 0 ? `/${races}` : ''} ${plan.truth.raceId} ${shortTime(plan.truth.releaseMs)} ${s.weatherLabel} x${s.weather.toFixed(2)}`,
      `${s.entered} entered, ${s.home} home, ${s.lost} lost`,
      `${s.posts} POSTs (${s.events} events, ${s.duplicates} dup, ${s.delayed} late${s.flushed ? `, ${s.flushed} backlog flushed` : ''}${s.heldBack ? `, ${s.heldBack} held` : ''}${s.raceLate ? ', race event late' : ''})`,
    ];
    const timers: string[] = [];
    if (s.powerCuts.length) timers.push(`power cut ${s.powerCuts.map(short).join(',')}${s.missed ? ` (${s.missed} arrivals unrecorded)` : ''}`);
    if (s.silent.length) timers.push(`silent ${s.silent.map(short).join(',')}`);
    if (s.clockChecks) timers.push(`${s.clockChecks} clock checks`);
    if (s.cheatRevealed) timers.push(`judge caught ${short(s.cheatRevealed)}`);
    if (timers.length) parts.push(timers.join('; '));
    if (s.ringsLost || s.ringReports) {
      parts.push(`rings: ${s.ringsLost} lost${s.ringReportsForgotten ? ` (${s.ringReportsForgotten} never reported)` : ''}, ${s.ringReports} reported`);
    }
    return parts.join(' | ');
  }
}

function short(id: string): string {
  return id.split('-').pop() ?? id;
}

function formatOffset(ms: number): string {
  const sign = ms < 0 ? '-' : '+';
  const abs = Math.abs(ms);
  return `${sign}${Math.floor(abs / MINUTE)}m${String(Math.floor((abs % MINUTE) / SECOND)).padStart(2, '0')}s`;
}

function describeEvent(send: Send): string {
  const e = send.event;
  const copy = send.copy ? ' (copy)' : '';
  switch (e.type) {
    case 'race':
      return `race ${e.race_id} entries=${e.entries.length}${copy}`;
    case 'ring_replaced':
      return `ring_replaced ${e.old_ring} -> ${e.new_ring}${copy}`;
    case 'arrival':
      return `arrival ${e.timer_id}#${e.seq} ${e.ring} ${e.clock}${copy}`;
    case 'power_on':
      return `power_on ${e.timer_id}#${e.seq} ${e.clock}${copy}`;
    case 'clock_check':
      return `clock_check ${e.timer_id}#${e.seq} ${e.clock} true ${e.true_time}${copy}`;
  }
}
