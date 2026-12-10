// POST /events validation and response shapes (A-IN-1, A-IN-4). No database: the ingest
// service is replaced by a recorder.

import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.ts';
import { normalizeEvent } from '../src/events/ingest.ts';
import { findInvalidString } from '../src/events/strings.ts';
import { isSameOrigin } from '../src/events/routes.ts';
import type { IngestEvent } from '../src/events/ingest.ts';
import type { Event } from '../src/events/schema.ts';

const T = '2026-06-01T07:00:00Z';

const valid: Record<Event['type'], Record<string, unknown>> = {
  race: {
    type: 'race',
    race_id: 'R1',
    release_at: '2026-06-01T06:00:00Z',
    entries: [{ ring: 'UA-1', loft_id: 'L1' }],
    distances_m: { L1: 60000 },
  },
  arrival: { type: 'arrival', timer_id: 'T1', seq: 1, race_id: 'R1', ring: 'UA-1', clock: T },
  power_on: { type: 'power_on', timer_id: 'T1', seq: 2, clock: T },
  clock_check: { type: 'clock_check', timer_id: 'T1', seq: 3, clock: T, true_time: T },
  ring_replaced: { type: 'ring_replaced', old_ring: 'UA-1', new_ring: 'UA-2' },
};

function setup(t: TestContext, ingest?: IngestEvent) {
  const received: Event[] = [];
  const app = buildApp({
    logger: false,
    ingest:
      ingest ??
      (async (event) => {
        received.push(event);
        return 'stored';
      }),
  });
  t.after(() => app.close());
  const post = (payload: string | object, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
    app.inject({
      method: 'POST',
      url: '/events',
      headers,
      payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
    });
  return { app, post, received };
}

function assertRejected(res: { statusCode: number; headers: Record<string, unknown>; json(): unknown }, error?: string) {
  assert.equal(res.statusCode, 400);
  assert.match(String(res.headers['content-type']), /^application\/json/);
  const body = res.json() as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), ['details', 'error']);
  assert.equal(typeof body.error, 'string');
  assert.ok(Array.isArray(body.details));
  if (error) assert.equal(body.error, error);
  return body as { error: string; details: { path?: string; message?: string }[] };
}

const without = (o: Record<string, unknown>, key: string) => {
  const { [key]: _omit, ...rest } = o;
  return rest;
};

