// Database schema. Events are stored raw and results are computed on read (A-IN-6), so these
// tables hold exactly what was posted, keyed so that retries are idempotent (A-IN-2).
//
// Change this file, then run `pnpm db:generate` and commit the SQL it writes to ./drizzle.

import { sql } from 'drizzle-orm';
import { bigint, check, index, jsonb, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { timestamptz3 } from './timestamptz.ts';

/**
 * Millisecond precision, with time zone (A-IN-5). Values are `Date` objects in JS, for any year
 * a valid timestamp can have, 0000 (1 BC) included; see timestamptz.ts.
 */
const ts = (name: string) => timestamptz3(name);

/** When the row was stored. Useful for auditing late deliveries; never used for timing. */
const receivedAt = () => ts('received_at').notNull().default(sql`now()`);

export const TIMER_EVENT_TYPES = ['arrival', 'power_on', 'clock_check'] as const;
export type TimerEventType = (typeof TIMER_EVENT_TYPES)[number];

/**
 * Every event a timer sends: `arrival`, `power_on` and `clock_check`, in one table because
 * they share one key and one ordering. The results calculation reads a timer's events in
 * `seq` order to cut them into clock segments (A-CLK-1, A-CLK-2).
 */
export const timerEvents = pgTable(
  'timer_events',
  {
    timerId: text('timer_id').notNull(),
    // bigint so seq is not capped at 2^31; validated to be <= Number.MAX_SAFE_INTEGER.
    seq: bigint('seq', { mode: 'number' }).notNull(),
    type: text('type').$type<TimerEventType>().notNull(),
    /** Only for `arrival`. */
    raceId: text('race_id'),
    /** Only for `arrival`. */
    ring: text('ring'),
    /** The timer's clock reading (for `power_on`, the value after the reset, A-CLK-5). */
    clock: ts('clock').notNull(),
    /** Only for `clock_check`. */
    trueTime: ts('true_time'),
    /** The event as posted, extra fields included. */
    payload: jsonb('payload').notNull(),
    receivedAt: receivedAt(),
  },
  (t) => [
    // A-IN-2: (timer_id, seq) identifies a timer event; also serves "all events of a timer by seq".
    primaryKey({ columns: [t.timerId, t.seq] }),
    // Arrivals of one race, and the set of timers involved in it (index-only for the latter).
    index('timer_events_race_idx').on(t.raceId, t.timerId).where(sql`${t.raceId} is not null`),
    check('timer_events_type_check', sql`${t.type} in ('arrival', 'power_on', 'clock_check')`),
    check('timer_events_seq_check', sql`${t.seq} >= 0`),
    check(
      'timer_events_arrival_fields_check',
      sql`(${t.type} = 'arrival') = (${t.raceId} is not null and ${t.ring} is not null)`,
    ),
    check(
      'timer_events_true_time_check',
      sql`(${t.type} = 'clock_check') = (${t.trueTime} is not null)`,
    ),
  ],
);

export interface RaceEntry {
  ring: string;
  loft_id: string;
}

/**
 * One row per race. `entries` and `distances_m` are kept as posted (jsonb): a race is an
 * immutable document that is always read whole by `race_id`, and the first one wins (A-IN-3).
 */
export const races = pgTable('races', {
  raceId: text('race_id').primaryKey(),
  releaseAt: ts('release_at').notNull(),
  /** `[{ring, loft_id}]`, extra fields stripped, order as posted. */
  entries: jsonb('entries').$type<RaceEntry[]>().notNull(),
  /** `{loft_id: metres}`. */
  distancesM: jsonb('distances_m').$type<Record<string, number>>().notNull(),
  payload: jsonb('payload').notNull(),
  receivedAt: receivedAt(),
});

/**
 * `ring_replaced` events: an undirected edge between two rings of one bird (A-RING-1).
 * The pair is the identity (A-IN-2).
 */
export const ringLinks = pgTable(
  'ring_links',
  {
    oldRing: text('old_ring').notNull(),
    newRing: text('new_ring').notNull(),
    payload: jsonb('payload').notNull(),
    receivedAt: receivedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.oldRing, t.newRing] }),
    // The PK serves lookups by old_ring; this one serves the reverse direction.
    index('ring_links_new_ring_idx').on(t.newRing),
  ],
);
