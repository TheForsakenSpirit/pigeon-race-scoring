// Black-box helpers for the e2e suite. Everything goes over HTTP to BASE_URL;
// nothing here imports application code.
//
// ISOLATION: the database is persistent and shared between runs, so every test
// builds its race_id, timer_ids, rings and loft ids from its own uid() prefix
// and never assumes an empty database.

import assert from 'node:assert/strict';
import { randomBytes, randomInt } from 'node:crypto';

export const BASE_URL = (process.env.BASE_URL ?? 'http://localhost:3000').replace(/\/+$/, '');

const REQUEST_TIMEOUT_MS = 5_000;

export interface HttpResult {
  status: number;
  contentType: string;
  /** Raw response body. */
  text: string;
  /** Parsed JSON body, or undefined if the body is empty or not JSON. */
  body: unknown;
}

async function request(
  method: 'GET' | 'POST',
  path: string,
  rawBody?: string,
  headers: Record<string, string> = {},
): Promise<HttpResult> {
  // Node's fetch sends no Origin header unless one is given here (A-IN-7).
  const init: RequestInit = { method, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), headers };
  if (rawBody !== undefined) {
    init.headers = { 'content-type': 'application/json', ...headers };
    init.body = rawBody;
  }
  const res = await fetch(`${BASE_URL}${path}`, init);
  const text = await res.text();
  let body: unknown;
  try {
    body = text === '' ? undefined : JSON.parse(text);
  } catch {
    body = undefined;
  }
  return { status: res.status, contentType: res.headers.get('content-type') ?? '', text, body };
}

/** POST /events with an arbitrary (possibly invalid) raw body. */
export function postRaw(raw: string): Promise<HttpResult> {
  return request('POST', '/events', raw);
}

/** POST /events with a raw body and extra request headers (e.g. Origin, content-type). */
export function postWithHeaders(raw: string, headers: Record<string, string>): Promise<HttpResult> {
  return request('POST', '/events', raw, headers);
}

/** POST /events with one event serialized as JSON. */
export function postEvent(event: unknown): Promise<HttpResult> {
  return postRaw(JSON.stringify(event));
}

/** An ID as posted: a string or a number (A-IN-4a). */
export type Id = string | number;

/** GET /races/{race_id}/results */
export function getResults(raceId: Id): Promise<HttpResult> {
  return request('GET', `/races/${encodeURIComponent(raceId)}/results`);
}

/** POST each event in the given order (sequentially) and assert every one is accepted (A-IN-1). */
export async function send(...events: unknown[]): Promise<void> {
  for (const event of events) {
    const res = await postEvent(event);
    assert.equal(
      res.status,
      202,
      `POST /events ${JSON.stringify(event)} -> ${res.status} ${res.text}`,
    );
  }
}

export interface ResultRow {
  ring: string;
  speed_m_per_min: number;
}

/** GET results and assert 200, application/json and the exact body (A-RES-2). */
export async function expectResults(raceId: Id, expected: ResultRow[]): Promise<void> {
  const res = await getResults(raceId);
  assert.equal(res.status, 200, `GET results for ${raceId} -> ${res.status} ${res.text}`);
  assert.match(res.contentType, /^application\/json/);
  assert.deepEqual(res.body, expected);
}

/** Unique id prefix for one test: lowercase alphanumerics only, so string order is plain ASCII. */
export function uid(): string {
  return `e2e${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;
}

/**
 * Unique numeric id for tests of numeric IDs (A-IN-4a): a random safe integer below 2^48,
 * so a rerun against the same database never collides with an earlier run.
 */
export function numericUid(): number {
  return randomInt(1, 2 ** 48 - 1);
}

// ---------------------------------------------------------------------------
// Time helpers
// ---------------------------------------------------------------------------

export const RACE_DAY = '2026-06-01';

/** at('07:27:30') -> '2026-06-01T07:27:30Z'; fractional seconds allowed ('07:00:00.500'). */
export function at(time: string, date: string = RACE_DAY): string {
  return `${date}T${time}Z`;
}

/** Default release time used by most tests. Flight minutes are counted from here. */
export const RELEASE = at('06:00:00');

// ---------------------------------------------------------------------------
// Event builders. Positional arguments follow the field order of the brief's
// protocol table.
// ---------------------------------------------------------------------------

export interface Entry {
  ring: Id;
  loft_id: Id;
}

export function race(
  race_id: Id,
  release_at: string,
  entries: Entry[],
  distances_m: Record<string, number>,
) {
  return { type: 'race', race_id, release_at, entries, distances_m };
}

export function arrival(timer_id: Id, seq: number, race_id: Id, ring: Id, clock: string) {
  return { type: 'arrival', timer_id, seq, race_id, ring, clock };
}

export function powerOn(timer_id: Id, seq: number, clock: string) {
  return { type: 'power_on', timer_id, seq, clock };
}

export function clockCheck(timer_id: Id, seq: number, clock: string, true_time: string) {
  return { type: 'clock_check', timer_id, seq, clock, true_time };
}

export function ringReplaced(old_ring: Id, new_ring: Id) {
  return { type: 'ring_replaced', old_ring, new_ring };
}
