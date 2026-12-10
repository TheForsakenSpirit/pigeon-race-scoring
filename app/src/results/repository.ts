// Loads everything stored that can affect one race's results (A-IN-6: computed on read).
//
// Three reads, in one read-only REPEATABLE READ transaction so they see one snapshot: an
// event ingested between them cannot, say, add a clock_check whose power_on is not loaded.

import { and, asc, eq, inArray, ne, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { races, timerEvents } from '../db/schema.ts';
import type { ComputeInput, RingLinkInput } from './compute.ts';

/** The calculation's input for `raceId`, or undefined if no `race` event is stored (A-RES-1). */
export type LoadRaceInput = (raceId: string) => Promise<ComputeInput | undefined>;

export function createRaceRepository(db: Db): LoadRaceInput {
  return (raceId) =>
    db.transaction(
      async (tx) => {
        const [race] = await tx.select().from(races).where(eq(races.raceId, raceId));
        if (!race) return undefined;

        // Timers that recorded an arrival for this race (partial index on (race_id, timer_id)).
        const involvedTimers = tx
          .selectDistinct({ timerId: timerEvents.timerId })
          .from(timerEvents)
          .where(eq(timerEvents.raceId, raceId));
        // All their power_on and clock_check events (to build clock segments, A-CLK-2) and
        // their arrivals for this race (A-RACE-1). Arrivals of other races cannot change a
        // segment or an offset, so they are not loaded: a timer's season of arrivals stays in
        // the database. Ordered by the primary key (A-CLK-1).
        const events = await tx
          .select({
            timerId: timerEvents.timerId,
            seq: timerEvents.seq,
            type: timerEvents.type,
            raceId: timerEvents.raceId,
            ring: timerEvents.ring,
            clock: timerEvents.clock,
            trueTime: timerEvents.trueTime,
          })
          .from(timerEvents)
          .where(
            and(
              inArray(timerEvents.timerId, involvedTimers),
              or(ne(timerEvents.type, 'arrival'), eq(timerEvents.raceId, raceId)),
            ),
          )
          .orderBy(asc(timerEvents.timerId), asc(timerEvents.seq));

        const ringLinks = await loadRingComponents(
          tx,
          race.entries.map((e) => e.ring),
        );

        return {
          race: { raceId: race.raceId, releaseAt: race.releaseAt, entries: race.entries, distancesM: race.distancesM },
          timerEvents: events,
          ringLinks,
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Every ring_replaced link in the connected components of the entered rings (A-RING-1).
 *
 * Why a recursive CTE rather than loading the whole table: only these components can
 * attribute an arrival to an entry (an arrival ring outside them matches no entry, A-RING-4),
 * and they are exactly what A-RING-5 needs to spot ambiguous links. The walk follows links in
 * both directions through the primary key (old_ring) and ring_links_new_ring_idx, so the
 * cost grows with the race's entries, not with the whole club's history of replacements.
 * `UNION` (not `UNION ALL`) drops rings already visited, so cycles terminate.
 */
async function loadRingComponents(tx: Tx, entryRings: string[]): Promise<RingLinkInput[]> {
  if (entryRings.length === 0) return [];
  const { rows } = await tx.execute<{ old_ring: string; new_ring: string }>(sql`
    with recursive component(ring) as (
      select unnest(${sql.param(entryRings)}::text[])
      union
      select case when l.old_ring = c.ring then l.new_ring else l.old_ring end
      from ring_links l
      join component c on l.old_ring = c.ring or l.new_ring = c.ring
    )
    select l.old_ring, l.new_ring
    from ring_links l
    where l.old_ring in (select ring from component)
  `);
  return rows.map((r) => ({ oldRing: r.old_ring, newRing: r.new_ring }));
}
