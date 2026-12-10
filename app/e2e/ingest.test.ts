// POST /events: acceptance, idempotency and validation (A-IN-*).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BASE_URL,
  RELEASE,
  arrival,
  at,
  clockCheck,
  expectResults,
  numericUid,
  postEvent,
  postRaw,
  postWithHeaders,
  powerOn,
  race,
  ringReplaced,
  send,
  uid,
} from './helpers.ts';
import type { HttpResult } from './helpers.ts';

function assertAccepted(res: HttpResult): void {
  assert.equal(res.status, 202, res.text);
  assert.match(res.contentType, /^application\/json/);
  assert.deepEqual(res.body, { status: 'accepted' });
}

function assertRejected(res: HttpResult): void {
  assert.equal(res.status, 400, res.text);
  assert.match(res.contentType, /^application\/json/);
  const body = res.body as { error?: unknown; details?: unknown } | undefined;
  assert.equal(typeof body?.error, 'string', `expected an "error" string, got ${res.text}`);
  assert.notEqual(body?.error, '');
  // QUESTION: A-IN-4 gives the rejection body as {"error": ..., "details": [...]} for every
  // rejection, including invalid JSON where there may be nothing to put in details.
  // Literal reading: details is always an array (possibly empty).
  assert.ok(Array.isArray(body?.details), `expected a "details" array, got ${res.text}`);
}

/** A valid event of every type, each with its own unique ids. */
function validEvents(p: string): Record<string, Record<string, unknown>> {
  return {
    race: race(`${p}-race`, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], { [`${p}-L1`]: 60000 }),
    arrival: arrival(`${p}-T`, 1, `${p}-race`, `${p}-A`, at('07:00:00')),
    power_on: powerOn(`${p}-T`, 2, at('00:00:00')),
    clock_check: clockCheck(`${p}-T`, 3, at('01:00:00'), at('07:30:00')),
    ring_replaced: ringReplaced(`${p}-A`, `${p}-B`),
  };
}

