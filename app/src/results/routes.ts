// GET /races/{race_id}/results (brief "Результати"; A-RES-1, A-RES-2).
// Loads the race's stored events, computes on read (A-IN-6) and logs the diagnostics.

import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { HttpError } from '../errors.ts';
import { errorResponseSchema } from '../events/schema.ts';
import { computeResults } from './compute.ts';
import type { Diagnostic, ResultRow } from './compute.ts';
import type { LoadRaceInput } from './repository.ts';

export interface ResultRoutesOptions {
  /** Undefined when no database is configured; requests are then answered with 503. */
  loadRace: LoadRaceInput | undefined;
}

/** A-RES-2: a top-level array of exactly `{ring, speed_m_per_min}`; nothing else can leak out. */
export const resultsResponseSchema = {
  type: 'array',
  items: {
    type: 'object',
    required: ['ring', 'speed_m_per_min'],
    properties: { ring: { type: 'string' }, speed_m_per_min: { type: 'number' } },
    additionalProperties: false,
  },
} as const;

const paramsSchema = {
  type: 'object',
  required: ['race_id'],
  properties: { race_id: { type: 'string', minLength: 1 } },
} as const;

export async function resultRoutes(app: FastifyInstance, { loadRace }: ResultRoutesOptions): Promise<void> {
  app.get<{ Params: { race_id: string } }>(
    '/races/:race_id/results',
    {
      schema: {
        params: paramsSchema,
        response: { 200: resultsResponseSchema, '4xx': errorResponseSchema, '5xx': errorResponseSchema },
      },
    },
    async (request): Promise<ResultRow[]> => {
      if (!loadRace) throw new HttpError(503, 'database_unavailable');
      const raceId = request.params.race_id;
      const input = await loadRace(raceId);
      // A-RES-1: no race event -> 404, even if arrivals for it exist.
      if (!input) throw new HttpError(404, 'race_not_found');

      const { results, diagnostics } = computeResults(input);
      logDiagnostics(request.log, raceId, diagnostics);
      return results;
    },
  );
}

/**
 * Expected, routine outcomes (a pending arrival waiting for its check, a bird that is not
 * entered) go to debug; data that looks wrong goes to warn.
 */
const LEVEL: Record<Diagnostic['kind'], 'debug' | 'warn'> = {
  pending_arrival: 'debug',
  unmatched_ring: 'debug',
  segment0_offset: 'warn',
  ambiguous_link: 'warn',
  ambiguous_ring: 'warn',
  ring_anomaly: 'warn',
  missing_distance: 'warn',
  duplicate_entry: 'warn',
};

const MESSAGE: Record<Diagnostic['kind'], string> = {
  pending_arrival: 'A-CLK-6: arrival after a power_on has no clock_check yet; left out until one arrives',
  unmatched_ring: 'A-RING-4: arrivals under a ring that matches no entry (not entered, or ring_replaced missing)',
  segment0_offset: 'A-CLK-7: clock_check before the first power_on shows a non-zero offset; suspicious timer',
  ambiguous_link: 'A-RING-5: ring links connect several entered rings; each entry keeps only its own ring',
  ambiguous_ring: 'A-RING-5: arrivals under a ring linked to several entries; attributed to none',
  ring_anomaly: 'A-RING-2b: one bird arrived under several rings in one race; the earliest valid arrival counts',
  missing_distance: 'A-RACE-5: entry loft has no distance in distances_m; left out',
  duplicate_entry: 'the same ring is entered more than once; the first entry is used',
};

function logDiagnostics(log: FastifyBaseLogger, raceId: string, diagnostics: readonly Diagnostic[]): void {
  for (const d of diagnostics) {
    log[LEVEL[d.kind]]({ race_id: raceId, ...d }, MESSAGE[d.kind]);
  }
}