describe('POST /events: accepted', () => {
  for (const [type, event] of Object.entries(valid)) {
    test(`A-IN-1: valid ${type} -> 202 {"status":"accepted"}, passed to ingest unchanged`, async (t) => {
      const { post, received } = setup(t);
      const res = await post(event);
      assert.equal(res.statusCode, 202);
      assert.match(String(res.headers['content-type']), /^application\/json/);
      assert.deepEqual(res.json(), { status: 'accepted' });
      assert.deepEqual(received, [event]);
    });
  }

  test('A-IN-1: duplicates and conflicts are also 202', async (t) => {
    for (const outcome of ['duplicate', 'conflict'] as const) {
      const { post } = setup(t, async () => outcome);
      const res = await post(valid.arrival);
      assert.equal(res.statusCode, 202);
      assert.deepEqual(res.json(), { status: 'accepted' });
    }
  });

  test('A-IN-4: extra fields are accepted and kept in the stored payload', async (t) => {
    const { post, received } = setup(t);
    const event = {
      ...valid.race,
      weather: 'sunny',
      entries: [{ ring: 'UA-1', loft_id: 'L1', colour: 'blue' }],
    };
    assert.equal((await post(event)).statusCode, 202);
    assert.deepEqual(received, [event]);
  });

  test('A-IN-4: a race with empty entries is valid', async (t) => {
    const { post } = setup(t);
    assert.equal((await post({ ...valid.race, entries: [] })).statusCode, 202);
  });

  test('timestamps: fractions, offsets and a missing designator (read as UTC) are accepted', async (t) => {
    const { post } = setup(t);
    for (const clock of [
      '2026-06-01T07:00:00.5Z',
      '2026-06-01T07:00:00.123456Z',
      '2026-06-01T09:00:00+02:00',
      '2026-06-01T07:00:00',
      '2028-02-29T07:00:00Z',
    ]) {
      const res = await post({ ...valid.arrival, clock });
      assert.equal(res.statusCode, 202, `${clock}: ${res.body}`);
    }
  });

  test('A-IN-4a: every ID may be a number (a safe integer of any sign)', async (t) => {
    const { post, received } = setup(t);
    const numeric = [
      { ...valid.race, race_id: 7, entries: [{ ring: 1001, loft_id: 3 }], distances_m: { 3: 60000 } },
      { ...valid.arrival, timer_id: 5, race_id: 7, ring: 1001 },
      { ...valid.power_on, timer_id: 0 },
      { ...valid.clock_check, timer_id: -5 },
      { ...valid.ring_replaced, old_ring: Number.MAX_SAFE_INTEGER, new_ring: -Number.MAX_SAFE_INTEGER },
    ];
    for (const event of numeric) {
      const res = await post(event);
      assert.equal(res.statusCode, 202, `${JSON.stringify(event)}: ${res.body}`);
    }
    // The route passes the event on as posted; the ingest service normalizes it.
    assert.deepEqual(received, numeric);
  });

  test('A-IN-4a: an integer written with an exponent or a fraction of zero is that integer', async (t) => {
    // JSON.parse gives the same number for 1e3 and 1000.0 as for 1000; the check is on the value.
    const { post, received } = setup(t);
    for (const raw of ['1e3', '1000.0']) {
      const res = await post(`{"type":"power_on","timer_id":${raw},"seq":1,"clock":"${T}"}`);
      assert.equal(res.statusCode, 202, res.body);
    }
    assert.deepEqual(
      received.map((e) => (e as { timer_id: unknown }).timer_id),
      [1000, 1000],
    );
  });

  test('a JSON body is parsed whatever the content type says', async (t) => {
    const { post, received } = setup(t);
    const raw = JSON.stringify(valid.power_on);
    assert.equal((await post(raw, { 'content-type': 'text/plain' })).statusCode, 202);
    assert.equal((await post(raw, { 'content-type': 'application/x-www-form-urlencoded' })).statusCode, 202);
    assert.equal(received.length, 2);
  });
});