describe('POST /events: accepted events', () => {
  for (const type of ['race', 'arrival', 'power_on', 'clock_check', 'ring_replaced']) {
    test(`A-IN-1: a valid ${type} event is accepted with 202 {"status":"accepted"}`, async () => {
      const event = validEvents(uid())[type];
      assertAccepted(await postEvent(event));
    });
  }

  test('A-IN-1/A-IN-2: an exact duplicate is accepted again and does not change results', async () => {
    const p = uid();
    const r = `${p}-race`;
    const raceEvent = race(r, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], { [`${p}-L1`]: 60000 });
    const first = arrival(`${p}-T`, 1, r, `${p}-A`, at('07:00:00'));

    assertAccepted(await postEvent(raceEvent));
    assertAccepted(await postEvent(first));
    assertAccepted(await postEvent(first));
    assertAccepted(await postEvent(raceEvent));
    assertAccepted(await postEvent(first));

    // 60000 m / 60 min (06:00 -> 07:00) = 1000
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);
  });

  test('A-IN-2: a second timer event with the same (timer_id, seq) is a duplicate, first one wins', async () => {
    // QUESTION: A-IN-2 identifies timer events by (timer_id, seq) but does not say what happens
    // when the same key arrives with different contents (a sender bug, not a retry). Literal
    // reading: it is a duplicate, accepted with 202 and ignored, so the first one stays.
    const p = uid();
    const r = `${p}-race`;
    await send(race(r, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], { [`${p}-L1`]: 60000 }));
    assertAccepted(await postEvent(arrival(`${p}-T`, 1, r, `${p}-A`, at('07:00:00'))));
    assertAccepted(await postEvent(arrival(`${p}-T`, 1, r, `${p}-A`, at('07:30:00'))));

    // first: 60000 m / 60 min (06:00 -> 07:00) = 1000 (the second would give 60000 / 90 = 666.67)
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);
  });

  test('A-IN-4: extra unknown fields are accepted and ignored', async () => {
    const p = uid();
    const r = `${p}-race`;
    const entries = [{ ring: `${p}-A`, loft_id: `${p}-L1`, colour: 'blue' }];
    assertAccepted(await postEvent({ ...race(r, RELEASE, entries, { [`${p}-L1`]: 60000 }), weather: 'sunny' }));
    assertAccepted(
      await postEvent({ ...arrival(`${p}-T`, 1, r, `${p}-A`, at('07:00:00')), battery: 0.93, firmware: 'v2' }),
    );

    // 60000 m / 60 min = 1000
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);
  });

  test('A-IN-3: a conflicting second race event with the same race_id is accepted, the first one wins', async () => {
    const p = uid();
    const r = `${p}-race`;
    assertAccepted(
      await postEvent(race(r, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], { [`${p}-L1`]: 60000 })),
    );
    assertAccepted(
      await postEvent(race(r, at('06:30:00'), [{ ring: `${p}-A`, loft_id: `${p}-L1` }], { [`${p}-L1`]: 90000 })),
    );
    await send(arrival(`${p}-T`, 1, r, `${p}-A`, at('07:00:00')));

    // first race: 60000 m / 60 min (06:00 -> 07:00) = 1000
    // (the second would give 90000 m / 30 min = 3000)
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);
  });

  test('A-IN-4a: events with numeric IDs are accepted with 202', async () => {
    const [r, ring, newRing, loft, timer] = [numericUid(), numericUid(), numericUid(), numericUid(), numericUid()];
    const events = [
      race(r, RELEASE, [{ ring, loft_id: loft }], { [loft]: 60000 }),
      arrival(timer, 1, r, ring, at('07:00:00')),
      powerOn(timer, 2, at('00:00:00')),
      clockCheck(timer, 3, at('01:00:00'), at('07:30:00')),
      ringReplaced(ring, newRing),
    ];
    for (const event of events) assertAccepted(await postEvent(event));
  });

  test('A-IN-4a: a numeric ID up to 2^53-1 is the same ID as its string form', async () => {
    // Number.MAX_SAFE_INTEGER - a random offset: large, still exact after JSON.parse, unique per run.
    const p = uid();
    const r = `${p}-race`;
    const ring = Number.MAX_SAFE_INTEGER - numericUid();
    await send(
      race(r, RELEASE, [{ ring: String(ring), loft_id: `${p}-L1` }], { [`${p}-L1`]: 60000 }),
      arrival(`${p}-T`, 1, r, ring, at('07:00:00')),
    );

    await expectResults(r, [{ ring: String(ring), speed_m_per_min: 1000 }]);
  });

  test('A-IN-5: timestamps with fractional seconds are accepted and kept to the millisecond', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(
      race(r, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], { [`${p}-L1`]: 60000 }),
      arrival(`${p}-T`, 1, r, `${p}-A`, at('07:00:00.500')),
    );

    // flight 3600.5 s = 60.008333 min; 60000 / 60.008333 = 999.8611... -> 999.86
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 999.86 }]);
  });
});

