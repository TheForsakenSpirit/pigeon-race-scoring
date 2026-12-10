// Race results calculation (brief "Результати"; ASSUMPTIONS.md A-CLK-*, A-RING-*, A-RACE-*, A-RES-*).
//
// Pure: no database, no Fastify, no clock. Input is everything stored that can affect one
// race; output is the results plus diagnostics (what was left out and why) for the caller to
// log. Results are computed on every read from the raw events (A-IN-6), so the input may be
// incomplete and the answer changes as late events arrive.
//
// Steps:
//   1. clock: cut each timer's events (by seq) into segments at power_on and correct every
//      arrival of this race to true time, or mark it pending (A-CLK-*);
//   2. rings: group rings into birds through ring_replaced links and attribute each arrival
//      to an entry (A-RING-*);
//   3. finish: per entry, the earliest corrected arrival strictly after release (A-RACE-4);
//   4. speed and order (A-RES-3, A-RES-4, A-RES-5): ordered by the exact speed, rounded only
//      for display.

// ---------------------------------------------------------------------------
// Input / output
// ---------------------------------------------------------------------------

export interface RaceInput {
  raceId: string;
  releaseAt: Date;
  /** As posted, in order. `ring` and `loft_id` are strings (A-IN-4a). */
  entries: readonly { ring: string; loft_id: string }[];
  /** `loft_id -> metres`, all positive (validated at ingest, A-IN-4). */
  distancesM: Readonly<Record<string, number>>;
}

export interface TimerEventInput {
  timerId: string;
  seq: number;
  type: 'arrival' | 'power_on' | 'clock_check';
  /** Only for `arrival`. */
  raceId: string | null;
  /** Only for `arrival`. */
  ring: string | null;
  clock: Date;
  /** Only for `clock_check`. */
  trueTime: Date | null;
}

export interface RingLinkInput {
  oldRing: string;
  newRing: string;
}

export interface ComputeInput {
  race: RaceInput;
  /**
   * Every `power_on` and `clock_check` of the timers that recorded an arrival for this race,
   * plus those arrivals; any order. Arrivals of other races may be included and are ignored
   * (A-RACE-1); they do not affect segments, which only `power_on` cuts.
   */
  timerEvents: readonly TimerEventInput[];
  /** At least every link in the connected components of the entered rings; more is harmless. */
  ringLinks: readonly RingLinkInput[];
}

export interface ResultRow {
  ring: string;
  speed_m_per_min: number;
}

/** Something the calculation left out or found suspicious. Logged, never returned (A-RES-2). */
export type Diagnostic =
  /** A-CLK-6: arrival in a segment after a power_on that has no clock_check yet. */
  | { kind: 'pending_arrival'; timerId: string; seq: number; ring: string; segment: number }
  /** A-CLK-7: a clock_check before the first power_on whose offset is not 0. */
  | { kind: 'segment0_offset'; timerId: string; seq: number; offsetMs: number }
  /** A-RING-4 / A-RACE-4: arrivals under a ring that matches no entry (not entered, or a missing ring_replaced). */
  | { kind: 'unmatched_ring'; ring: string; arrivals: number }
  /** A-RING-5: more than one entered ring in one ring component; each entry keeps only its own ring. */
  | { kind: 'ambiguous_link'; entryRings: string[]; rings: string[] }
  /** A-RING-5: arrivals under a non-entered ring of an ambiguous component; attributed to nobody. */
  | { kind: 'ambiguous_ring'; ring: string; entryRings: string[]; arrivals: number }
  /** A-RING-2b: one bird has arrivals under more than one of its rings in this race. */
  | { kind: 'ring_anomaly'; entryRing: string; rings: string[] }
  /** A-RACE-5: entry whose loft_id has no distance; left out. */
  | { kind: 'missing_distance'; ring: string; loftId: string }
  /** The same ring is entered more than once; the first entry is used. */
  | { kind: 'duplicate_entry'; ring: string; loftIds: string[] };

export interface ComputeOutput {
  /** Fastest first (A-RES-5). */
  results: ResultRow[];
  diagnostics: Diagnostic[];
}

// ---------------------------------------------------------------------------
// Calculation
// ---------------------------------------------------------------------------

