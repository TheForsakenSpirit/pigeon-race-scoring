// POST /events: validate one event, hand it to the ingest service, answer 202 (A-IN-1).
// Validation is the JSON schema in ./schema.ts; error bodies are shaped by app.ts.

import type { FastifyInstance } from 'fastify';
import { HttpError } from '../errors.ts';
import type { IngestEvent } from './ingest.ts';
import { findInvalidString } from './strings.ts';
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

  // A-IN-7: because any content type is read as JSON, a web page could POST an event as
  // text/plain, a "simple" request that a browser sends cross-origin without a CORS preflight.
  // Browsers always add Origin to a cross-origin POST; timers, curl and server-side clients
  // normally send none. So an Origin from another host is refused before the body is read.
  app.addHook('onRequest', async (request) => {
    const origin = request.headers.origin;
    if (origin !== undefined && !isSameOrigin(origin, request.headers.host)) {
      request.log.warn({ origin, host: request.headers.host }, 'A-IN-7: cross-origin POST /events refused');
      throw new HttpError(403, 'cross_origin_forbidden');
    }
  });

  app.post<{ Body: Event }>(
    '/events',
    {
      // A-IN-4: Postgres cannot store U+0000 or an unpaired surrogate in the audited jsonb
      // payload, so an event with one anywhere (extra fields and keys included) is unusable:
      // 400 now rather than a 500 on every retry. Runs before the schema, on the whole body.
      preValidation: async (request) => {
        const invalid = findInvalidString(request.body);
        if (invalid) {
          throw new HttpError(400, 'invalid_event', [
            {
              path: invalid.path,
              message: `${invalid.inKey ? 'an object key' : 'a string'} must not contain ${invalid.problem}`,
            },
          ]);
        }
      },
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

/**
 * A-IN-7: true if the Origin header names the host this request was sent to. Compared by
 * host and port (the scheme is not known behind a proxy); default ports are normalized, so
 * `http://localhost` matches `Host: localhost:80`. `Origin: null` (sandboxed frames, file://)
 * is never same-origin.
 */
export function isSameOrigin(origin: string, host: string | undefined): boolean {
  if (host === undefined || host === '') return false;
  try {
    const from = new URL(origin);
    if (from.protocol !== 'http:' && from.protocol !== 'https:') return false;
    return from.host === new URL(`${from.protocol}//${host}`).host;
  } catch {
    return false;
  }
}