describe('POST /events: rejected events', () => {
  test('A-IN-4: invalid JSON is rejected with 400 and an error', async () => {
    assertRejected(await postRaw('{"type": "arrival", "timer_id": '));
  });

  test('A-IN-4: a JSON body that is not an object is rejected with 400', async () => {
    assertRejected(await postRaw('[]'));
  });

  test('A-IN-4: a missing type is rejected with 400', async () => {
    const p = uid();
    const { type: _type, ...noType } = arrival(`${p}-T`, 1, `${p}-race`, `${p}-A`, at('07:00:00'));
    assertRejected(await postEvent(noType));
  });

  test('A-IN-4: an unknown type is rejected with 400', async () => {
    const p = uid();
    assertRejected(await postEvent({ ...arrival(`${p}-T`, 1, `${p}-race`, `${p}-A`, at('07:00:00')), type: 'landing' }));
  });

  test('A-IN-4: a missing required field is rejected with 400', async () => {
    const p = uid();
    const { ring: _ring, ...noRing } = arrival(`${p}-T`, 1, `${p}-race`, `${p}-A`, at('07:00:00'));
    assertRejected(await postEvent(noRing));
  });

  test('A-IN-4: a race without distances_m is rejected with 400', async () => {
    const p = uid();
    const { distances_m: _d, ...noDistances } = race(`${p}-race`, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], {
      [`${p}-L1`]: 60000,
    });
    assertRejected(await postEvent(noDistances));
  });

  test('A-IN-4: a field of the wrong type is rejected with 400 (seq as a string)', async () => {
    const p = uid();
    assertRejected(await postEvent({ ...arrival(`${p}-T`, 1, `${p}-race`, `${p}-A`, at('07:00:00')), seq: '1' }));
  });

  test('A-IN-4: a field of the wrong type is rejected with 400 (entries not an array)', async () => {
    const p = uid();
    assertRejected(
      await postEvent({
        ...race(`${p}-race`, RELEASE, [], { [`${p}-L1`]: 60000 }),
        entries: { ring: `${p}-A`, loft_id: `${p}-L1` },
      }),
    );
  });

  test('A-IN-4: a field of the wrong type is rejected with 400 (distance not a number)', async () => {
    const p = uid();
    assertRejected(
      await postEvent(race(`${p}-race`, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], {
        [`${p}-L1`]: '60000' as unknown as number,
      })),
    );
  });

  test('A-IN-4/A-IN-5: an unparseable timestamp is rejected with 400', async () => {
    // QUESTION: A-IN-4 lists "missing or wrong type"; a string that is not an ISO 8601 time has
    // the right JSON type but is unusable. Literal reading of "only unusable events are
    // rejected" + A-IN-5: it is rejected.
    const p = uid();
    assertRejected(await postEvent(arrival(`${p}-T`, 1, `${p}-race`, `${p}-A`, 'yesterday at seven')));
  });

  test('A-IN-4a: an empty-string ID is rejected with 400', async () => {
    const p = uid();
    assertRejected(await postEvent(arrival(`${p}-T`, 1, `${p}-race`, '', at('07:00:00'))));
    assertRejected(await postEvent(race('', RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], { [`${p}-L1`]: 60000 })));
    assertRejected(await postEvent(ringReplaced(`${p}-A`, '')));
  });

  test('A-IN-4a: a numeric ID that is not a safe integer is rejected; its string form is accepted', async () => {
    const p = uid();
    const r = `${p}-race`;
    // 20 digits, unique per run: above 2^53, so JSON.parse would round it as a number.
    const big = `${numericUid()}`.padEnd(20, '7');
    await send(race(r, RELEASE, [{ ring: big, loft_id: `${p}-L1` }], { [`${p}-L1`]: 60000 }));

    // The raw body carries the exact digits; JSON.stringify of a number could not.
    const unsafe = await postRaw(
      `{"type":"arrival","timer_id":"${p}-T","seq":1,"race_id":"${r}","ring":${big},"clock":"${at('07:00:00')}"}`,
    );
    assertRejected(unsafe);
    assert.match(JSON.stringify(unsafe.body), /as a string/);
    assertRejected(await postRaw(`{"type":"ring_replaced","old_ring":"${p}-A","new_ring":1.5}`));
    await expectResults(r, []);

    // The same digits as a string are an ordinary ID.
    await send(arrival(`${p}-T`, 1, r, big, at('07:00:00')));
    await expectResults(r, [{ ring: big, speed_m_per_min: 1000 }]);
  });

  test('A-IN-4: a string with U+0000 anywhere (even an ignored extra field) is rejected with 400', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(race(r, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], { [`${p}-L1`]: 60000 }));
    const event = arrival(`${p}-T`, 1, r, `${p}-A`, at('07:00:00'));

    // JSON.stringify writes the NUL as the escape \u0000, as any sender would.
    assertRejected(await postEvent({ ...event, note: 'a\u0000b' }));
    assertRejected(await postEvent({ ...event, ['k\u0000']: 1 }));
    assertRejected(await postEvent({ ...event, ring: `${p}-A\u0000` }));
    await expectResults(r, []);

    // Nothing was stored, so the same (timer_id, seq) without the NUL is the first one.
    await send(event);
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);
  });

  test('A-IN-4: an unpaired UTF-16 surrogate anywhere is rejected with 400; a surrogate pair works', async () => {
    const p = uid();
    const r = `${p}-race`;
    const emoji = `${p}-\u{1F600}`;
    await send(
      race(r, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }, { ring: emoji, loft_id: `${p}-L1` }], {
        [`${p}-L1`]: 60000,
      }),
    );
    // Raw JSON text with the literal escape, as a sender would put it on the wire. Postgres
    // cannot store it in the audited jsonb payload: without the check this was a 500 forever.
    const raw = (seq: number, ring: string, extra = '') =>
      `{"type":"arrival","timer_id":"${p}-T","seq":${seq},"race_id":"${r}","ring":"${ring}","clock":"${at('07:00:00')}"${extra}}`;
    const inRing = await postRaw(raw(1, `${p}-A\\ud800`));
    assertRejected(inRing);
    assert.deepEqual((inRing.body as { details: unknown[] }).details, [
      { path: '/ring', message: 'a string must not contain an unpaired UTF-16 surrogate' },
    ]);
    assertRejected(await postRaw(raw(1, `${p}-A`, ',"note":"\\ud800"')));
    assertRejected(await postRaw(raw(1, `${p}-A\\udc01`)));
    await expectResults(r, []);

    // A well-formed pair (sent as the escape pair) is an ordinary character, stored and served.
    const ok = await postRaw(raw(2, `${p}-\\ud83d\\ude00`));
    assert.equal(ok.status, 202, ok.text);
    await expectResults(r, [{ ring: emoji, speed_m_per_min: 1000 }]);

    // Nothing was stored for seq 1, so the clean event is the first one.
    await send(arrival(`${p}-T`, 1, r, `${p}-A`, at('07:00:00')));
    await expectResults(r, [
      { ring: `${p}-A`, speed_m_per_min: 1000 },
      { ring: emoji, speed_m_per_min: 1000 },
    ]);
  });

  test('A-IN-4: a rejected event has no effect on results', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(race(r, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], { [`${p}-L1`]: 60000 }));
    assertRejected(await postEvent({ ...arrival(`${p}-T`, 1, r, `${p}-A`, at('07:00:00')), seq: 'one' }));

    await expectResults(r, []);
  });
});

