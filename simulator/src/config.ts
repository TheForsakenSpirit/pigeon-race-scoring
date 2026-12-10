// Configuration from environment variables. Every variable has a default, so the simulator
// runs with no configuration at all. An empty value counts as unset (compose passes `${X:-}`).

import { randomBytes } from 'node:crypto';

/** Probabilities of the protocol's "facts" and failures. Per timer, bird or race as noted. */
export interface Probabilities {
  /** An event is POSTed twice (retry after a timeout whose request had in fact succeeded). Per event. */
  duplicate: number;
  /** An event is delivered minutes to an hour late, overtaking others. Per event. */
  reorder: number;
  /** A timer goes silent for 1-6 h and then flushes its backlog in random order. Per timer per race. */
  silent: number;
  /** A power cut: the clock resets to an arbitrary value, the timer sends power_on. Per timer per race. */
  powerCut: number;
  /** The judge does not come to check a reset clock before the next race either. Per race. */
  checkSkip: number;
  /** A routine clock_check by the judge. Per timer per race. */
  routineCheck: number;
  /** The club has one loft whose timer clock is off from the start of the season. Per season. */
  cheatLoft: number;
  /** The judge checks the cheating loft's clock during a race (revealing it). Per race. */
  cheatReveal: number;
  /** A bird loses its ring between races and gets a new one. Per bird per race. */
  ringLoss: number;
  /** The owner never sends ring_replaced. Per ring loss. */
  ringReportForget: number;
  /** The owner sends ring_replaced 1-3 races late (otherwise during the next race). Per ring loss. */
  ringReportLate: number;
  /** The club enters a bird under the ring in its book, which may be an old one. Per entry. */
  entryOldRing: number;
  /** An arrived bird goes out and enters the loft again. Per arrived bird. */
  repeatArrival: number;
  /** The timer records an entered bird before the release. Per entered bird. */
  preRelease: number;
  /** A bird that is not entered is recorded at its loft during the race. Per bird. */
  visitor: number;
  /** A bird arrives in the same second as a loft-mate (a tie on speed and finish). Per arrived bird. */
  flock: number;
  /** The race event itself is delivered after the release (after some arrivals). Per race. */
  raceLate: number;
  /** The timer skips a few seq numbers (seq only has to increase). Per timer event. */
  seqGap: number;
}

export interface SeasonConfig {
  /** Run id: prefix of every race_id, timer_id, loft_id and ring, unique per run. */
  runId: string;
  seed: string;
  lofts: number;
  birdsMin: number;
  birdsMax: number;
  /** Share of a loft's birds entered in each race. */
  entryRate: number;
  p: Probabilities;
}

export interface Config {
  baseUrl: string;
  /** Number of races; 0 = run forever. */
  races: number;
  verify: boolean;
  /** Real time between race starts. */
  raceIntervalMs: number;
  /** Simulated seconds per real second; 0 = no waiting at all. */
  timeScale: number;
  /** Log every POST. */
  logEvents: boolean;
  /** Real-time HTTP timeout per request. */
  requestTimeoutMs: number;
  season: SeasonConfig;
}

export const DEFAULT_PROBABILITIES: Probabilities = {
  duplicate: 0.08,
  reorder: 0.25,
  silent: 0.08,
  powerCut: 0.08,
  checkSkip: 0.2,
  routineCheck: 0.15,
  cheatLoft: 0.5,
  cheatReveal: 0.4,
  ringLoss: 0.04,
  ringReportForget: 0.25,
  ringReportLate: 0.5,
  entryOldRing: 0.5,
  repeatArrival: 0.2,
  preRelease: 0.1,
  visitor: 0.3,
  flock: 0.15,
  raceLate: 0.1,
  seqGap: 0.05,
};

/**
 * Failure probabilities that SIM_CHAOS multiplies (the rest describe normal club life).
 * ringReportForget is left out on purpose: near 1 it would hide every ring link from the check.
 */
const CHAOS_KEYS: readonly (keyof Probabilities)[] = [
  'duplicate',
  'reorder',
  'silent',
  'powerCut',
  'checkSkip',
  'cheatLoft',
  'ringLoss',
  'ringReportLate',
  'repeatArrival',
  'preRelease',
  'visitor',
  'raceLate',
  'seqGap',
];

