// Inserts a small demo season through the same ingest service as POST /events.
// Ingest is idempotent (A-IN-2), so running it again changes nothing.
//
//   DATABASE_URL=postgres://... pnpm db:seed     (or PGHOST, PGUSER, PGPASSWORD, ... instead)
//
// Demo race `demo-2026-06-01`, released 06:00:00Z. Expected results:
//   UA-26-0001  60000 m, finish 07:00:00 (60 min)          -> 1000
//   UA-26-0003  75000 m, finish 07:20:00 (80 min)          -> 937.5
//                (arrived under replacement ring UA-26-0103, after a power cut, A-RING-1/A-CLK-3)
//   UA-26-0002  60000 m, finish 07:05:00 (65 min)          -> 923.08

import { createIngest } from '../events/ingest.ts';
import type { IngestLogger } from '../events/ingest.ts';
import type { Event } from '../events/schema.ts';
import { createDatabase, requireDatabaseConfig } from './client.ts';

const RACE = 'demo-2026-06-01';
const t = (time: string) => `2026-06-01T${time}Z`;

const demoEvents: Event[] = [
  // Ring replacement before the race: UA-26-0003 lost its ring and now wears UA-26-0103.
  { type: 'ring_replaced', old_ring: 'UA-26-0003', new_ring: 'UA-26-0103' },
  {
    type: 'race',
    race_id: RACE,
    release_at: t('06:00:00'),
    entries: [
      { ring: 'UA-26-0001', loft_id: 'loft-north' },
      { ring: 'UA-26-0002', loft_id: 'loft-north' },
      { ring: 'UA-26-0003', loft_id: 'loft-south' },
    ],
    distances_m: { 'loft-north': 60000, 'loft-south': 75000 },
  },

  // loft-north timer: clock never reset, so clock == true time (segment 0, A-CLK-2).
  { type: 'arrival', timer_id: 'timer-north', seq: 1, race_id: RACE, ring: 'UA-26-0001', clock: t('07:00:00') },
  { type: 'arrival', timer_id: 'timer-north', seq: 2, race_id: RACE, ring: 'UA-26-0002', clock: t('07:05:00') },
  // Repeat entry of the winner: ignored, the first arrival after release counts (A-RACE-4).
  { type: 'arrival', timer_id: 'timer-north', seq: 3, race_id: RACE, ring: 'UA-26-0001', clock: t('07:30:00') },

  // loft-south timer: power cut, clock reset to midnight, then a judge's check.
  // offset = true_time - clock = 07:35:00 - 01:00:00 = +06:35:00 (A-CLK-3)
  { type: 'power_on', timer_id: 'timer-south', seq: 1, clock: t('00:00:00') },
  // clock 00:45:00 + 06:35:00 = 07:20:00 true time
  { type: 'arrival', timer_id: 'timer-south', seq: 2, race_id: RACE, ring: 'UA-26-0103', clock: t('00:45:00') },
  { type: 'clock_check', timer_id: 'timer-south', seq: 3, clock: t('01:00:00'), true_time: t('07:35:00') },
];

async function main(): Promise<void> {
  const database = createDatabase(requireDatabaseConfig());
  const log: IngestLogger = { warn: (obj, msg) => console.warn(msg, obj) };
  const ingest = createIngest(database.db);
  try {
    const counts: Record<string, number> = {};
    for (const event of demoEvents) {
      const outcome = await ingest(event, log);
      counts[outcome] = (counts[outcome] ?? 0) + 1;
    }
    console.log(`seeded ${demoEvents.length} events:`, counts);
    console.log(`results: GET /races/${RACE}/results`);
  } finally {
    await database.close();
  }
}

try {
  await main();
} catch (err) {
  console.error('seed failed', err);
  process.exitCode = 1;
}
