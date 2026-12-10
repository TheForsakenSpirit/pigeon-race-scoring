// Ingest service: stores one validated event idempotently (A-IN-2, A-IN-3, A-IN-6).
//
// Used by `POST /events` and by the seed script, so both go through the same rules.
// Every insert is `ON CONFLICT DO NOTHING`: a retry of the same event is a no-op, and when two
// copies race, the database decides which one is first.

import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { races, ringLinks, timerEvents } from '../db/schema.ts';
import type { RaceEntry } from '../db/schema.ts';
import type { Event, Id, NormalizedEvent, RaceEvent, RingReplacedEvent, TimerEvent } from './schema.ts';
import { toDate } from './timestamp.ts';

/** What happened to an event. All three are answered with 202 (A-IN-1). */
export type IngestOutcome = 'stored' | 'duplicate' | 'conflict';

/** The subset of a pino/Fastify logger the service uses. */
export interface IngestLogger {
  warn(obj: object, msg: string): void;
}

/** Stores one event that already passed validation. */
export type IngestEvent = (event: Event, log: IngestLogger) => Promise<IngestOutcome>;

export function createIngest(db: Db): IngestEvent {
  return (event, log) => ingestEvent(db, event, log);
}

export async function ingestEvent(db: Db, posted: Event, log: IngestLogger): Promise<IngestOutcome> {
  // Rows get the normalized IDs; `payload` keeps the event exactly as posted.
  const event = normalizeEvent(posted);
  switch (event.type) {
    case 'race':
      return ingestRace(db, event, posted, log);
    case 'arrival':
    case 'power_on':
    case 'clock_check':
      return ingestTimerEvent(db, event, posted, log);
    case 'ring_replaced':
      return ingestRingReplaced(db, event, posted, log);
  }
}

// ---------------------------------------------------------------------------
// ID normalization (A-IN-4a)
// ---------------------------------------------------------------------------

/** A-IN-4a: a numeric ID is stored as its string form (`7` -> `"7"`), so `7` and `"7"` match. */
export function normalizeId(id: Id): string {
  return typeof id === 'number' ? String(id) : id;
}

/** Returns the event with every ID (`race_id`, `timer_id`, `ring`, `loft_id`, `old_ring`, `new_ring`) as a string. */
export function normalizeEvent(event: Event): NormalizedEvent {
  switch (event.type) {
    case 'race':
      return {
        ...event,
        race_id: normalizeId(event.race_id),
        entries: event.entries.map((e) => ({ ...e, ring: normalizeId(e.ring), loft_id: normalizeId(e.loft_id) })),
      };
    case 'arrival':
      return {
        ...event,
        timer_id: normalizeId(event.timer_id),
        race_id: normalizeId(event.race_id),
        ring: normalizeId(event.ring),
      };
    case 'power_on':
    case 'clock_check':
      return { ...event, timer_id: normalizeId(event.timer_id) };
    case 'ring_replaced':
      return { ...event, old_ring: normalizeId(event.old_ring), new_ring: normalizeId(event.new_ring) };
  }
}

// ---------------------------------------------------------------------------
// Timer events
// ---------------------------------------------------------------------------

interface TimerEventRow {
  type: TimerEvent['type'];
  raceId: string | null;
  ring: string | null;
  clock: Date;
  trueTime: Date | null;
}

function timerEventRow(event: TimerEvent<string>): TimerEventRow {
  return {
    type: event.type,
    raceId: event.type === 'arrival' ? event.race_id : null,
    ring: event.type === 'arrival' ? event.ring : null,
    clock: toDate(event.clock),
    trueTime: event.type === 'clock_check' ? toDate(event.true_time) : null,
  };
}

async function ingestTimerEvent(
  db: Db,
  event: TimerEvent<string>,
  posted: Event,
  log: IngestLogger,
): Promise<IngestOutcome> {
  const row = timerEventRow(event);
  const inserted = await db
    .insert(timerEvents)
    .values({ timerId: event.timer_id, seq: event.seq, ...row, payload: posted })
    .onConflictDoNothing()
    .returning({ seq: timerEvents.seq });
  if (inserted.length > 0) return 'stored';

  // A-IN-2: same (timer_id, seq) is a duplicate even if type or contents differ; first wins.
  const [existing] = await db
    .select({
      type: timerEvents.type,
      raceId: timerEvents.raceId,
      ring: timerEvents.ring,
      clock: timerEvents.clock,
      trueTime: timerEvents.trueTime,
    })
    .from(timerEvents)
    .where(and(eq(timerEvents.timerId, event.timer_id), eq(timerEvents.seq, event.seq)));
  if (existing && !sameTimerEvent(existing, row)) {
    log.warn(
      { timer_id: event.timer_id, seq: event.seq, kept: existing, ignored: row },
      'A-IN-2: timer event with an existing (timer_id, seq) but different contents; keeping the first',
    );
    return 'conflict';
  }
  return 'duplicate';
}