/** Env name of each probability: SIM_P_DUPLICATE, SIM_P_POWER_CUT, ... */
export function probabilityEnvName(key: keyof Probabilities): string {
  return `SIM_P_${key.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`;
}

/** A short run id, unique per start: base36 time plus random bytes. Not derived from the seed. */
export function newRunId(): string {
  return `${Date.now().toString(36).slice(-5)}${randomBytes(2).toString('hex')}`.toLowerCase();
}

type Env = Record<string, string | undefined>;

function str(env: Env, name: string): string | undefined {
  const v = env[name]?.trim();
  return v === undefined || v === '' ? undefined : v;
}

function num(env: Env, name: string, def: number, { min = -Infinity, max = Infinity, integer = false } = {}): number {
  const raw = str(env, name);
  if (raw === undefined) return def;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
    throw new Error(`${name}=${raw}: expected ${integer ? 'an integer' : 'a number'} in [${min}, ${max}]`);
  }
  return n;
}

function bool(env: Env, name: string, def: boolean): boolean {
  const raw = str(env, name)?.toLowerCase();
  if (raw === undefined) return def;
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'off'].includes(raw)) return false;
  throw new Error(`${name}=${raw}: expected 1/0, true/false, yes/no or on/off`);
}

export function loadConfig(env: Env = process.env): Config {
  const chaos = num(env, 'SIM_CHAOS', 1, { min: 0 });
  const p = { ...DEFAULT_PROBABILITIES };
  for (const key of CHAOS_KEYS) p[key] = Math.min(0.95, p[key] * chaos);
  for (const key of Object.keys(p) as (keyof Probabilities)[]) {
    p[key] = num(env, probabilityEnvName(key), p[key], { min: 0, max: 1 });
  }

  const runId = str(env, 'SIM_RUN_ID') ?? newRunId();
  if (!/^[a-z0-9]{1,16}$/.test(runId)) throw new Error(`SIM_RUN_ID=${runId}: expected 1-16 of [a-z0-9]`);

  // Birds per loft (default 3-6). An unset bound follows the one that is set, so one variable
  // alone always gives a valid range (SIM_BIRDS_MIN=10 means 10-10, SIM_BIRDS_MAX=2 means 2-2);
  // an explicit pair with max < min is a config error.
  const birdsOpts = { min: 1, max: 50, integer: true };
  const explicitMax = str(env, 'SIM_BIRDS_MAX') === undefined ? undefined : num(env, 'SIM_BIRDS_MAX', 0, birdsOpts);
  const birdsMin = num(env, 'SIM_BIRDS_MIN', Math.min(3, explicitMax ?? 3), birdsOpts);
  const birdsMax = explicitMax ?? Math.max(6, birdsMin);
  if (birdsMax < birdsMin) {
    throw new Error(`SIM_BIRDS_MAX=${birdsMax} is below SIM_BIRDS_MIN=${birdsMin}`);
  }

  return {
    baseUrl: (str(env, 'BASE_URL') ?? 'http://localhost:3000').replace(/\/+$/, ''),
    races: num(env, 'SIM_RACES', 0, { min: 0, integer: true }),
    verify: bool(env, 'SIM_VERIFY', true),
    raceIntervalMs: num(env, 'SIM_RACE_INTERVAL_MS', 25_000, { min: 0 }),
    timeScale: num(env, 'SIM_TIME_SCALE', 1500, { min: 0 }),
    logEvents: bool(env, 'SIM_LOG_EVENTS', false),
    requestTimeoutMs: num(env, 'SIM_REQUEST_TIMEOUT_MS', 5_000, { min: 100 }),
    season: {
      runId,
      seed: str(env, 'SIM_SEED') ?? randomBytes(4).toString('hex'),
      lofts: num(env, 'SIM_LOFTS', 5, { min: 1, max: 50, integer: true }),
      birdsMin,
      birdsMax,
      entryRate: num(env, 'SIM_ENTRY_RATE', 0.8, { min: 0, max: 1 }),
      p,
    },
  };
}