export function computeResults({ race, timerEvents, ringLinks }: ComputeInput): ComputeOutput {
  const diagnostics: Diagnostic[] = [];
  const arrivals = correctArrivals(race.raceId, timerEvents, diagnostics);
  const entries = uniqueEntries(race.entries, diagnostics);
  const attributed = attributeArrivals(entries, arrivals, ringLinks, diagnostics);

  const releaseMs = race.releaseAt.getTime();
  const finishers: Finisher[] = [];
  for (const entry of entries) {
    // A-RACE-3: distance belongs to the loft. A-RACE-5: no distance -> left out, rest computed.
    if (!Object.hasOwn(race.distancesM, entry.loft_id)) {
      diagnostics.push({ kind: 'missing_distance', ring: entry.ring, loftId: entry.loft_id });
      continue;
    }
    const distanceM = race.distancesM[entry.loft_id] as number;

    const own = attributed.get(entry.ring) ?? [];
    // A-RING-2b: arrivals under different rings of one bird in one race are an anomaly; the
    // earliest valid one still counts (below).
    const rings = [...new Set(own.map((a) => a.ring))];
    if (rings.length > 1) {
      diagnostics.push({ kind: 'ring_anomaly', entryRing: entry.ring, rings: rings.sort(compareCodePoints) });
    }

    // A-RACE-4: the finish is the earliest corrected arrival strictly after release; earlier
    // arrivals and repeats are ignored. Pending arrivals (A-CLK-6) have no time and never count.
    let finishMs: number | undefined;
    for (const a of own) {
      if (a.trueMs !== undefined && a.trueMs > releaseMs && (finishMs === undefined || a.trueMs < finishMs)) {
        finishMs = a.trueMs;
      }
    }
    // A-RACE-6: no valid arrival -> not listed.
    if (finishMs === undefined) continue;

    const flightMs = finishMs - releaseMs;
    finishers.push({ ring: entry.ring, distanceM, flightMs, finishMs, exactDistance: dyadic(distanceM) });
  }

  // A-RES-5: exact speed desc, then earlier finish, then ring in code-point order.
  finishers.sort((a, b) => compareSpeed(b, a) || a.finishMs - b.finishMs || compareCodePoints(a.ring, b.ring));

  return {
    // A-RING-3: the ring is the entry's. A-RES-3: distance * 60000 / flight_ms, one division.
    // A-RES-4: Math.round(speed * 100) / 100, for display only.
    results: finishers.map((f) => ({
      ring: f.ring,
      speed_m_per_min: Math.round(((f.distanceM * 60_000) / f.flightMs) * 100) / 100,
    })),
    diagnostics,
  };
}

interface Finisher {
  ring: string;
  distanceM: number;
  /** finish - release, a positive integer (ms). */
  flightMs: number;
  finishMs: number;
  /** `distanceM` as an exact fraction, for {@link compareSpeed}. */
  exactDistance: Dyadic;
}

// ---------------------------------------------------------------------------
// Exact speed comparison (A-RES-5)
// ---------------------------------------------------------------------------

/** A positive double written exactly as `n / 2^k`. */
interface Dyadic {
  n: bigint;
  k: number;
}

/**
 * Every finite double is an integer divided by a power of two. Doubling is exact (no rounding
 * below Number.MAX_VALUE), and a non-integer double becomes an integer below 2^53 after at most
 * 1074 doublings, so `n` is exact.
 */
function dyadic(x: number): Dyadic {
  let k = 0;
  while (!Number.isInteger(x)) {
    x *= 2;
    k++;
  }
  return { n: BigInt(x), k };
}

/**
 * Sign of speed(a) - speed(b), computed exactly: da / fa vs db / fb by cross-multiplication,
 * `na * 2^kb * fb` vs `nb * 2^ka * fa`, in BigInt. A float quotient would break ties: 60000 m in
 * 3600 s and 64100 m in 3846 s are both exactly 1000 m/min, but `64100 / (3846000 / 60000)` is
 * 1000.0000000000001, so the earlier-finish tie-break would never run. Products of distances
 * and flight times can also exceed 2^53, where float products round.
 */
function compareSpeed(a: Finisher, b: Finisher): number {
  const left = (a.exactDistance.n << BigInt(b.exactDistance.k)) * BigInt(b.flightMs);
  const right = (b.exactDistance.n << BigInt(a.exactDistance.k)) * BigInt(a.flightMs);
  return left > right ? 1 : left < right ? -1 : 0;
}

// ---------------------------------------------------------------------------
// 1. Clock correction (A-CLK-*)
// ---------------------------------------------------------------------------