describe('POST /events: rejected with 400 {"error", "details"}', () => {
  test('invalid JSON', async (t) => {
    const { post, received } = setup(t);
    assertRejected(await post('{"type": "arrival", "timer_id": '), 'invalid_json');
    assertRejected(await post('{"type": "arrival"', { 'content-type': 'text/plain' }), 'invalid_json');
    assert.equal(received.length, 0);
  });

  test('empty body', async (t) => {
    const { post } = setup(t);
    assertRejected(await post(''), 'invalid_json');
  });

  for (const raw of ['[]', '"arrival"', '42', 'null', 'true']) {
    test(`a body that is not an object: ${raw}`, async (t) => {
      const { post } = setup(t);
      assertRejected(await post(raw), 'invalid_event');
    });
  }

  test('missing type', async (t) => {
    const { post } = setup(t);
    const body = assertRejected(await post(without(valid.arrival, 'type')), 'invalid_event');
    assert.ok(body.details.length > 0);
  });

  test('unknown type and non-string type', async (t) => {
    const { post } = setup(t);
    assertRejected(await post({ ...valid.arrival, type: 'landing' }), 'invalid_event');
    assertRejected(await post({ ...valid.arrival, type: 1 }), 'invalid_event');
  });

  for (const [type, event] of Object.entries(valid)) {
    for (const field of Object.keys(event).filter((k) => k !== 'type')) {
      test(`${type} without ${field}`, async (t) => {
        const { post } = setup(t);
        const body = assertRejected(await post(without(event, field)), 'invalid_event');
        assert.ok(
          body.details.some((d) => d.message?.includes(field)),
          `details should name ${field}: ${JSON.stringify(body.details)}`,
        );
      });
    }
  }

  const wrong: [string, Record<string, unknown>][] = [
    ['seq as a string', { ...valid.arrival, seq: '1' }],
    ['negative seq', { ...valid.arrival, seq: -1 }],
    ['fractional seq', { ...valid.power_on, seq: 1.5 }],
    ['unsafe-integer seq', { ...valid.power_on, seq: 2 ** 53 }],
    ['empty ring', { ...valid.arrival, ring: '' }],
    ['empty loft_id in an entry', { ...valid.race, entries: [{ ring: 'UA-1', loft_id: '' }] }],
    ['empty old_ring', { ...valid.ring_replaced, old_ring: '' }],
    ['ring as a boolean', { ...valid.arrival, ring: true }],
    ['timer_id as an object', { ...valid.power_on, timer_id: { id: 7 } }],
    ['null race_id', { ...valid.arrival, race_id: null }],
    ['entries not an array', { ...valid.race, entries: { ring: 'UA-1', loft_id: 'L1' } }],
    ['entry without loft_id', { ...valid.race, entries: [{ ring: 'UA-1' }] }],
    ['entry that is not an object', { ...valid.race, entries: ['UA-1'] }],
    ['distances_m not an object', { ...valid.race, distances_m: [60000] }],
    ['distance as a string', { ...valid.race, distances_m: { L1: '60000' } }],
    ['zero distance', { ...valid.race, distances_m: { L1: 0 } }],
    ['negative distance', { ...valid.race, distances_m: { L1: -5 } }],
  ];
  // A-IN-4a: JSON.parse has already rounded a number that is not a safe integer, so it may not
  // be the ID that was sent (9007199254740993 arrives as 9007199254740992). Raw bodies, because
  // JSON.stringify could not even write the original digits.
  const unsafeIds: [string, string][] = [
    ['an ID above 2^53 (rounded by JSON.parse)', `{"type":"power_on","timer_id":9007199254740993,"seq":1,"clock":"${T}"}`],
    ['an ID of exactly 2^53', `{"type":"ring_replaced","old_ring":"UA-1","new_ring":9007199254740992}`],
    ['an ID below -(2^53-1)', `{"type":"ring_replaced","old_ring":-9007199254740993,"new_ring":"UA-2"}`],
    ['a fractional ID', `{"type":"ring_replaced","old_ring":"UA-1","new_ring":1002.5}`],
    ['a huge ID in exponent form', `{"type":"arrival","timer_id":"T1","seq":1,"race_id":1e300,"ring":"UA-1","clock":"${T}"}`],
    [
      'a fractional ID in an entry',
      `{"type":"race","race_id":"R1","release_at":"${T}","entries":[{"ring":"UA-1","loft_id":0.5}],"distances_m":{}}`,
    ],
  ];
  for (const [name, raw] of unsafeIds) {
    test(`A-IN-4a: ${name} is rejected and the sender is told to use a string`, async (t) => {
      const { post, received } = setup(t);
      const body = assertRejected(await post(raw), 'invalid_event');
      assert.equal(body.details.length, 1, JSON.stringify(body.details));
      assert.match(body.details[0]?.message ?? '', /as a string/);
      assert.match(body.details[0]?.path ?? '', /^\/(timer_id|old_ring|new_ring|race_id|entries\/0\/loft_id)$/);
      assert.equal(received.length, 0);
    });
  }

  test('A-IN-4: every ID field is limited to 256 code points', async (t) => {
    const { post, received } = setup(t);
    const max = 'x'.repeat(255) + '\u{1F426}'; // 256 code points, 257 UTF-16 units
    const over = 'x'.repeat(257);
    const cases: [Record<string, unknown>, string][] = [
      [{ ...valid.race, race_id: '@' }, '/race_id'],
      [{ ...valid.race, entries: [{ ring: '@', loft_id: 'L1' }] }, '/entries/0/ring'],
      [{ ...valid.race, entries: [{ ring: 'UA-1', loft_id: '@' }] }, '/entries/0/loft_id'],
      [{ ...valid.arrival, timer_id: '@' }, '/timer_id'],
      [{ ...valid.arrival, race_id: '@' }, '/race_id'],
      [{ ...valid.arrival, ring: '@' }, '/ring'],
      [{ ...valid.power_on, timer_id: '@' }, '/timer_id'],
      [{ ...valid.clock_check, timer_id: '@' }, '/timer_id'],
      [{ ...valid.ring_replaced, old_ring: '@' }, '/old_ring'],
      [{ ...valid.ring_replaced, new_ring: '@' }, '/new_ring'],
    ];
    const fill = (event: Record<string, unknown>, value: string) =>
      JSON.parse(JSON.stringify(event).replace('"@"', JSON.stringify(value))) as Record<string, unknown>;
    for (const [event, path] of cases) {
      assert.equal((await post(fill(event, max))).statusCode, 202, `${path} at 256`);
      const body = assertRejected(await post(fill(event, over)), 'invalid_event');
      assert.equal(body.details[0]?.path, path);
    }
    assert.equal(received.length, cases.length);
  });

  const withNul: [string, string, string][] = [
    ['in an ID', `{"type":"ring_replaced","old_ring":"UA-1\\u0000","new_ring":"UA-2"}`, '/old_ring'],
    ['in an ignored extra field', `{"type":"ring_replaced","old_ring":"UA-1","new_ring":"UA-2","note":"a\\u0000b"}`, '/note'],
    ['in an object key', `{"type":"ring_replaced","old_ring":"UA-1","new_ring":"UA-2","k\\u0000":1}`, '/k\u0000'],
    [
      'deep inside an entry',
      `{"type":"race","race_id":"R1","release_at":"${T}","entries":[{"ring":"UA-1","loft_id":"L1","x":["ok",{"y/~":"\\u0000"}]}],"distances_m":{"L1":1}}`,
      '/entries/0/x/1/y~1~0',
    ],
    ['in a timestamp', `{"type":"power_on","timer_id":"T1","seq":1,"clock":"2026-06-01T07:00:00Z\\u0000"}`, '/clock'],
  ];
  for (const [name, raw, path] of withNul) {
    test(`A-IN-4: U+0000 ${name} is rejected (Postgres cannot store it)`, async (t) => {
      const { post, received } = setup(t);
      assert.ok(raw.includes('\\u0000'), 'the body carries the JSON escape, not a raw NUL byte');
      const body = assertRejected(await post(raw), 'invalid_event');
      assert.deepEqual(body.details.map((d) => d.path), [path]);
      assert.match(body.details[0]?.message ?? '', /U\+0000/);
      assert.equal(received.length, 0);
    });
  }

  // The raw bodies carry the JSON escape (as JSON.stringify writes a lone surrogate), so this is
  // exactly what a sender puts on the wire.
  const withLoneSurrogate: [string, string, string][] = [
    ['a high surrogate in an ID', `{"type":"ring_replaced","old_ring":"UA-\\ud800","new_ring":"UA-2"}`, '/old_ring'],
    ['a low surrogate in an ID', `{"type":"ring_replaced","old_ring":"UA-1","new_ring":"\\udc01"}`, '/new_ring'],
    ['a reversed pair', `{"type":"ring_replaced","old_ring":"\\ude00\\ud83d","new_ring":"UA-2"}`, '/old_ring'],
    ['in an ignored extra field', `{"type":"ring_replaced","old_ring":"UA-1","new_ring":"UA-2","note":"a\\ud800b"}`, '/note'],
    ['in an object key', `{"type":"ring_replaced","old_ring":"UA-1","new_ring":"UA-2","x":[{"k\\udc01":1}]}`, '/x/0/k\udc01'],
    ['in a timestamp', `{"type":"power_on","timer_id":"T1","seq":1,"clock":"2026-06-01T07:00:00Z\\ud800"}`, '/clock'],
  ];
  for (const [name, raw, path] of withLoneSurrogate) {
    test(`A-IN-4: an unpaired surrogate (${name}) is rejected (Postgres jsonb cannot store it)`, async (t) => {
      const { post, received } = setup(t);
      assert.match(raw, /\\u(d8|dc|de)/, 'the body carries the JSON escape');
      const body = assertRejected(await post(raw), 'invalid_event');
      assert.deepEqual(body.details.map((d) => d.path), [path]);
      assert.match(body.details[0]?.message ?? '', /unpaired UTF-16 surrogate/);
      assert.equal(received.length, 0);
    });
  }

  test('A-IN-4: lone surrogates in values and keys are rejected; a surrogate pair is accepted', async (t) => {
    const { post, received } = setup(t);
    for (const surrogate of ['\ud800', '\udc01']) {
      const cases = [
        { event: { ...valid.arrival, ring: surrogate }, path: '/ring' },
        { event: { ...valid.arrival, extra: [{ [surrogate]: 1 }] }, path: `/extra/0/${surrogate}` },
      ];
      for (const { event, path } of cases) {
        const body = assertRejected(await post(event), 'invalid_event');
        assert.equal(body.details[0]?.path, path);
        assert.match(body.details[0]?.message ?? '', /an? (string|object key) must not contain an unpaired UTF-16 surrogate/);
      }
    }
    assert.equal(received.length, 0);

    // A well-formed pair, as raw UTF-8 and as the escape pair, is an ordinary character.
    const event = { ...valid.arrival, ring: '\u{1F600}', extra: { '\u{1F54A}': true } };
    assert.equal((await post(event)).statusCode, 202);
    assert.equal((await post(JSON.stringify(event).replace('\u{1F600}', '\\ud83d\\ude00'))).statusCode, 202);
    assert.deepEqual(received, [event, event]);
  });

  test('findInvalidString: none in ordinary values; a deeply nested body does not overflow the stack', () => {
    assert.equal(findInvalidString({ a: ['b', 1, null, true, { c: 'd', '\u{1F600}': 'UA-\u{1F600}' }] }), undefined);
    let deep: unknown = 'x\u0000';
    for (let i = 0; i < 200_000; i++) deep = [deep];
    assert.equal(findInvalidString(deep)?.path.length, 200_000 * 2);
  });

  for (const [name, event] of wrong) {
    test(name, async (t) => {
      const { post, received } = setup(t);
      assertRejected(await post(event), 'invalid_event');
      assert.equal(received.length, 0);
    });
  }

  for (const clock of [
    'yesterday at seven',
    '2026-06-01',
    '2026-02-30T07:00:00Z',
    '2026-13-01T07:00:00Z',
    '2026-06-01T24:00:00Z',
    '2026-06-01T23:59:60Z',
    '2026-06-01 07:00:00Z',
    '2026-06-01T07:00Z',
    '2026-06-01T07:00:00+25:00',
    '1780297200000',
  ]) {
    test(`A-IN-4/A-IN-5: invalid timestamp ${JSON.stringify(clock)}`, async (t) => {
      const { post } = setup(t);
      const body = assertRejected(await post({ ...valid.arrival, clock }), 'invalid_event');
      assert.equal(body.details[0]?.path, '/clock');
    });
  }

  test('an invalid true_time and release_at are rejected too', async (t) => {
    const { post } = setup(t);
    assertRejected(await post({ ...valid.clock_check, true_time: 'noon' }), 'invalid_event');
    assertRejected(await post({ ...valid.race, release_at: 'noon' }), 'invalid_event');
  });
});

