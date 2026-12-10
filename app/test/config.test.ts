// Configuration from the environment: which database, if any (A-INF-1).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { databaseConfig, loadConfig } from '../src/config.ts';

test('DATABASE_URL wins when set', () => {
  assert.deepEqual(databaseConfig({ DATABASE_URL: 'postgres://u:p@h/d', PGHOST: 'db' }), {
    connectionString: 'postgres://u:p@h/d',
  });
});

test('without DATABASE_URL, PGHOST selects node-postgres PG* settings (password taken literally)', () => {
  // No connection string: pg.Pool reads PGHOST, PGPORT, PGUSER, PGPASSWORD and PGDATABASE itself.
  assert.deepEqual(databaseConfig({ PGHOST: 'db', PGPASSWORD: 'p@ss:w/rd%#?' }), {});
});

test('neither DATABASE_URL nor PGHOST: no database (the DB routes answer 503)', () => {
  assert.equal(databaseConfig({}), undefined);
  assert.equal(databaseConfig({ DATABASE_URL: '', PGHOST: '' }), undefined);
  // PGPASSWORD alone does not count: node-postgres would silently fall back to localhost.
  assert.equal(databaseConfig({ PGPASSWORD: 'x', PGUSER: 'u' }), undefined);
  assert.equal(loadConfig({}).database, undefined);
});