interface CorrectedArrival {
  timerId: string;
  seq: number;
  ring: string;
  /** True time in epoch ms; undefined while pending (A-CLK-6). */
  trueMs: number | undefined;
}

interface Check {
  seq: number;
  offsetMs: number;
}

/** Corrects every arrival of `raceId` to true time, timer by timer. */
function correctArrivals(
  raceId: string,
  timerEvents: readonly TimerEventInput[],
  diagnostics: Diagnostic[],
): CorrectedArrival[] {
  const byTimer = new Map<string, TimerEventInput[]>();
  for (const e of timerEvents) {
    let list = byTimer.get(e.timerId);
    if (!list) byTimer.set(e.timerId, (list = []));
    list.push(e);
  }

  const result: CorrectedArrival[] = [];
  for (const [timerId, events] of byTimer) {
    // A-CLK-1: a timer's events are ordered by seq, never by clock.
    events.sort((a, b) => a.seq - b.seq);

    // A-CLK-2: a new segment starts at each power_on; segment 0 is before the first one.
    // A-CLK-5: the power_on clock is only a boundary, never used for timing.
    const checksBySegment: Check[][] = [[]];
    const arrivals: { event: TimerEventInput; segment: number }[] = [];
    for (const e of events) {
      const segment = checksBySegment.length - 1;
      if (e.type === 'power_on') {
        checksBySegment.push([]);
      } else if (e.type === 'clock_check' && e.trueTime) {
        // A-CLK-3: offset = true_time - clock.
        const offsetMs = e.trueTime.getTime() - e.clock.getTime();
        (checksBySegment[segment] as Check[]).push({ seq: e.seq, offsetMs });
        // A-CLK-7: a check in segment 0 is applied like any other, but should show 0.
        if (segment === 0 && offsetMs !== 0) {
          diagnostics.push({ kind: 'segment0_offset', timerId, seq: e.seq, offsetMs });
        }
      } else if (e.type === 'arrival' && e.raceId === raceId && e.ring !== null) {
        // A-RACE-1: only arrivals of this race. A-RACE-2: at any timer.
        arrivals.push({ event: e, segment });
      }
    }

    for (const { event, segment } of arrivals) {
      const checks = checksBySegment[segment] as Check[];
      const offsetMs = offsetFor(event.seq, checks, segment);
      const ring = event.ring as string;
      if (offsetMs === undefined) {
        diagnostics.push({ kind: 'pending_arrival', timerId, seq: event.seq, ring, segment });
      }
      result.push({
        timerId,
        seq: event.seq,
        ring,
        trueMs: offsetMs === undefined ? undefined : event.clock.getTime() + offsetMs,
      });
    }
  }
  return result;
}

/**
 * A-CLK-4: the first check after the arrival (by seq) in its segment, else the last one
 * before it. With no check: segment 0 has offset 0 (A-CLK-2); a later segment is pending
 * (A-CLK-6, undefined). `checks` is in seq order.
 */
function offsetFor(seq: number, checks: readonly Check[], segment: number): number | undefined {
  const after = checks.find((c) => c.seq > seq);
  if (after) return after.offsetMs;
  const before = checks.at(-1);
  if (before) return before.offsetMs;
  return segment === 0 ? 0 : undefined;
}

// ---------------------------------------------------------------------------
// 2. Ring identity (A-RING-*)
// ---------------------------------------------------------------------------

interface Entry {
  ring: string;
  loft_id: string;
}

/** One entry per ring; a ring entered twice keeps its first entry. */
function uniqueEntries(entries: RaceInput['entries'], diagnostics: Diagnostic[]): Entry[] {
  const byRing = new Map<string, Entry[]>();
  for (const e of entries) {
    const list = byRing.get(e.ring);
    if (list) list.push(e);
    else byRing.set(e.ring, [e]);
  }
  const result: Entry[] = [];
  for (const [ring, list] of byRing) {
    result.push(list[0] as Entry);
    if (list.length > 1) diagnostics.push({ kind: 'duplicate_entry', ring, loftIds: list.map((e) => e.loft_id) });
  }
  return result;
}

