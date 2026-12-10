// Event types and their JSON schemas for `POST /events` (brief, "Протокол"; A-IN-4).
//
// The body schema is a discriminated union on `type`: Ajv's `discriminator` keyword picks the
// one branch to validate against, so errors come only from that branch. Extra fields are
// allowed everywhere and ignored (A-IN-4), so no schema sets `additionalProperties: false`.

import { isTimestamp } from './timestamp.ts';

/**
 * An ID as posted: a non-empty string or a number (A-IN-4a). The ingest service turns numbers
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

// A-IN-4a: an ID is a non-empty string or a number (minLength applies to strings only).
// The union type needs Ajv's `allowUnionTypes` (set in app.ts).
const id = { type: ['string', 'number'], minLength: 1 } as const;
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