describe('POST /events: cross-origin requests (A-IN-7)', () => {
  const forbidden = { error: 'cross_origin_forbidden', details: [] };

  test('a browser POST from another origin is refused with 403, before ingest', async (t) => {
    const { post, received } = setup(t);
    for (const origin of ['https://evil.example', 'http://localhost:8080', 'null', 'http://localhost.evil.example']) {
      for (const contentType of ['text/plain', 'application/json']) {
        const res = await post(valid.arrival, { 'content-type': contentType, origin, host: 'localhost' });
        assert.equal(res.statusCode, 403, `${origin} ${contentType}: ${res.body}`);
        assert.match(String(res.headers['content-type']), /^application\/json/);
        assert.deepEqual(res.json(), forbidden);
      }
    }
    assert.equal(received.length, 0);
  });

  test('also when the body is not valid JSON (refused before parsing)', async (t) => {
    const { post } = setup(t);
    const res = await post('not json', { 'content-type': 'text/plain', origin: 'https://evil.example' });
    assert.equal(res.statusCode, 403);
    assert.deepEqual(res.json(), forbidden);
  });

  test('no Origin (timers, curl, server clients) and a same-origin Origin are accepted', async (t) => {
    const { post, received } = setup(t);
    assert.equal((await post(valid.arrival, { 'content-type': 'text/plain' })).statusCode, 202);
    const same = await post(valid.power_on, {
      'content-type': 'application/json',
      origin: 'http://localhost:3300',
      host: 'localhost:3300',
    });
    assert.equal(same.statusCode, 202, same.body);
    assert.equal(received.length, 2);
  });

  test('GET results is not affected by Origin', async (t) => {
    const app = buildApp({ logger: false, loadRace: async () => undefined });
    t.after(() => app.close());
    const res = await app.inject({ method: 'GET', url: '/races/R1/results', headers: { origin: 'https://evil.example' } });
    assert.equal(res.statusCode, 404);
  });

  test('isSameOrigin compares host and port, normalizing default ports', () => {
    assert.ok(isSameOrigin('http://localhost:3000', 'localhost:3000'));
    assert.ok(isSameOrigin('http://localhost', 'localhost:80'));
    assert.ok(isSameOrigin('https://Breeze.Example', 'breeze.example'));
    assert.ok(!isSameOrigin('http://localhost:3001', 'localhost:3000'));
    assert.ok(!isSameOrigin('https://evil.example', 'localhost:3000'));
    assert.ok(!isSameOrigin('null', 'localhost:3000'));
    assert.ok(!isSameOrigin('file://', 'localhost'));
    assert.ok(!isSameOrigin('http://localhost:3000', undefined));
    assert.ok(!isSameOrigin('not a url', 'localhost'));
  });
});

