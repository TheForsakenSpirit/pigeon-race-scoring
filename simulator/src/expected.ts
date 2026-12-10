// The self-check's oracle: what GET /races/{race_id}/results must return, given the ground truth
// and what the app has accepted so far.
//
// Written from the brief and ASSUMPTIONS.md, not from the app's code. The app reconstructs true
// times from clocks and clock_checks; the oracle starts from the true times it already knows
// and only asks what the app *can* know:
//
//   - an arrival the app has not accepted yet does not exist for it;
//   - segment 0 of an honest timer is right as is (A-CLK-2);
//   - a segment after a power_on is known once any clock_check of that segment is accepted,
//     and until then its arrivals are pending (A-CLK-6). The simulated judge only compares
//     clocks, so every check of a segment gives the same, correct offset (A-CLK-4);
//   - segment 0 of a cheating timer reads its clock as true time (offset 0, A-CLK-2) until a
//     check in segment 0 is accepted (A-CLK-7);
//   - a ring is linked to an entry only through accepted ring_replaced events (A-RING-*);
//   - birds are ordered by their exact speed (a fraction), not by a rounded float (A-RES-5).
//
// This only holds if, for every timer, the accepted events are a seq prefix at the moment of
// the check (no accepted arrival after an unaccepted power_on). The season's delivery plan
// guarantees that at the end of every window; see season.ts.

import type { SendMeta } from './events.ts';
import { segmentKey, timerKey } from './events.ts';
import type { RaceTruth } from './season.ts';

export interface ResultRow {
  ring: string;
  speed_m_per_min: number;
}

/** What the app has accepted (2xx) so far. */
export class Knowledge {
  readonly races = new Set<string>();
  /** Timer events by (timer_id, seq). */
  readonly timerEvents = new Set<string>();
  /** Segments with at least one accepted clock_check. */
  readonly checkedSegments = new Set<string>();
  readonly links: [string, string][] = [];
  private readonly linkKeys = new Set<string>();

  accept(meta: SendMeta): void {
    if (meta.kind === 'race') {
      this.races.add(meta.raceId);
    } else if (meta.kind === 'ring') {
      const key = `${meta.oldRing}>${meta.newRing}`;
      if (!this.linkKeys.has(key)) {
        this.linkKeys.add(key);
        this.links.push([meta.oldRing, meta.newRing]);
      }
    } else {
      this.timerEvents.add(timerKey(meta.timerId, meta.seq));
      if (meta.type === 'clock_check') this.checkedSegments.add(segmentKey(meta.timerId, meta.segment));
    }
  }
}

/** An arrival with the time the app can work out for it. */
export interface KnownArrival {
  ring: string;
  timeMs: number;
}

/** Expected results for one race, or undefined if the app has not accepted its race event. */
export function expectedResults(race: RaceTruth, known: Knowledge): ResultRow[] | undefined {
  if (!known.races.has(race.raceId)) return undefined;
  const arrivals: KnownArrival[] = [];
  for (const a of race.arrivals) {
    if (!known.timerEvents.has(timerKey(a.timerId, a.seq))) continue; // not accepted yet
    const checked = known.checkedSegments.has(segmentKey(a.timerId, a.segment));
    if (checked) arrivals.push({ ring: a.ring, timeMs: a.trueMs });
    else if (a.segment === 0) arrivals.push({ ring: a.ring, timeMs: a.clockMs }); // = true time unless cheating
    // else: pending, no time yet (A-CLK-6)
  }
  return rankResults(race.releaseMs, race.entries, race.distancesM, arrivals, known.links);
}

/**
 * Results from entries, distances, arrivals with known times and ring links (brief
 * "Результати"; A-RING-*, A-RACE-*, A-RES-*).
 */