/** Groups arrivals by the entry ring they belong to. */
function attributeArrivals(
  entries: readonly Entry[],
  arrivals: readonly CorrectedArrival[],
  links: readonly RingLinkInput[],
  diagnostics: Diagnostic[],
): Map<string, CorrectedArrival[]> {
  // A-RING-1: rings linked by ring_replaced, in either direction and through any number of
  // steps, are one bird: connected components of an undirected graph (A-RING-2: whenever the
  // link was reported). A-RING-2a: rings are never reused, so this cannot merge two birds.
  const components = new UnionFind();
  for (const l of links) components.union(l.oldRing, l.newRing);

  const entryRings = new Set(entries.map((e) => e.ring));
  const entriesByRoot = new Map<string, string[]>();
  for (const ring of entryRings) {
    const root = components.find(ring);
    const list = entriesByRoot.get(root);
    if (list) list.push(ring);
    else entriesByRoot.set(root, [ring]);
  }

  // A-RING-5: a component with more than one entered ring is ambiguous (A -> B, or A -> X <- B).
  for (const [root, rings] of entriesByRoot) {
    if (rings.length > 1) {
      diagnostics.push({
        kind: 'ambiguous_link',
        entryRings: [...rings].sort(compareCodePoints),
        rings: components.members(root).sort(compareCodePoints),
      });
    }
  }

  const byEntry = new Map<string, CorrectedArrival[]>();
  const unmatched = new Map<string, number>();
  const ambiguous = new Map<string, number>();
  for (const a of arrivals) {
    let entryRing: string | undefined;
    if (entryRings.has(a.ring)) {
      // An arrival under an entered ring is that entry's, also in an ambiguous component
      // (A-RING-5: each bird keeps its own entry ring).
      entryRing = a.ring;
    } else {
      const candidates = entriesByRoot.get(components.find(a.ring));
      if (candidates?.length === 1) {
        // A-RING-1/A-RING-3: a replacement ring counts for the entry it is linked to.
        entryRing = candidates[0];
      } else if (candidates) {
        // A-RING-5: linked to several entries; attributed to none.
        ambiguous.set(a.ring, (ambiguous.get(a.ring) ?? 0) + 1);
      } else {
        // A-RACE-4: not entered; A-RING-4: or a replacement that was never reported.
        unmatched.set(a.ring, (unmatched.get(a.ring) ?? 0) + 1);
      }
    }
    if (entryRing !== undefined) {
      const list = byEntry.get(entryRing);
      if (list) list.push(a);
      else byEntry.set(entryRing, [a]);
    }
  }

  for (const [ring, count] of unmatched) diagnostics.push({ kind: 'unmatched_ring', ring, arrivals: count });
  for (const [ring, count] of ambiguous) {
    const entryRingsOfComponent = [...(entriesByRoot.get(components.find(ring)) ?? [])].sort(compareCodePoints);
    diagnostics.push({ kind: 'ambiguous_ring', ring, entryRings: entryRingsOfComponent, arrivals: count });
  }
  return byEntry;
}

/** Disjoint sets over ring strings. A ring never seen in a link is its own set. */
class UnionFind {
  private readonly parent = new Map<string, string>();

  find(x: string): string {
    let root = x;
    for (let p = this.parent.get(root); p !== undefined && p !== root; p = this.parent.get(root)) root = p;
    // Path compression.
    for (let cur = x; cur !== root; ) {
      const next = this.parent.get(cur) as string;
      this.parent.set(cur, root);
      cur = next;
    }
    return root;
  }

  union(a: string, b: string): void {
    if (!this.parent.has(a)) this.parent.set(a, a);
    if (!this.parent.has(b)) this.parent.set(b, b);
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(ra, rb);
  }

  /** Every ring in the set of `root` (only rings that appear in links, or `root` itself). */
  members(root: string): string[] {
    const result = [...this.parent.keys()].filter((r) => this.find(r) === root);
    return result.length > 0 ? result : [root];
  }
}

// ---------------------------------------------------------------------------
// Ordering
// ---------------------------------------------------------------------------

/**
 * A-RES-5: plain code-point order, independent of locale (not `localeCompare`). JS `<`
 * compares UTF-16 code units, which puts U+10000 and above (surrogate pairs, D800-DFFF)
 * before U+E000-U+FFFF; shifting the code units fixes that.
 */
export function compareCodePoints(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const ca = a.charCodeAt(i);
    const cb = b.charCodeAt(i);
    if (ca !== cb) return codePointRank(ca) - codePointRank(cb);
  }
  return a.length - b.length;
}

function codePointRank(unit: number): number {
  if (unit >= 0xd800 && unit <= 0xdfff) return unit + 0x2000; // surrogates sort after U+FFFF
  if (unit >= 0xe000) return unit - 0x800;
  return unit;
}
