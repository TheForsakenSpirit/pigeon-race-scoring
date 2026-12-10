// POST /events: validate one event, hand it to the ingest service, answer 202 (A-IN-1).
// Validation is the JSON schema in ./schema.ts; error bodies are shaped by app.ts.

import type { FastifyInstance } from 'fastify';
import { HttpError } from '../errors.ts';
import type { IngestEvent } from './ingest.ts';
import { acceptedResponseSchema, eventBodySchema, errorResponseSchema } from './schema.ts';
import type { Event } from './schema.ts';

export interface EventRoutesOptions {
  /** Undefined when no database is configured; events are then answered with 503. */
  ingest: IngestEvent | undefined;
}

export async function eventRoutes(app: FastifyInstance, { ingest }: EventRoutesOptions): Promise<void> {
  // "One JSON event per request": parse the body as JSON whatever the Content-Type says
  // (e.g. `curl -d` sends application/x-www-form-urlencoded), so a usable event is never
  // turned away over a header. Scoped to this plugin, so other routes keep the defaults.
  // The built-in text/plain parser would win over '*', so all parsers are replaced.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'string' }, app.getDefaultJsonParser('error', 'error'));

  app.post<{ Body: Event }>(
    '/events',
    {
      schema: {
        body: eventBodySchema,
        response: { 202: acceptedResponseSchema, '4xx': errorResponseSchema, '5xx': errorResponseSchema },
      },
    },
    async (request, reply) => {
      if (!ingest) throw new HttpError(503, 'database_unavailable');
      const outcome = await ingest(request.body, request.log);
      request.log.debug({ type: request.body.type, outcome }, 'event ingested');
      return reply.code(202).send({ status: 'accepted' });
    },
  );
}