describe('POST /events: server-side failures', () => {
  test('no database configured -> 503 in the error shape', async (t) => {
    const app = buildApp({ logger: false });
    t.after(() => app.close());
    const res = await app.inject({ method: 'POST', url: '/events', payload: valid.arrival });
    assert.equal(res.statusCode, 503);
    assert.deepEqual(res.json(), { error: 'database_unavailable', details: [] });
  });

  test('a storage error -> 500 without internals', async (t) => {
    const { post } = setup(t, async () => {
      throw new Error('connection refused: secret-host');
    });
    const res = await post(valid.arrival);
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.json(), { error: 'internal_error', details: [] });
  });

  test('unknown route -> 404 in the error shape', async (t) => {
    const app = buildApp({ logger: false });
    t.after(() => app.close());
    const res = await app.inject({ method: 'GET', url: '/nope' });
    assert.equal(res.statusCode, 404);
    assert.deepEqual(res.json(), { error: 'not_found', details: [] });
  });
});

describe('normalizeEvent (A-IN-4a)', () => {
  test('numeric IDs become their string form; other fields are untouched', () => {
    assert.deepEqual(
      normalizeEvent({
        type: 'race',
        race_id: 7,
        release_at: T,
        entries: [{ ring: 1001, loft_id: 3 }, { ring: 'UA-2', loft_id: 'L1' }],
        distances_m: { 3: 60000, L1: 1 },
      }),
      {
        type: 'race',
        race_id: '7',
        release_at: T,
        entries: [{ ring: '1001', loft_id: '3' }, { ring: 'UA-2', loft_id: 'L1' }],
        distances_m: { 3: 60000, L1: 1 },
      },
    );
    assert.deepEqual(normalizeEvent({ type: 'arrival', timer_id: 5, seq: 9, race_id: 7, ring: 1001, clock: T }), {
      type: 'arrival',
      timer_id: '5',
      seq: 9,
      race_id: '7',
      ring: '1001',
      clock: T,
    });
    assert.deepEqual(normalizeEvent({ type: 'power_on', timer_id: 5, seq: 1, clock: T }), {
      type: 'power_on',
      timer_id: '5',
      seq: 1,
      clock: T,
    });
    assert.deepEqual(normalizeEvent({ type: 'clock_check', timer_id: 0, seq: 1, clock: T, true_time: T }), {
      type: 'clock_check',
      timer_id: '0',
      seq: 1,
      clock: T,
      true_time: T,
    });
    assert.deepEqual(normalizeEvent({ type: 'ring_replaced', old_ring: 1001, new_ring: -1002 }), {
      type: 'ring_replaced',
      old_ring: '1001',
      new_ring: '-1002',
    });
  });

  test('7 and "7" normalize to the same ID; strings are kept as is', () => {
    const a = normalizeEvent({ type: 'power_on', timer_id: 7, seq: 1, clock: T });
    const b = normalizeEvent({ type: 'power_on', timer_id: '7', seq: 1, clock: T });
    assert.deepEqual(a, b);
    // A string is never trimmed or reparsed: " 07 " is not 7.
    assert.deepEqual(normalizeEvent({ type: 'power_on', timer_id: ' 07 ', seq: 1, clock: T }), {
      type: 'power_on',
      timer_id: ' 07 ',
      seq: 1,
      clock: T,
    });
  });
});