export function rankResults(
  releaseMs: number,
  entries: readonly { ring: string; loft_id: string }[],
  distancesM: Readonly<Record<string, number>>,
  arrivals: readonly KnownArrival[],
  links: readonly (readonly [string, string])[],
): ResultRow[] {
  // A-RACE-5a: a ring entered twice keeps its first entry.
  const entryLoft = new Map<string, string>();
  for (const e of entries) if (!entryLoft.has(e.ring)) entryLoft.set(e.ring, e.loft_id);

  // A-RING-1: rings joined by links in either direction, through any number of steps, are one
  // bird. Label each ring with the entered rings reachable from it.
  const neighbours = new Map<string, string[]>();
  const connect = (a: string, b: string) => {
    const list = neighbours.get(a);
    if (list) list.push(b);
    else neighbours.set(a, [b]);
  };
  for (const [a, b] of links) {
    connect(a, b);
    connect(b, a);
  }
  const reachableEntries = new Map<string, string[]>(); // ring -> entered rings of its bird
  for (const start of entryLoft.keys()) {
    const seen = new Set([start]);
    const queue = [start];
    while (queue.length > 0) {
      const ring = queue.shift() as string;
      for (const next of neighbours.get(ring) ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    for (const ring of seen) {
      const list = reachableEntries.get(ring);
      if (list) list.push(start);
      else reachableEntries.set(ring, [start]);
    }
  }

  // Which entry an arrival belongs to: its own ring if entered (A-RING-5: each entry keeps
  // its own ring), else the single entered ring linked to it. Linked to none: not entered or
  // replacement never reported (A-RING-4). Linked to several: ambiguous, nobody's (A-RING-5).
  const finish = new Map<string, number>();
  for (const a of arrivals) {
    let owner: string | undefined;
    if (entryLoft.has(a.ring)) owner = a.ring;
    else {
      const candidates = reachableEntries.get(a.ring);
      if (candidates?.length === 1) owner = candidates[0];
    }
    if (owner === undefined) continue;
    // A-RACE-4: the earliest arrival strictly after the release.
    if (a.timeMs > releaseMs && a.timeMs < (finish.get(owner) ?? Infinity)) finish.set(owner, a.timeMs);
  }

  const rows: { ring: string; distanceM: number; flightMs: number; finishMs: number }[] = [];
  for (const [ring, loftId] of entryLoft) {
    const finishMs = finish.get(ring);
    if (finishMs === undefined) continue; // A-RACE-6
    if (!Object.hasOwn(distancesM, loftId)) continue; // A-RACE-5
    rows.push({ ring, distanceM: distancesM[loftId] as number, flightMs: finishMs - releaseMs, finishMs });
  }
  // A-RES-5: exact speed (fastest first), then earlier finish, then ring in code-point order.
  rows.sort((a, b) => fasterFirst(a, b) || a.finishMs - b.finishMs || codePointCompare(a.ring, b.ring));
  // A-RES-3: speed = distance * 60000 / flight_ms (one division, the same double as the app's).
  // A-RES-4: Math.round(speed * 100) / 100, for display only.
  return rows.map((r) => ({
    ring: r.ring,
    speed_m_per_min: Math.round(((r.distanceM * 60_000) / r.flightMs) * 100) / 100,
  }));
}

/**
 * A-RES-5 on exact speeds: negative if `a` is faster. Compares the fractions distance / flight
 * by cross-multiplying in BigInt (a.d * b.f vs b.d * a.f), so speeds that are equal as fractions
 * tie even when their float quotients differ in the last bit. The season only has whole metres
 * and whole milliseconds, so BigInt of each is exact.
 */
function fasterFirst(
  a: { distanceM: number; flightMs: number },
  b: { distanceM: number; flightMs: number },
): number {
  for (const v of [a.distanceM, a.flightMs, b.distanceM, b.flightMs]) {
    if (!Number.isSafeInteger(v)) throw new Error(`oracle expects whole metres and milliseconds, got ${v}`);
  }
  const aSide = BigInt(a.distanceM) * BigInt(b.flightMs);
  const bSide = BigInt(b.distanceM) * BigInt(a.flightMs);
  if (aSide === bSide) return 0;
  return aSide > bSide ? -1 : 1;
}

function codePointCompare(a: string, b: string): number {
  const ca = [...a].map((c) => c.codePointAt(0) as number);
  const cb = [...b].map((c) => c.codePointAt(0) as number);
  for (let i = 0; i < Math.min(ca.length, cb.length); i++) {
    if (ca[i] !== cb[i]) return (ca[i] as number) - (cb[i] as number);
  }
  return ca.length - cb.length;
}

/** Human-readable differences between expected and actual results; empty if they are equal. */
export function diffResults(expected: readonly ResultRow[], actual: readonly ResultRow[]): string[] {
  const lines: string[] = [];
  const exp = new Map(expected.map((r, i) => [r.ring, { ...r, pos: i + 1 }]));
  const act = new Map(actual.map((r, i) => [r.ring, { ...r, pos: i + 1 }]));
  for (const [ring, e] of exp) {
    const a = act.get(ring);
    if (!a) lines.push(`missing  #${e.pos} ${ring} ${e.speed_m_per_min}`);
    else if (a.speed_m_per_min !== e.speed_m_per_min) {
      lines.push(`speed    ${ring}: expected ${e.speed_m_per_min}, got ${a.speed_m_per_min}`);
    }
  }
  for (const [ring, a] of act) if (!exp.has(ring)) lines.push(`extra    #${a.pos} ${ring} ${a.speed_m_per_min}`);
  if (lines.length === 0 && expected.some((r, i) => r.ring !== actual[i]?.ring)) {
    lines.push(`order    expected ${expected.map((r) => r.ring).join(', ')}`);
    lines.push(`         got      ${actual.map((r) => r.ring).join(', ')}`);
  }
  if (lines.length === 0 && expected.length !== actual.length) lines.push('length differs');
  return lines;
}
