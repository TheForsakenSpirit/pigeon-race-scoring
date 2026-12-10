// One error body for every 4xx/5xx: `{"error": string, "details": array}` (A-IN-4).
// Replaces Fastify's default `{statusCode, code, error, message}` format, including for
// invalid JSON, empty bodies and schema validation failures.

import type { FastifyError, FastifyInstance } from 'fastify';
import { EVENT_TYPES } from './events/schema.ts';

/** An error with a status code and a machine-readable `error` string. */
export class HttpError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details: unknown[];

  constructor(statusCode: number, code: string, details: unknown[] = []) {
    super(code);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export interface ErrorBody {
  error: string;
  details: unknown[];
}

/** Fastify error codes for bodies that are not parseable JSON. */
const INVALID_JSON_CODES = new Set([
  'FST_ERR_CTP_INVALID_JSON_BODY', // not JSON
  'FST_ERR_CTP_EMPTY_JSON_BODY', // empty body with a JSON content type
  'FST_ERR_CTP_BODY_TOO_LARGE',
  'FST_ERR_CTP_INVALID_CONTENT_LENGTH',
]);

export function toErrorBody(err: FastifyError | HttpError): { statusCode: number; body: ErrorBody } {
  if (err instanceof HttpError) {
    return { statusCode: err.statusCode, body: { error: err.code, details: err.details } };
  }
  if (err.validation) {
    return {
      statusCode: 400,
      body: {
        // The only body schema is the event; other parts (params, querystring) get their own name.
        error: err.validationContext === 'body' ? 'invalid_event' : `invalid_${err.validationContext ?? 'request'}`,
        details: err.validation.map((e) => ({
          path: e.instancePath || '/',
          message:
            // Ajv's own text for an unknown `type` is "value of tag "type" must be in oneOf".
            e.keyword === 'discriminator'
              ? `property 'type' must be one of: ${EVENT_TYPES.join(', ')}`
              : (e.message ?? e.keyword),
        })),
      },
    };
  }
  if (err instanceof SyntaxError || INVALID_JSON_CODES.has(err.code)) {
    const code = err.code === 'FST_ERR_CTP_BODY_TOO_LARGE' ? 'body_too_large' : 'invalid_json';
    return { statusCode: err.statusCode ?? 400, body: { error: code, details: [{ message: err.message }] } };
  }
  const statusCode = err.statusCode ?? 500;
  if (statusCode >= 400 && statusCode < 500) {
    return { statusCode, body: { error: snakeCase(err.code ?? 'bad_request'), details: [{ message: err.message }] } };
  }
  // Never leak internals of a 5xx.
  return { statusCode: 500, body: { error: 'internal_error', details: [] } };
}

export function registerErrorHandlers(app: FastifyInstance): void {
  app.setErrorHandler<FastifyError | HttpError>((err, request, reply) => {
    const { statusCode, body } = toErrorBody(err);
    if (statusCode >= 500) {
      request.log.error({ err }, 'request failed');
    } else {
      request.log.info({ statusCode, error: body.error, details: body.details }, 'request rejected');
    }
    return reply.code(statusCode).send(body);
  });

  app.setNotFoundHandler((request, reply) => {
    return reply.code(404).send({ error: 'not_found', details: [] } satisfies ErrorBody);
  });
}

function snakeCase(code: string): string {
  return code.replace(/^FST_ERR_/, '').toLowerCase();
}
