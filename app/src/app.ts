import Fastify from 'fastify';
import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import type { Config } from './config.ts';
import type { Db } from './db/client.ts';
import { registerErrorHandlers } from './errors.ts';
import { createIngest } from './events/ingest.ts';
import type { IngestEvent } from './events/ingest.ts';
import { eventRoutes } from './events/routes.ts';
import { MAX_ID_LENGTH, TIMESTAMP_FORMAT, safeIntegerIdKeyword, timestampFormat } from './events/schema.ts';
import { createRaceRepository } from './results/repository.ts';
import type { LoadRaceInput } from './results/repository.ts';
import { resultRoutes } from './results/routes.ts';

export interface BuildAppOptions {
  config?: Partial<Config>;
  logger?: FastifyServerOptions['logger'];
  /**
   * Database handle. Optional so the app (and /healthz) runs without one; routes that need it
   * answer 503. The caller owns the connection pool and closes it.
   */
  db?: Db;
  /** Overrides the ingest service built from `db`. For tests. */
  ingest?: IngestEvent;
  /** Overrides the race loader built from `db`. For tests. */
  loadRace?: LoadRaceInput;
}

/**
 * A-IN-4: the longest path parameter the router accepts. Every race_id accepted at ingest
 * (at most MAX_ID_LENGTH code points) must be routable at /races/{race_id}/results; Fastify's
 * default of 100 answered a longer one with 414. The router checks the decoded parameter
 * (at most 2 UTF-16 units per code point), but the limit is sized for the worst URL-encoded
 * form anyway: up to 4 UTF-8 bytes per code point, `%XX` (3 characters) per byte.
 */
export const MAX_ROUTE_PARAM_LENGTH = MAX_ID_LENGTH * 4 * 3;

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const app = Fastify({
    logger: options.logger ?? { level: options.config?.logLevel ?? 'info' },
    routerOptions: { maxParamLength: MAX_ROUTE_PARAM_LENGTH },
    ajv: {
      customOptions: {
        // Fastify's default ('array') would turn seq "1" into 1; A-IN-4 rejects wrong types.
        coerceTypes: false,
        // Keep the body exactly as posted: it is stored raw for audit.
        removeAdditional: false,
        useDefaults: false,
        // Validate the event union on `type` only against the matching branch.
        discriminator: true,
        // IDs are `type: ['string', 'number']` (A-IN-4a).
        allowUnionTypes: true,
        formats: { [TIMESTAMP_FORMAT]: timestampFormat },
        // A-IN-4a: a numeric ID must be a safe integer.
        keywords: [safeIntegerIdKeyword],
      },
    },
  });

  registerErrorHandlers(app);

  app.get('/healthz', async () => ({ status: 'ok' }));

  const ingest = options.ingest ?? (options.db ? createIngest(options.db) : undefined);
  app.register(eventRoutes, { ingest });

  const loadRace = options.loadRace ?? (options.db ? createRaceRepository(options.db) : undefined);
  app.register(resultRoutes, { loadRace });

  return app;
}
