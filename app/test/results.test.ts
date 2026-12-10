// GET /races/{race_id}/results: status codes and response shape (A-RES-1, A-RES-2). No
// database: the race loader is replaced; the calculation itself is in compute.test.ts.

import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.ts';
import type { ComputeInput } from '../src/results/compute.ts';
import type { LoadRaceInput } from '../src/results/repository.ts';

const race: ComputeInput = {
  race: {
    raceId: 'R 1/ä',
    releaseAt: new Date('2026-06-01T06:00:00Z'),
    entries: [
      { ring: 'A', loft_id: 'L1' },
      { ring: 'B', loft_id: 'L1' },
    ],
    distancesM: { L1: 105000 },
  },
  timerEvents: [
    { timerId: 'T', seq: 1, type: 'arrival', raceId: 'R 1/ä', ring: 'A', clock: new Date('2026-06-01T07:27:30Z'), trueTime: null },
    { timerId: 'T', seq: 2, type: 'arrival', raceId: 'R 1/ä', ring: 'B', clock: new Date('2026-06-01T07:20:00Z'), trueTime: null },
  ],
  ringLinks: [],
};

function setup(t: TestContext, loadRace: LoadRaceInput) {
  const requested: string[] = [];
  const app = buildApp({
    logger: false,
    loadRace: async (raceId) => {
      requested.push(raceId);
      return loadRace(raceId);
    },
  });
  t.after(() => app.close());
  const get = (raceId: string) => app.inject({ method: 'GET', url: `/races/${encodeURIComponent(raceId)}/results` });
  return { get, requested };
}

describe('GET /races/{race_id}/results', () => {
  test('A-RES-2: 200 with a top-level array of {ring, speed_m_per_min}, fastest first', async (t) => {
    const { get, requested } = setup(t, async () => race);
    const res = await get('R 1/ä');
    assert.equal(res.statusCode, 200);
    assert.match(String(res.headers['content-type']), /^application\/json/);
    assert.equal(res.body, '[{"ring":"B","speed_m_per_min":1312.5},{"ring":"A","speed_m_per_min":1200}]');
    assert.deepEqual(requested, ['R 1/ä'], 'race_id is URL-decoded');
  });

  test('A-IN-4: a race_id of the maximum ID length is routable, even in its longest URL-encoded form', async (t) => {
    // 256 code points of a 4-byte UTF-8 character: 3072 characters once URL-encoded.
    const raceId = '\u{1F426}'.repeat(256);
    assert.equal(encodeURIComponent(raceId).length, 3072);
    const { get, requested } = setup(t, async () => ({ ...race, timerEvents: [] }));
    const res = await get(raceId);
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(requested, [raceId]);
    const ascii = await get('r'.repeat(256));
    assert.equal(ascii.statusCode, 200, ascii.body);
  });

  test('A-RES-1: a known race with no finishers is 200 []', async (t) => {
    const { get } = setup(t, async () => ({ ...race, timerEvents: [] }));
    const res = await get('R1');
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), []);
  });

  test('A-RES-1: an unknown race is 404 {"error":"race_not_found","details":[]}', async (t) => {
    const { get } = setup(t, async () => undefined);
    const res = await get('nope');
    assert.equal(res.statusCode, 404);
    assert.match(String(res.headers['content-type']), /^application\/json/);
    assert.deepEqual(res.json(), { error: 'race_not_found', details: [] });
  });

  test('a storage error -> 500 without internals', async (t) => {
    const { get } = setup(t, async () => {
      throw new Error('connection refused: secret-host');
    });
    const res = await get('R1');
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.json(), { error: 'internal_error', details: [] });
  });

  test('no database configured -> 503 in the error shape', async (t) => {
    const app = buildApp({ logger: false });
    t.after(() => app.close());
    const res = await app.inject({ method: 'GET', url: '/races/R1/results' });
    assert.equal(res.statusCode, 503);
    assert.deepEqual(res.json(), { error: 'database_unavailable', details: [] });
  });
});