function sameTimerEvent(a: TimerEventRow, b: TimerEventRow): boolean {
  return (
    a.type === b.type &&
    a.raceId === b.raceId &&
    a.ring === b.ring &&
    a.clock.getTime() === b.clock.getTime() &&
    (a.trueTime?.getTime() ?? null) === (b.trueTime?.getTime() ?? null)
  );
}

// ---------------------------------------------------------------------------
// Races
// ---------------------------------------------------------------------------

export interface RaceRow {
  releaseAt: Date;
  entries: RaceEntry[];
  distancesM: Record<string, number>;
}

function raceRow(event: RaceEvent<string>): RaceRow {
  return {
    releaseAt: toDate(event.release_at),
    // Keep only the protocol fields of each entry; the full event is in `payload`.
    entries: event.entries.map(({ ring, loft_id }) => ({ ring, loft_id })),
    distancesM: event.distances_m,
  };
}

async function ingestRace(db: Db, event: RaceEvent<string>, posted: Event, log: IngestLogger): Promise<IngestOutcome> {
  const row = raceRow(event);
  const inserted = await db
    .insert(races)
    .values({ raceId: event.race_id, ...row, payload: posted })
    .onConflictDoNothing()
    .returning({ raceId: races.raceId });
  if (inserted.length > 0) return 'stored';

  // A-IN-3: a second race with the same race_id: identical -> duplicate, different -> keep first.
  const [existing] = await db
    .select({ releaseAt: races.releaseAt, entries: races.entries, distancesM: races.distancesM })
    .from(races)
    .where(eq(races.raceId, event.race_id));
  if (existing && !sameRace(existing, row)) {
    log.warn(
      { race_id: event.race_id, kept: existing, ignored: row },
      'A-IN-3: race event with an existing race_id but different contents; keeping the first',
    );
    return 'conflict';
  }
  return 'duplicate';
}

/**
 * A-IN-3: whether two race documents give the same race: same release time, same effective
 * entries and same distances, ignoring the order of entries and keys. Only the classification
 * (duplicate or logged conflict) depends on it; the first document is kept either way.
 */
export function sameRace(a: RaceRow, b: RaceRow): boolean {
  return (
    a.releaseAt.getTime() === b.releaseAt.getTime() &&
    canonicalEntries(a.entries) === canonicalEntries(b.entries) &&
    canonicalDistances(a.distancesM) === canonicalDistances(b.distancesM)
  );
}

/**
 * The entries as the calculation sees them: A-RACE-5a keeps the first entry of a ring, so two
 * documents that list the same ring under two lofts in swapped order are different races (the
 * bird flies a different distance), while a later repeat of a ring changes nothing.
 */
function canonicalEntries(entries: RaceEntry[]): string {
  const firstLoft = new Map<string, string>();
  for (const e of entries) if (!firstLoft.has(e.ring)) firstLoft.set(e.ring, e.loft_id);
  return JSON.stringify([...firstLoft].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function canonicalDistances(distances: Record<string, number>): string {
  return JSON.stringify(Object.entries(distances).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

// ---------------------------------------------------------------------------
// Ring replacements
// ---------------------------------------------------------------------------

async function ingestRingReplaced(
  db: Db,
  event: RingReplacedEvent<string>,
  posted: Event,
  log: IngestLogger,
): Promise<IngestOutcome> {
  if (event.old_ring === event.new_ring) {
    log.warn({ ring: event.old_ring }, 'ring_replaced with old_ring equal to new_ring; it links nothing');
  }
  // A-IN-2: (old_ring, new_ring) is the identity; the pair carries no other data to conflict on.
  const inserted = await db
    .insert(ringLinks)
    .values({ oldRing: event.old_ring, newRing: event.new_ring, payload: posted })
    .onConflictDoNothing()
    .returning({ oldRing: ringLinks.oldRing });
  return inserted.length > 0 ? 'stored' : 'duplicate';
}
