// Event types and their JSON schemas for `POST /events` (brief, "Протокол"; A-IN-4).
//
// The body schema is a discriminated union on `type`: Ajv's `discriminator` keyword picks the
// one branch to validate against, so errors come only from that branch. Extra fields are
// allowed everywhere and ignored (A-IN-4), so no schema sets `additionalProperties: false`.

import { isTimestamp } from './timestamp.ts';

/**
 * An ID as posted: a non-empty string or a safe-integer number (A-IN-4a). The ingest service turns numbers
 * into their string form, so `7` and `"7"` are the same ID; everything after ingest sees `string`.
 */
export type Id = string | number;

export interface RaceEvent<I extends Id = Id> {
  type: 'race';
  race_id: I;
  release_at: string;
  entries: { ring: I; loft_id: I }[];
  distances_m: Record<string, number>;
}

export interface ArrivalEvent<I extends Id = Id> {
  type: 'arrival';
  timer_id: I;
  seq: number;
  race_id: I;
  ring: I;
  clock: string;
}

export interface PowerOnEvent<I extends Id = Id> {
  type: 'power_on';
  timer_id: I;
  seq: number;
  clock: string;
}

export interface ClockCheckEvent<I extends Id = Id> {
  type: 'clock_check';
  timer_id: I;
  seq: number;
  clock: string;
  true_time: string;
}

export interface RingReplacedEvent<I extends Id = Id> {
  type: 'ring_replaced';
  old_ring: I;
  new_ring: I;
}

export type TimerEvent<I extends Id = Id> = ArrivalEvent<I> | PowerOnEvent<I> | ClockCheckEvent<I>;
/** An event as posted (IDs may be numbers). */
export type Event<I extends Id = Id> = RaceEvent<I> | TimerEvent<I> | RingReplacedEvent<I>;
/** An event after ingest normalization: every ID is a string (A-IN-4a). */
export type NormalizedEvent = Event<string>;
export type EventType = Event['type'];

export const EVENT_TYPES: readonly EventType[] = ['race', 'arrival', 'power_on', 'clock_check', 'ring_replaced'];

/** Name of the custom Ajv format for timestamps (A-IN-4, A-IN-5). */
export const TIMESTAMP_FORMAT = 'iso-timestamp';

/** Ajv format definition; registered on the app's Ajv instance in app.ts. */
export const timestampFormat = { type: 'string', validate: isTimestamp } as const;

/**
 * Name of the custom Ajv keyword that limits a numeric ID to a safe integer (A-IN-4a); the
 * keyword is registered on the app's Ajv instance in app.ts.
 */
export const SAFE_INTEGER_ID_KEYWORD = 'safeIntegerId';

/**
 * A-IN-4a: a numeric ID must be a safe integer (any sign). The body has already been through
 * JSON.parse, which rounds every number to a double: `9007199254740993` arrives here as
 * `9007199254740992`, so two different IDs above 2^53 would silently become one. Only a safe
 * integer is guaranteed to be exactly the number that was sent, and its string form is
 * unambiguous; anything else (unsafe, fractional) must be sent as a string.
 */
const SAFE_INTEGER_ID_MESSAGE =
  'a numeric ID must be an integer between -(2^53-1) and 2^53-1; send any other ID as a string ' +
  '(e.g. "9007199254740993")';

interface KeywordError {
  keyword: string;
  message: string;
  params: object;
}

interface KeywordValidate {
  (enabled: boolean, data: number): boolean;
  errors?: KeywordError[];
}

const validateSafeIntegerId: KeywordValidate = (enabled, data) => {
  const ok = !enabled || Number.isSafeInteger(data);
  // A fresh error object every time: Ajv fills in its instancePath in place.
  validateSafeIntegerId.errors = ok
    ? undefined
    : [{ keyword: SAFE_INTEGER_ID_KEYWORD, message: SAFE_INTEGER_ID_MESSAGE, params: {} }];
  return ok;
};

export const safeIntegerIdKeyword = {
  keyword: SAFE_INTEGER_ID_KEYWORD,
  type: 'number',
  schemaType: 'boolean',
  errors: true,
  validate: validateSafeIntegerId,
} as const;

/**
 * A-IN-4: the longest ID string accepted, in code points (Ajv's `maxLength` counts code points).
 * One limit for every ID field, so every accepted `race_id` is also routable at
 * `/races/{race_id}/results` (see MAX_ROUTE_PARAM_LENGTH in app.ts).
 */
export const MAX_ID_LENGTH = 256;

// A-IN-4a: an ID is a non-empty string of at most MAX_ID_LENGTH code points, or a safe-integer
// number (minLength/maxLength apply to strings only, the custom keyword to numbers only). The
// union type needs Ajv's `allowUnionTypes` (set in app.ts).
const id = {
  type: ['string', 'number'],
  minLength: 1,
  maxLength: MAX_ID_LENGTH,
  [SAFE_INTEGER_ID_KEYWORD]: true,
} as const;
const timestamp = { type: 'string', format: TIMESTAMP_FORMAT } as const;
// A-IN-4: seq is a non-negative integer. Capped so it survives a round trip through a JS number.
const seq = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } as const;

function branch(type: EventType, properties: Record<string, object>) {
  return {
    type: 'object',
    required: ['type', ...Object.keys(properties)],
    properties: { type: { const: type }, ...properties },
  } as const;
}

export const eventBodySchema = {
  type: 'object',
  required: ['type'],
  discriminator: { propertyName: 'type' },
  oneOf: [
    branch('race', {
      race_id: id,
      release_at: timestamp,
      // An empty list is valid; its results are [] (A-IN-4).
      entries: {
        type: 'array',
        items: { type: 'object', required: ['ring', 'loft_id'], properties: { ring: id, loft_id: id } },
      },
      // A-IN-4: every distance is a positive number.
      distances_m: { type: 'object', additionalProperties: { type: 'number', exclusiveMinimum: 0 } },
    }),
    branch('arrival', { timer_id: id, seq, race_id: id, ring: id, clock: timestamp }),
    branch('power_on', { timer_id: id, seq, clock: timestamp }),
    branch('clock_check', { timer_id: id, seq, clock: timestamp, true_time: timestamp }),
    branch('ring_replaced', { old_ring: id, new_ring: id }),
  ],
} as const;

export const acceptedResponseSchema = {
  type: 'object',
  required: ['status'],
  properties: { status: { type: 'string', const: 'accepted' } },
  additionalProperties: false,
} as const;

/** Body of every 4xx/5xx response: `{"error": string, "details": array}` (A-IN-4). */
export const errorResponseSchema = {
  type: 'object',
  required: ['error', 'details'],
  properties: {
    error: { type: 'string' },
    details: { type: 'array', items: {} },
  },
  additionalProperties: false,
} as const;