describe('POST /events: cross-origin requests (A-IN-7)', () => {
  test('a cross-origin POST (as a browser would send it) is refused with 403 and not stored', async () => {
    const p = uid();
    const r = `${p}-race`;
    await send(race(r, RELEASE, [{ ring: `${p}-A`, loft_id: `${p}-L1` }], { [`${p}-L1`]: 60000 }));

    // A "simple" request: text/plain needs no CORS preflight, so a web page could send it.
    const res = await postWithHeaders(JSON.stringify(arrival(`${p}-T`, 1, r, `${p}-A`, at('07:00:00'))), {
      'content-type': 'text/plain',
      origin: 'https://evil.example',
    });
    assert.equal(res.status, 403, res.text);
    assert.match(res.contentType, /^application\/json/);
    assert.deepEqual(res.body, { error: 'cross_origin_forbidden', details: [] });
    await expectResults(r, []);

    // The same event without Origin (a timer, curl) is accepted: first write wins, so the
    // refused copy must not have taken (timer_id, seq).
    await send(arrival(`${p}-T`, 1, r, `${p}-A`, at('07:00:00')));
    await expectResults(r, [{ ring: `${p}-A`, speed_m_per_min: 1000 }]);
  });

  test('a same-origin POST is accepted', async () => {
    const p = uid();
    const res = await postWithHeaders(JSON.stringify(ringReplaced(`${p}-A`, `${p}-B`)), {
      origin: new URL(BASE_URL).origin,
    });
    assertAccepted(res);
  });
});
